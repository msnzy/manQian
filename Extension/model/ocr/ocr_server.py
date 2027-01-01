# -*- coding: utf-8 -*-
"""
漫嵌 选区 OCR 本地服务（PP-OCRv6 medium det + rec，transformers 推理）

- 仅监听 127.0.0.1，供 Photoshop CEP 面板里的 Node 调用；
- 完全离线运行：PP-OCRv6 det/rec 模型随插件放在 ocr/models/ 下，不再联网下载；
- 运行时优先使用插件自带的 runtime/python（不依赖用户安装 Python 或额外组件）；
- POST /ocr：支持 image_path 或 clipboard=true（直接读取系统剪贴板里的选区图像，
  面板侧由 Photoshop 把选区无损复制到剪贴板，不再创建任何临时文档）；
  支持可选 crop=[x0,y0,x1,y1]（整页找字后按框识别：从整页剪贴板图裁出该框，坐标换算回整页）；
  默认只返回每行文字、坐标、置信度，不再自动识别字体；
- POST /font：右键「识别字体」时按需加载 YuzuMarker 字体模型，用 /ocr 缓存的选区原图按行 box 裁剪后识别
  （不再调用定位选区/剪贴板），返回 fontMatch；报告写入 data_root()/font-reports/（默认 <插件目录>/data，
  面板通过 FONTAGS_DATA_DIR 传入 configDir），由按需报告服务 report_server.py 读取；
- 安全：所有请求需带 X-MF-Token 请求头（由面板启动时通过 --token 传入），拒绝浏览器跨站 Origin；
  image_path 只允许指向数据目录或临时目录；端口由面板动态分配（--port，0 表示自动选空闲端口）。
- 运行： python ocr_server.py [--port 0] [--token <token>]
"""
import os
import sys
import io
import re
import json
import math
import time
import uuid
import argparse
import threading
import traceback
from collections import OrderedDict

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
# 强制 HuggingFace / Transformers 离线模式：只读本地模型文件，绝不发起网络请求
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_DATASETS_OFFLINE"] = "1"

import numpy as np
import cv2
from PIL import Image
from report_core import (
    REPORT_STORE, REPORT_STORE_LOCK, REPORT_TTL_SEC, REPORT_THUMB_MAX,
    purge_expired_reports, save_report_to_disk, _report_store_purge_locked,
)
from service_guard import add_auth_middleware, data_root, is_allowed_path, resolve_port, resolve_token

# ---------------------------------------------------------------- 配置
SERVICE_NAME = "manqian-ocr"
# 本地服务接口版本：新增 /detect、/ocr 的 crop 参数后升为 2，
# 面板据此识别仍在运行的旧版服务并自动换新进程（避免旧进程返回 404 被显示成「未知错误」）
OCR_API_VERSION = 7
SERVICE_TOKEN = ""
SERVICE_PORT = 0
# 推理设备偏好：auto / cpu / gpu（与修补服务一致；auto 时有可用 CUDA 则用 GPU）
DEVICE_PREF = (os.environ.get("FONTAGS_OCR_DEVICE") or "auto").strip().lower()
if DEVICE_PREF not in ("auto", "cpu", "gpu"):
    DEVICE_PREF = "auto"


def _cuda_available():
    try:
        import torch
        return bool(torch.cuda.is_available())
    except Exception:
        return False


def _resolve_device(pref=None):
    """解析推理设备：返回 (device, device_name)。GPU 不可用时回退 CPU。"""
    p = pref if pref is not None else DEVICE_PREF
    if isinstance(p, str):
        p = p.strip().lower()
    if p not in ("auto", "cpu", "gpu"):
        p = "auto"
    if p == "cpu" or not _cuda_available():
        return "cpu", ""
    name = ""
    try:
        import torch
        name = str(torch.cuda.get_device_name(0) or "")
    except Exception:
        pass
    return "cuda", name


def _is_cuda_error(err):
    s = str(err or "").lower()
    return ("out of memory" in s or "cuda error" in s or "cublas" in s or "cudnn"
            in s or "device-side assert" in s)


def _move_inputs(inputs, device):
    """把处理器输出张量搬到推理设备（CPU 时原样返回）。
    注意 transformers 的 BatchFeature 不是 dict 子类，必须用 keys()/items() 判断。"""
    if device == "cpu" or inputs is None or not hasattr(inputs, "items"):
        return inputs
    import torch
    return {k: (v.to(device) if isinstance(v, torch.Tensor) else v) for k, v in inputs.items()}


def _outputs_to_cpu(out):
    """把模型输出张量搬回 CPU，供 transformers 后处理使用。"""
    try:
        import torch
        if hasattr(out, "keys"):
            for k in list(out.keys()):
                v = out[k]
                if isinstance(v, torch.Tensor):
                    out[k] = v.detach().cpu()
        return out
    except Exception:
        return out
# YuzuMarker 字体识别模型（HuggingFace: mayocream/yuzumarker-fontdetection，safetensors 转换版）
# 输入 1x3x512x512（RGB，拉伸为正方形，0~1），输出 6162 维：前 6150 维为字体类别 logits，
# 其后 2 维为横竖排方向 logits、最后 10 维为回归头（不参与字体识别）。
# 模型放在插件目录 ocr/yuzumarker-fontdetection/ 下：
#   model.safetensors / fonts.json（6150 类字体路径与语种）/ config.json / kernels.json。
# 兼容旧的 ocr/font-detection/ 目录与缓存目录。
YUMARKER_MODEL_FILE = "model.safetensors"
YUMARKER_SAFETENSORS = "yuzumarker-font-detection.safetensors"  # 旧版文件名，作为兼容兜底
YUMARKER_FONT_COUNT = 6150
YUMARKER_INPUT_SIZE = 512
YUMARKER_TOP_K = 30
# 中文字体类别：模型标签里的中文语种（简体 / 繁体 / 简繁 / 港版 / 台版 / CJK 开源字体）才会出现在候选里，
# 日文（ja）、韩文（ko）等其它语种类别一律过滤掉。
YUMARKER_CHINESE_LANGS = {"zh", "zh-Hans", "zh-Hant", "zh-Hant-HK", "zh-Hant-TW", "CJK"}
# 名字明显是英文/西文字体的家族（如 Arial Unicode、Helvetica、Times New Roman 等），
# 即使数据集把它们归在“简繁/简体”中文目录里，也从中文候选里排除。
# 注意：华康 DF*、蒙纳 MHei、思源 SourceHanSans 等用英文命名的中文字体不在此列，仍保留。
YUMARKER_WESTERN_NAME_RE = re.compile(
    r"(?:^|[\s\-_/()（）])(?:arial|helvetica|times\s+new\s+roman|times|courier|verdana|tahoma|georgia|"
    r"calibri|cambria|consolas|comic\s+sans|impact|trebuchet|segoe|palatino|garamond|futura|gill\s+sans|"
    r"century\s+gothic|franklin\s+gothic|book\s+antiqua|bookman|rockwell|baskerville|didot|bodoni|optima|"
    r"lucida|wingdings|webdings|symbol|roboto|open\s+sans|lato|montserrat|poppins|myriad|candara|corbel|"
    r"constantia|papyrus|copperplate|bahnschrift|andale|mv\s+boli|jokerman|ravie|stencil|broadway|"
    r"cooper\s+black|brush\s+script|script\s+mt|engravers|hobo|algerian|bauhaus|bradley|snap|"
    r"calisto|perpetua|tempus|franklin)(?=$|[\s\-_/).:：])",
    re.I,
)


def model_root():
    """可选的本地模型缓存根目录（旧版兼容 / 字体报告目录）；运行时不再从此处联网下载模型。"""
    env = os.environ.get("FONTAGS_OCR_MODELS") or os.environ.get("MANG_OCR_MODELS")
    if env:
        return env
    return os.path.join(data_root(), "models")


def bundled_models_root():
    """插件自带离线模型目录：ocr/models/（PP-OCRv6 det / rec 随插件分发）。"""
    return os.path.join(plugin_ocr_dir(), "models")


def _model_dir_ready(path):
    """目录里同时存在 config.json 与 model.safetensors 才算可用离线模型。"""
    return (os.path.exists(os.path.join(path, "config.json"))
            and os.path.exists(os.path.join(path, "model.safetensors")))


def _resolve_model_dir(name):
    """优先使用插件内置的 ocr/models/<name>；不存在时回退到 FONTAGS_OCR_MODELS / 旧缓存目录（只读本地）。"""
    for base in (bundled_models_root(), model_root()):
        cand = os.path.join(base, name)
        if _model_dir_ready(cand):
            return cand
    return os.path.join(bundled_models_root(), name)


def det_dir():
    return _resolve_model_dir("PP-OCRv6_medium_det_safetensors")


def rec_dir():
    return _resolve_model_dir("PP-OCRv6_medium_rec_safetensors")


def ensure_model(target):
    """离线校验模型目录：只接受本地已存在的模型，不再联网下载。"""
    if _model_dir_ready(target):
        return target
    raise RuntimeError(
        "未找到离线 OCR 模型目录 %s（需要 config.json 与 model.safetensors）。"
        "请确认插件内的 ocr/models/ 完整，或设置 FONTAGS_OCR_MODELS 指向离线模型目录。" % target
    )


def plugin_ocr_dir():
    return os.path.dirname(os.path.abspath(__file__))


def yuzumarker_local_dir():
    """插件目录内的字体检测模型文件夹（ocr/yuzumarker-fontdetection，mayocream/yuzumarker-fontdetection）。"""
    return os.path.join(plugin_ocr_dir(), "yuzumarker-fontdetection")


def yuzumarker_legacy_dir():
    """旧版模型目录（ocr/font-detection），作为向后兼容兜底。"""
    return os.path.join(plugin_ocr_dir(), "font-detection")


def yuzumarker_dir():
    """模型缓存 / 样例图目录（默认 <插件目录>/data/models/yuzumarker-fontdetection）。"""
    return os.path.join(model_root(), "yuzumarker-fontdetection")


def yuzumarker_labels_path():
    """类别标签表（6150 个字体路径）：优先新模型目录的 fonts.json，
    其次旧目录 font-labels*.json、插件目录标签文件与缓存目录 labels.json。"""
    for d in (yuzumarker_local_dir(), yuzumarker_legacy_dir()):
        for name in ("fonts.json", "font-labels.json", "font-labels-ex.json"):
            p = os.path.join(d, name)
            if os.path.exists(p):
                return p
    here = plugin_ocr_dir()
    for name in ("yuzumarker_labels.json", "font-labels.json"):
        p = os.path.join(here, name)
        if os.path.exists(p):
            return p
    for d in (yuzumarker_dir(), os.path.join(model_root(), "yuzumarker-font-detection-onnx")):
        p = os.path.join(d, "labels.json")
        if os.path.exists(p):
            return p
    return os.path.join(yuzumarker_local_dir(), "fonts.json")


def _valid_model_file(path, min_mb):
    try:
        return os.path.exists(path) and os.path.getsize(path) > min_mb * 1024 * 1024
    except Exception:
        return False


def ensure_yuzumarker_model():
    """返回本地可用的 YuzuMarker 字体识别模型路径。
    优先插件目录 ocr/yuzumarker-fontdetection/model.safetensors，其次旧的
    ocr/font-detection、缓存目录。"""
    candidates = [
        os.path.join(yuzumarker_local_dir(), YUMARKER_MODEL_FILE),
        os.path.join(yuzumarker_local_dir(), YUMARKER_SAFETENSORS),
        os.path.join(yuzumarker_legacy_dir(), YUMARKER_SAFETENSORS),
        os.path.join(yuzumarker_legacy_dir(), YUMARKER_MODEL_FILE),
        os.path.join(yuzumarker_dir(), YUMARKER_MODEL_FILE),
        os.path.join(yuzumarker_dir(), YUMARKER_SAFETENSORS),
        os.path.join(model_root(), "yuzumarker-font-detection-onnx", YUMARKER_SAFETENSORS),
    ]
    for p in candidates:
        if _valid_model_file(p, 10):
            return p
    raise RuntimeError(
        "未找到字体识别模型 %s：请把模型放到 %s" % (YUMARKER_MODEL_FILE, yuzumarker_local_dir())
    )


# ---------------------------------------------------------------- 模型
# 文字检测后处理参数（与模型自带 inference.yml 的推荐值一致）：
# thresh 用 0.2（原先 0.3 偏严格，贴近框边缘的省略号/逗号/小笔画容易被漏检）；
# max_candidates 用 3000，密集排版时不会截断候选框。
OCR_DET_THRESHOLD = 0.2
OCR_DET_BOX_THRESHOLD = 0.45
OCR_DET_UNCLIP_RATIO = 1.4
OCR_DET_MAX_CANDIDATES = 3000


class Engine:
    def __init__(self, device=None, device_name=""):
        import torch
        from transformers import AutoImageProcessor, AutoModelForObjectDetection, AutoModelForTextRecognition
        self.torch = torch
        self.ready = False
        self.stage = "loading"
        self.error = ""
        self.device, self.device_name = _resolve_device(device)
        t0 = time.time()
        det_path = ensure_model(det_dir())
        rec_path = ensure_model(rec_dir())
        self.det_proc = AutoImageProcessor.from_pretrained(det_path, local_files_only=True)
        self.det_model = AutoModelForObjectDetection.from_pretrained(det_path, local_files_only=True).eval()
        self.rec_proc = AutoImageProcessor.from_pretrained(rec_path, local_files_only=True)
        self.rec_model = AutoModelForTextRecognition.from_pretrained(rec_path, local_files_only=True).eval()
        if self.device == "cuda":
            self.det_model = self.det_model.to(self.device)
            self.rec_model = self.rec_model.to(self.device)
        self.ready = True
        self.stage = "ready"
        self.load_seconds = round(time.time() - t0, 2)

    def detect(self, img_rgb):
        """img_rgb: HxWx3 uint8；返回 polygons (N,4,2) 和 scores (N,)"""
        torch = self.torch
        pil = Image.fromarray(img_rgb)
        inputs = _move_inputs(self.det_proc(images=pil, return_tensors="pt"), self.device)
        with torch.inference_mode():
            out = self.det_model(**inputs)
        out = _outputs_to_cpu(out)
        target_sizes = inputs.get("target_sizes")
        if target_sizes is None:
            target_sizes = torch.tensor([img_rgb.shape[0:2]])
        elif isinstance(target_sizes, torch.Tensor):
            target_sizes = target_sizes.cpu()
        res = self.det_proc.post_process_object_detection(
            out, target_sizes=target_sizes,
            threshold=OCR_DET_THRESHOLD,
            box_threshold=OCR_DET_BOX_THRESHOLD,
            unclip_ratio=OCR_DET_UNCLIP_RATIO,
            max_candidates=OCR_DET_MAX_CANDIDATES
        )
        boxes = res[0]["boxes"]
        scores = res[0]["scores"]
        polys = []
        scs = []
        for b, s in zip(boxes, scores):
            pts = np.asarray(b.tolist(), dtype=np.float32)
            if pts.ndim != 2 or pts.shape[0] < 4:
                continue
            polys.append(pts[:4] if pts.shape[0] > 4 else pts)
            scs.append(float(s))
        return polys, scs

    def recognize(self, crops):
        """crops: list[PIL.Image]，返回 [{'text','score'}]"""
        if not crops:
            return []
        torch = self.torch
        results = []
        batch = 12
        for i in range(0, len(crops), batch):
            part = crops[i:i + batch]
            inputs = _move_inputs(self.rec_proc(images=part, return_tensors="pt"), self.device)
            with torch.inference_mode():
                out = self.rec_model(**inputs)
            texts = self.rec_proc.post_process_text_recognition(_outputs_to_cpu(out))
            results.extend(texts)
        return results


_FONT_NORM_STRIP_RE = re.compile(r"[\s\-_()（）\[\]【】·.,，、/\\]+")


def _norm_font_name(s):
    """字体名归一化：去扩展名、统一小写、去掉空格与常见括号/标点，便于中英混排名称匹配。"""
    t = str(s or "").strip()
    t = os.path.basename(t.replace("\\", "/"))
    t = os.path.splitext(t)[0]
    t = t.lower()
    return _FONT_NORM_STRIP_RE.sub("", t)


def expand_selection_image(img_bgr, pad_x_ratio=0.08, pad_y_ratio=0.06, min_pad=8, max_pad=96):
    """字体识别前把选区图像四周按比例外扩一圈（填充色取选区边缘像素中位数）。
    官方示例图片的文字四周都留有一定空白；选区贴得太紧时自动补一点边，可让模型置信度与官方更接近。"""
    try:
        if img_bgr is None or getattr(img_bgr, "size", 0) == 0:
            return img_bgr
        h, w = img_bgr.shape[:2]
        pad_x = int(round(w * pad_x_ratio))
        pad_y = int(round(h * pad_y_ratio))
        pad_x = max(min_pad, min(max_pad, pad_x))
        pad_y = max(min_pad, min(max_pad, pad_y))
        try:
            border = np.concatenate([img_bgr[0, :, :], img_bgr[-1, :, :], img_bgr[:, 0, :], img_bgr[:, -1, :]], axis=0)
            bg = np.median(border, axis=0).astype(np.uint8)
            color = (int(bg[0]), int(bg[1]), int(bg[2]))
        except Exception:
            color = (255, 255, 255)
        return cv2.copyMakeBorder(img_bgr, pad_y, pad_y, pad_x, pad_x, cv2.BORDER_CONSTANT, value=color)
    except Exception:
        return img_bgr


def _build_yuzu_resnet(torch, num_classes=6162):
    """用纯 torch.nn 构建与 torchvision.models.resnet50 权重键名完全一致的 ResNet50。
    避免额外 import torchvision（省去约 2 秒启动耗时与其运行时内存占用）。"""
    nn = torch.nn

    class Bottleneck(nn.Module):
        expansion = 4

        def __init__(self, inplanes, planes, stride=1, downsample=None):
            super(Bottleneck, self).__init__()
            self.conv1 = nn.Conv2d(inplanes, planes, kernel_size=1, bias=False)
            self.bn1 = nn.BatchNorm2d(planes)
            self.conv2 = nn.Conv2d(planes, planes, kernel_size=3, stride=stride, padding=1, bias=False)
            self.bn2 = nn.BatchNorm2d(planes)
            self.conv3 = nn.Conv2d(planes, planes * self.expansion, kernel_size=1, bias=False)
            self.bn3 = nn.BatchNorm2d(planes * self.expansion)
            self.relu = nn.ReLU(inplace=True)
            self.downsample = downsample
            self.stride = stride

        def forward(self, x):
            identity = x
            out = self.conv1(x)
            out = self.bn1(out)
            out = self.relu(out)
            out = self.conv2(out)
            out = self.bn2(out)
            out = self.relu(out)
            out = self.conv3(out)
            out = self.bn3(out)
            if self.downsample is not None:
                identity = self.downsample(x)
            out += identity
            out = self.relu(out)
            return out

    class ResNet50(nn.Module):
        def __init__(self):
            super(ResNet50, self).__init__()
            self.inplanes = 64
            self.conv1 = nn.Conv2d(3, 64, kernel_size=7, stride=2, padding=3, bias=False)
            self.bn1 = nn.BatchNorm2d(64)
            self.relu = nn.ReLU(inplace=True)
            self.maxpool = nn.MaxPool2d(kernel_size=3, stride=2, padding=1)
            self.layer1 = self._make_layer(64, 3)
            self.layer2 = self._make_layer(128, 4, stride=2)
            self.layer3 = self._make_layer(256, 6, stride=2)
            self.layer4 = self._make_layer(512, 3, stride=2)
            self.avgpool = nn.AdaptiveAvgPool2d((1, 1))
            self.fc = nn.Linear(512 * Bottleneck.expansion, num_classes)

        def _make_layer(self, planes, blocks, stride=1):
            downsample = None
            if stride != 1 or self.inplanes != planes * Bottleneck.expansion:
                downsample = nn.Sequential(
                    nn.Conv2d(self.inplanes, planes * Bottleneck.expansion, kernel_size=1, stride=stride, bias=False),
                    nn.BatchNorm2d(planes * Bottleneck.expansion),
                )
            layers = [Bottleneck(self.inplanes, planes, stride, downsample)]
            self.inplanes = planes * Bottleneck.expansion
            for _ in range(1, blocks):
                layers.append(Bottleneck(self.inplanes, planes))
            return nn.Sequential(*layers)

        def forward(self, x):
            x = self.conv1(x)
            x = self.bn1(x)
            x = self.relu(x)
            x = self.maxpool(x)
            x = self.layer1(x)
            x = self.layer2(x)
            x = self.layer3(x)
            x = self.layer4(x)
            x = self.avgpool(x)
            x = torch.flatten(x, 1)
            x = self.fc(x)
            return x

    return ResNet50()


class YuzuFontEngine:
    """YuzuMarker.FontDetection（ResNet50，safetensors）字体分类模型。

    - 输入：整张选区图像（RGB），按官方 demo.py 预处理 Resize 到 512×512 并归一化到 0~1；
    - 输出：6162 维（前 6150 维为字体类别 logits，经 softmax 得到各字体置信度；后 12 维为方向/回归头）；
    - fonts.json 记录每个类别对应的字体文件路径与语种（按原 YuzuMarker 数据集排序）。
    - 性能调优（精度不变）：channels_last 内存格式 + 按 CPU 核数自适应线程数 +
      interop 线程 1 + 及时释放 safetensors state_dict；softmax 在 float32 下完成。
    """

    def __init__(self):
        import torch
        from safetensors.torch import load_file
        model_path = ensure_yuzumarker_model()
        labels_path = yuzumarker_labels_path()
        if not os.path.exists(labels_path):
            raise RuntimeError("缺少字体类别标签文件：" + labels_path)
        with open(labels_path, "r", encoding="utf-8") as f:
            raw_labels = json.load(f)
        # 线程调优：16 核实测 12~14 线程速度最佳（比固定 8 线程快约 20%），
        # 留出约 1/8 核心给系统与 Photoshop，避免占满全部核心导致界面卡顿。
        cpu = max(1, os.cpu_count() or 4)
        threads = int(round(cpu * 0.875))
        if cpu >= 4:
            threads = max(4, min(threads, 14))
        threads = max(1, min(cpu, threads))
        try:
            torch.set_num_threads(threads)
        except Exception:
            pass
        try:
            torch.set_num_interop_threads(1)
        except Exception:
            pass
        self.num_threads = threads
        self.device, self.device_name = _resolve_device()
        state = load_file(model_path)
        for prefix in ("model._orig_mod.model.", "model._orig_mod.", "model."):
            if state and all(k.startswith(prefix) for k in state.keys()):
                state = {k[len(prefix):]: v for k, v in state.items()}
                break
        model = _build_yuzu_resnet(torch, 6162)  # 6150 字体类别 + 2 方向 + 10 回归
        model.load_state_dict(state, strict=True)
        del state
        try:
            import gc
            gc.collect()
        except Exception:
            pass
        # channels_last：CPU 卷积更友好，实测约再提速 10%，top1 完全一致（概率差 ~1e-6）；CUDA 用默认 NCHW
        if self.device == "cuda":
            model = model.to(self.device)
        else:
            model = model.to(memory_format=torch.channels_last)
        model.eval()
        self.torch = torch
        self.model = model
        self.model_path = model_path
        self.model_file = os.path.basename(model_path)
        self.ready = True
        self.labels = []
        self.norm_index = {}
        for i in range(YUMARKER_FONT_COUNT):
            rec = raw_labels[i] if i < len(raw_labels) else {}
            path = str(rec.get("path") or "")
            lang = str(rec.get("language") or "")
            stem = os.path.splitext(os.path.basename(path))[0]
            display = stem
            if " - " in stem:
                tail = stem.rsplit(" - ", 1)[-1].strip()
                if tail:
                    display = tail
            full_norm = _norm_font_name(stem)
            seg_norms = []
            if " - " in stem:
                for seg in stem.split(" - "):
                    ns = _norm_font_name(seg)
                    if ns and ns not in seg_norms:
                        seg_norms.append(ns)
            disp_name = display or path
            western_name = bool(YUMARKER_WESTERN_NAME_RE.search(disp_name)) or bool(YUMARKER_WESTERN_NAME_RE.search(stem))
            item = {
                "index": i,
                "path": path,
                "language": lang,
                "chinese": (lang in YUMARKER_CHINESE_LANGS) and not western_name,
                "western": western_name,
                "name": disp_name,
                "norm": full_norm,
                "segNorms": seg_norms,
            }
            self.labels.append(item)
            for key in [full_norm] + seg_norms:
                if not key:
                    continue
                arr = self.norm_index.get(key)
                if arr is None:
                    self.norm_index[key] = [i]
                elif i not in arr:
                    arr.append(i)
        self.chinese_indices = np.array([x["index"] for x in self.labels if x["chinese"]], dtype=np.int64)
        print("[漫嵌 OCR] YuzuMarker 字体识别模型已加载：%s（%d 类，其中中文字体 %d 类，%d 线程，%s，%s）" % (
            self.model_file, len(self.labels), int(self.chinese_indices.size), self.num_threads, self.device, model_path), flush=True)

    def label_indices_for_local(self, meta):
        """返回本地字体可能对应的 YuzuMarker 类别下标（按文件名/字体名归一化匹配）。"""
        keys = []
        path = str(meta.get("path") or "")
        base = os.path.splitext(os.path.basename(path.replace("\\", "/")))[0]
        # 去掉「(P) - 副本」之类的副本后缀，避免副本名匹配不到原字体
        base_clean = re.sub(r"\s*-\s*副本\d*$", "", base).strip()
        vars_ = []
        for src in (meta.get("name"), meta.get("fullName"), base_clean, meta.get("ps"), meta.get("postScriptName")):
            if not src:
                continue
            s = re.sub(r"\s*-\s*副本\d*$", "", str(src)).strip()
            vars_.append(s)
        for s in vars_:
            nk = _norm_font_name(s)
            if len(nk) < 2:
                continue
            if nk not in keys:
                keys.append(nk)
        out = []
        for nk in keys:
            hits = self.norm_index.get(nk)
            if hits:
                for h in hits:
                    if h not in out:
                        out.append(h)
        return out

    def direction(self, crop_bgr):
        """用方向头（输出第 6150/6151 维：横排 / 竖排）判断裁剪图是横排还是竖排。
        返回 True=竖排 / False=横排 / None=判断失败。"""
        res = self.direction_batch([crop_bgr])
        return res[0] if res else None

    def direction_batch(self, crops_bgr):
        """批量方向判断：一次前向推理处理所有候选框，避免逐框 batch=1 的 ResNet50 开销。"""
        if not crops_bgr:
            return []
        try:
            xs = []
            for crop_bgr in crops_bgr:
                arr = np.asarray(crop_bgr, dtype=np.uint8)
                if arr.ndim == 2:
                    arr = np.stack([arr, arr, arr], axis=-1)
                pil = Image.fromarray(np.ascontiguousarray(arr[:, :, :3])).convert("RGB").resize((512, 512), Image.BILINEAR)
                x = np.asarray(pil, dtype=np.float32) / 255.0
                xs.append(np.transpose(x, (2, 0, 1)))
            x = np.ascontiguousarray(np.stack(xs, axis=0))
            x_t = self.torch.from_numpy(x)
            if self.device == "cuda":
                x_t = x_t.to(self.device)
            else:
                try:
                    x_t = x_t.contiguous(memory_format=self.torch.channels_last)
                except Exception:
                    pass
            with self.torch.inference_mode():
                outs = self.model(x_t).detach().cpu().numpy().astype(np.float32)
            return [bool(o[YUMARKER_FONT_COUNT + 1] > o[YUMARKER_FONT_COUNT]) for o in outs]
        except Exception:
            return [None] * len(crops_bgr)

    def predict(self, crops_rgb, topk=YUMARKER_TOP_K, chinese_only=True):
        """对若干图像（RGB ndarray / PIL.Image）做字体分类，返回每张图的 topk 类别与概率。
        chinese_only=True 时只从中文语种类别（3400 类）里取 topk，日文/韩文/西文字体不会出现在结果里。"""
        results = []
        if not crops_rgb:
            return results
        topk = max(1, int(topk))
        cn_idx = self.chinese_indices if (chinese_only and self.chinese_indices.size > 0) else None
        for im in crops_rgb:
            try:
                # 与官方 YuzuMarker demo.py 完全一致：RGB → Resize((512,512)) 双线性 → ToTensor（/255，CHW）
                if isinstance(im, Image.Image):
                    pil = im.convert("RGB")
                else:
                    arr = np.asarray(im, dtype=np.uint8)
                    if arr.ndim == 2:
                        arr = np.stack([arr, arr, arr], axis=-1)
                    pil = Image.fromarray(np.ascontiguousarray(arr[:, :, :3])).convert("RGB")
                pil = pil.resize((512, 512), Image.BILINEAR)
                x = np.asarray(pil, dtype=np.float32) / 255.0
                x = np.ascontiguousarray(np.transpose(x, (2, 0, 1)))[None, ...]
                x_t = self.torch.from_numpy(x)
                if self.device == "cuda":
                    x_t = x_t.to(self.device)
                else:
                    try:
                        x_t = x_t.contiguous(memory_format=self.torch.channels_last)
                    except Exception:
                        pass
                with self.torch.inference_mode():
                    out = self.model(x_t)[0].detach().cpu().numpy().astype(np.float32)
                logits = out[:YUMARKER_FONT_COUNT].astype(np.float32)
                if not np.all(np.isfinite(logits)):
                    logits = np.nan_to_num(logits, nan=0.0, posinf=0.0, neginf=0.0)
                logits = logits - float(logits.max())
                ex = np.exp(logits)
                s = float(ex.sum())
                if s <= 1e-12:
                    results.append([])
                    continue
                pr = (ex / s).astype(np.float32)
                # 全量 softmax 之后再筛选中文类别（不重新归一化，保留真实模型置信度）
                sub = pr[cn_idx] if cn_idx is not None else pr
                base_idx = cn_idx if cn_idx is not None else np.arange(pr.size, dtype=np.int64)
                k = min(topk, sub.size)
                if k <= 0:
                    results.append([])
                    continue
                top_local = np.argpartition(-sub, k - 1)[:k]
                top_local = top_local[np.argsort(-sub[top_local])]
                results.append([{"index": int(base_idx[j]), "prob": float(sub[j])} for j in top_local])
            except Exception:
                traceback.print_exc()
                results.append([])
        return results


ENGINE = None
ENGINE_LOCK = threading.Lock()
ENGINE_READY = False
ENGINE_ERROR = ""
YUZU_ENGINE = None
YUZU_ERROR = ""
OCR_LOAD_LOCK = threading.Lock()
YUZU_LOAD_LOCK = threading.Lock()
STATE_LOCK = threading.Lock()
OCR_ACTIVE = 0
STATE_COND = threading.Condition(STATE_LOCK)
DEVICE_SWITCHING = False
LAST_OCR_AT = time.time()
# 空闲多久后释放 OCR / 字体识别模型内存（秒）；0 表示不启用空闲释放。
# 默认 300 秒；下次 OCR 请求会按需重新加载，不改变首轮预加载带来的快速识别体验。
OCR_IDLE_UNLOAD_SEC = int(os.environ.get("FONTAGS_OCR_IDLE_UNLOAD", "300") or 0)
WATCHDOG_INTERVAL_SEC = max(2, int(os.environ.get("FONTAGS_OCR_WATCHDOG_INTERVAL", "15") or 15))


def _load_yuzu_engine():
    """按需加载 / 复用字体识别模型（线程安全）。失败不影响 OCR 识字。"""
    global YUZU_ENGINE, YUZU_ERROR
    if YUZU_ENGINE is not None:
        return YUZU_ENGINE
    with YUZU_LOAD_LOCK:
        if YUZU_ENGINE is not None:
            return YUZU_ENGINE
        try:
            YUZU_ENGINE = YuzuFontEngine()
            YUZU_ERROR = ""
        except Exception as ye:
            traceback.print_exc()
            YUZU_ENGINE = None
            YUZU_ERROR = str(ye)
            print("[漫嵌 OCR] 字体识别模型加载失败（不影响 OCR 识字）：" + str(ye), flush=True)
        return YUZU_ENGINE


def _load_ocr_engine():
    """按需加载 / 复用 OCR 文字识别模型（线程安全）。"""
    global ENGINE, ENGINE_READY, ENGINE_ERROR, LAST_OCR_AT
    if ENGINE is not None:
        return ENGINE
    with OCR_LOAD_LOCK:
        if ENGINE is not None:
            return ENGINE
        try:
            eng = Engine()
            ENGINE = eng
            ENGINE_ERROR = ""
            ENGINE_READY = True
            LAST_OCR_AT = time.time()
            print("[漫嵌 OCR] 模型已就绪（%.2fs，%s%s）" % (
                eng.load_seconds, eng.device, (" · " + eng.device_name) if eng.device_name else ""), flush=True)
        except Exception as e:
            traceback.print_exc()
            ENGINE = None
            ENGINE_READY = False
            ENGINE_ERROR = str(e)
            print("[漫嵌 OCR] 模型加载失败：" + str(e), flush=True)
        return ENGINE


def init_engine():
    """后台预加载模型：只预加载 OCR 文字识别主模型并让 /health ready。
    字体识别模型默认不再随 OCR 启动加载，只有点击右键「识别字体」调用 /font 时才按需实例化。"""
    global LAST_OCR_AT
    import gc
    _load_ocr_engine()
    LAST_OCR_AT = time.time()
    gc.collect()


def _model_footprint_mb():
    """粗略统计当前进程工作集 / 私有内存（MB），用于空闲释放日志与 /health 观测。"""
    try:
        import ctypes
        from ctypes import wintypes
        class _PMC(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
                        ("PrivateUsage", ctypes.c_size_t)]
        k32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PMC), wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        h = k32.GetCurrentProcess()
        pmc = _PMC()
        pmc.cb = ctypes.sizeof(_PMC)
        ok = psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb)
        if not ok:
            return 0.0, 0.0
        return round(pmc.WorkingSetSize / 1048576.0, 1), round(pmc.PrivateUsage / 1048576.0, 1)
    except Exception:
        return 0.0, 0.0


def _empty_cuda_cache():
    """释放当前进程占用的 CUDA 缓存块（与修补服务共享显卡时降低显存峰值）。"""
    try:
        import torch
        if hasattr(torch, "cuda") and torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def _unload_models_for_switch():
    """切换设备 / CUDA 出错时立即卸载两个模型，下次请求按新设备重载。"""
    global ENGINE, YUZU_ENGINE
    import gc
    with OCR_LOAD_LOCK:
        with YUZU_LOAD_LOCK:
            with STATE_LOCK:
                ENGINE = None
                YUZU_ENGINE = None
    gc.collect()
    _empty_cuda_cache()


def set_device_pref(pref):
    """运行时切换推理设备偏好（auto / cpu / gpu），等待在途推理结束后再卸载模型。"""
    global DEVICE_PREF, DEVICE_SWITCHING
    p = str(pref or "auto").strip().lower()
    if p not in ("auto", "cpu", "gpu"):
        return {"ok": False, "error": "设备参数不正确"}
    with STATE_COND:
        if DEVICE_SWITCHING:
            return {"ok": False, "error": "已有设备切换在进行中，请稍后重试"}
        DEVICE_SWITCHING = True
        # 等待所有在途 /ocr、/font 请求释放模型，避免切换时卸载正在推理的模型
        deadline = time.monotonic() + 30
        while OCR_ACTIVE > 0:
            remain = deadline - time.monotonic()
            if remain <= 0:
                DEVICE_SWITCHING = False
                STATE_COND.notify_all()
                return {"ok": False, "error": "当前有识别任务正在执行，请稍后重试"}
            STATE_COND.wait(timeout=min(remain, 1.0))
        changed = (p != DEVICE_PREF)
        DEVICE_PREF = p
    try:
        if changed:
            # 此时 DEVICE_SWITCHING 仍为 True，新的推理请求会被挡住，直到模型卸载完成
            _unload_models_for_switch()
    finally:
        with STATE_COND:
            DEVICE_SWITCHING = False
            STATE_COND.notify_all()
    device, device_name = _resolve_device()
    print("[漫嵌 OCR] 推理设备已设为 %s（实际：%s%s）" % (
        DEVICE_PREF, device, (" · " + device_name) if device_name else ""), flush=True)
    return {"ok": True, "device_pref": DEVICE_PREF, "device": device,
            "device_name": device_name, "cuda_available": _cuda_available()}


def _release_idle_models():
    """长时间无 OCR 请求时释放两个识别模型与临时张量，降低服务后台常驻内存。"""
    global ENGINE, YUZU_ENGINE
    import gc
    with OCR_LOAD_LOCK:
        with YUZU_LOAD_LOCK:
            with STATE_LOCK:
                if OCR_ACTIVE > 0 or (ENGINE is None and YUZU_ENGINE is None):
                    return False
                ENGINE = None
                YUZU_ENGINE = None
    gc.collect()
    _empty_cuda_cache()
    # 将已释放模型的堆页归还系统并收缩工作集，让后台常驻内存真正降下来
    try:
        import ctypes
        from ctypes import wintypes
        try:
            ctypes.CDLL("ucrtbase")._heapmin()
        except Exception:
            pass
        k32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.EmptyWorkingSet.argtypes = [wintypes.HANDLE]
        psapi.EmptyWorkingSet.restype = wintypes.BOOL
        psapi.EmptyWorkingSet(k32.GetCurrentProcess())
    except Exception:
        pass
    ws, priv = _model_footprint_mb()
    print("[漫嵌 OCR] 空闲 %.0fs，已释放 OCR / 字体识别模型内存（当前工作集 %.1fMB / 私有 %.1fMB；下次识别按需重载）" % (
        OCR_IDLE_UNLOAD_SEC, ws, priv), flush=True)
    return True


def _model_watchdog():
    """后台守护线程：清理过期报告 + 空闲模型释放。"""
    global LAST_OCR_AT
    while True:
        try:
            time.sleep(WATCHDOG_INTERVAL_SEC)
            if REPORT_TTL_SEC > 0:
                purge_expired_reports()
            if OCR_IDLE_UNLOAD_SEC <= 0 or not ENGINE_READY:
                continue
            with STATE_LOCK:
                active = OCR_ACTIVE
                idle = time.time() - LAST_OCR_AT
            if active == 0 and idle >= OCR_IDLE_UNLOAD_SEC:
                _release_idle_models()
        except Exception:
            pass


# ---------------------------------------------------------------- 图像工具

def imread_unicode(path):
    data = np.fromfile(path, dtype=np.uint8)
    if data.size == 0:
        raise ValueError("empty image file")
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("cannot decode image")
    return img


def read_clipboard_image():
    """读取系统剪贴板里的图像（Photoshop 复制选区后的 DIB），转为 BGR ndarray。
    透明区域先合成到白底，避免 OCR 把透明当成黑底。"""
    from PIL import ImageGrab
    pil = ImageGrab.grabclipboard()
    if pil is None:
        raise ValueError("剪贴板里没有图片")
    if isinstance(pil, list):
        raise ValueError("剪贴板里不是图像")
    if pil.mode in ("RGBA", "LA") or (pil.mode == "P" and "transparency" in pil.info):
        rgba = pil.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        bg.alpha_composite(rgba)
        pil = bg.convert("RGB")
    else:
        pil = pil.convert("RGB")
    return cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)


def crop_poly(img, poly):
    """按四边形裁出文字行（透视为水平矩形）；返回 BGR crop"""
    pts = np.asarray(poly, dtype=np.float32).reshape(-1, 2)
    if pts.shape[0] != 4:
        x0, y0 = pts.min(axis=0)
        x1, y1 = pts.max(axis=0)
        return img[max(0, int(y0)):max(1, int(y1)), max(0, int(x0)):max(1, int(x1))], (float(x0), float(y0), float(x1), float(y1))
    # 给四个点排序：左上、右上、右下、左下
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).reshape(-1)
    tl = pts[np.argmin(s)]
    br = pts[np.argmax(s)]
    tr = pts[np.argmin(d)]
    bl = pts[np.argmax(d)]
    src = np.array([tl, tr, br, bl], dtype=np.float32)
    w = max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl))
    h = max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr))
    w = max(2, int(round(w)))
    h = max(2, int(round(h)))
    dst = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
    try:
        M = cv2.getPerspectiveTransform(src, dst)
        out = cv2.warpPerspective(img, M, (w, h), borderMode=cv2.BORDER_REPLICATE)
    except Exception:
        x0, y0 = pts.min(axis=0)
        x1, y1 = pts.max(axis=0)
        out = img[max(0, int(y0)):max(1, int(y1)), max(0, int(x0)):max(1, int(x1))]
        if out.size == 0:
            out = np.ones((h, w, 3), dtype=np.uint8) * 255
    xs = pts[:, 0]
    ys = pts[:, 1]
    bbox = (float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max()))
    return out, bbox


# ---------------------------------------------------------------- 断句 / 合并
# 检测模型经常把同一句话拆成多个框（竖排多列、横排一行被切断、一句话换行），
# 这里按几何距离把它们重新拼成一句话：离得近的文字合并到同一个结果里，
# 同一行/同一列内部直接拼接，换行/换列之间保留换行符。

def _is_punct_only_text(text):
    """只有标点 / 符号、没有文字和数字的碎片（如单独的 ？ ～ ！ —）。"""
    s = re.sub(r"\s+", "", str(text or ""))
    if not s:
        return False
    return not bool(re.search(r"[0-9A-Za-z\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]", s))


def _join_ocr_text(a, b, vertical=False):
    a = (a or "").strip()
    b = (b or "").strip()
    if not a:
        return b
    if not b:
        return a
    if vertical:
        return a + b
    ac, bc = a[-1], b[0]
    if ac.isascii() and ac.isalnum() and bc.isascii() and bc.isalnum():
        return a + " " + b
    return a + b


def _union_box(boxes):
    x1 = min(b[0] for b in boxes)
    y1 = min(b[1] for b in boxes)
    x2 = max(b[2] for b in boxes)
    y2 = max(b[3] for b in boxes)
    return [float(x1), float(y1), float(x2), float(y2)]


def _pick_font_crop(parts):
    """合并后的文字块用于字体识别的裁剪图：优先取文字最多（其次面积最大）的那一行/列。"""
    best = None
    best_key = (-1, -1)
    for p in parts:
        if not isinstance(p, dict):
            continue
        c = p.get("crop")
        if c is None or getattr(c, "size", 0) == 0:
            continue
        n = len(str(p.get("text") or "").replace("\n", "").strip())
        try:
            area = int(c.shape[0]) * int(c.shape[1])
        except Exception:
            area = 0
        key = (n, area)
        if best is None or key > best_key:
            best = c
            best_key = key
    return best


def _pack_merged(parts, vertical):
    if len(parts) == 1:
        p = parts[0]
        return {
            "text": p["text"],
            "score": float(p["score"]),
            "det": float(p["det"]),
            "box": list(p["box"]),
            "poly": p["poly"],
            "vertical": bool(vertical),
            "fontPx": round(_unit_size(p), 2),
            "crop": p["crop"],
            "fontCrop": p.get("fontCrop") if p.get("fontCrop") is not None else p["crop"],
        }
    text = parts[0]["text"]
    score_w = float(parts[0]["score"]) * max(1, len(text))
    total_w = max(1, len(text))
    dets = [float(parts[0]["det"])]
    boxes = [parts[0]["box"]]
    for p in parts[1:]:
        text = _join_ocr_text(text, p["text"], vertical=vertical)
        w = max(1, len(p["text"]))
        score_w += float(p["score"]) * w
        total_w += w
        dets.append(float(p["det"]))
        boxes.append(p["box"])
    box = _union_box(boxes)
    return {
        "text": text,
        "score": round(score_w / total_w, 4),
        "det": round(sum(dets) / len(dets), 4),
        "box": box,
        "poly": [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]],
        "vertical": bool(vertical),
        "fontPx": round(_median([_unit_size(p) for p in parts]), 2),
        "crop": parts[0]["crop"],
        "fontCrop": _pick_font_crop(parts) if _pick_font_crop(parts) is not None else parts[0]["crop"],
    }


def _unit_size(it):
    """估算一个文字框里单个字的大小，用来判断「离得很近」。"""
    b = it["box"]
    w = max(1.0, b[2] - b[0])
    h = max(1.0, b[3] - b[1])
    if it.get("vertical"):
        n = max(1, len((it.get("text") or "").strip()))
        return max(1.0, (w + h / float(n)) / 2.0)
    return h


def _median(vals):
    if not vals:
        return 1.0
    s = sorted(vals)
    m = len(s) // 2
    if len(s) % 2:
        return float(s[m])
    return (float(s[m - 1]) + float(s[m])) / 2.0


def _pack_block(records, vertical, sep="\n"):
    """把多行 / 多列拼成一个结果，行与行之间保留换行符。"""
    if len(records) == 1:
        r = dict(records[0])
        r["vertical"] = bool(vertical)
        if not r.get("fontPx"):
            r["fontPx"] = round(_unit_size(r), 2)
        return r
    texts = [str(r.get("text") or "").strip() for r in records]
    text = sep.join(t for t in texts if t)
    score_w = 0.0
    total_w = 0
    dets = []
    boxes = []
    for r in records:
        t = str(r.get("text") or "").strip()
        w = max(1, len(t))
        score_w += float(r["score"]) * w
        total_w += w
        dets.append(float(r["det"]))
        boxes.append(r["box"])
    box = _union_box(boxes)
    return {
        "text": text,
        "score": round(score_w / max(1, total_w), 4),
        "det": round(sum(dets) / max(1, len(dets)), 4),
        "box": box,
        "poly": [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]],
        "vertical": bool(vertical),
        "fontPx": round(_median([float(r.get("fontPx") or _unit_size(r)) for r in records]), 2),
        "crop": records[0]["crop"],
        "fontCrop": _pick_font_crop(records) if _pick_font_crop(records) is not None else records[0]["crop"],
    }


def _merge_vertical_columns(cols):
    """竖排文字：同一列内上下碎块先拼好，再把离得近的相邻列合成一句话（列间保留换行）。"""
    if not cols:
        return []

    n = len(cols)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i, j):
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[rj] = ri

    # 1) 同一列里被上下切开的碎块合并
    for i in range(n):
        bi = cols[i]["box"]
        wi = max(1.0, bi[2] - bi[0])
        ui = _unit_size(cols[i])
        cxi = (bi[0] + bi[2]) / 2.0
        for j in range(i + 1, n):
            bj = cols[j]["box"]
            wj = max(1.0, bj[2] - bj[0])
            uj = _unit_size(cols[j])
            cxj = (bj[0] + bj[2]) / 2.0
            xov = max(0.0, min(bi[2], bj[2]) - max(bi[0], bj[0]))
            same_col = (xov / max(1.0, min(wi, wj)) >= 0.5) or (abs(cxi - cxj) <= max(wi, wj) * 0.45)
            if not same_col:
                continue
            vgap = max(bi[1], bj[1]) - min(bi[3], bj[3])
            lim = max(ui, uj) * 1.5
            if vgap <= lim:
                union(i, j)
            elif vgap <= max(ui, uj) * 4.5:
                # 竖排省略号等大间隙：同列两块之间没有其它同列文字侵入时，放宽合并阈值
                gy0 = min(bi[3], bj[3])
                gy1 = max(bi[1], bj[1])
                cx0 = min(bi[0], bj[0])
                cx1 = max(bi[2], bj[2])
                blocked = False
                for k in range(n):
                    if k == i or k == j:
                        continue
                    bk = cols[k]["box"]
                    wk = max(1.0, bk[2] - bk[0])
                    xovk = max(0.0, min(cx1, bk[2]) - max(cx0, bk[0]))
                    if xovk / max(1.0, min(max(wi, wj), wk)) < 0.35:
                        continue
                    if bk[3] > gy0 and bk[1] < gy1:
                        blocked = True
                        break
                if not blocked:
                    union(i, j)

    col_groups = {}
    for i in range(n):
        col_groups.setdefault(find(i), []).append(i)

    col_recs = []
    for idxs in col_groups.values():
        idxs.sort(key=lambda k: cols[k]["box"][1])
        rec = _pack_merged([cols[k] for k in idxs], True)
        unit = _median([_unit_size(cols[k]) for k in idxs])
        col_recs.append((rec, unit))

    col_recs.sort(key=lambda pair: -((pair[0]["box"][0] + pair[0]["box"][2]) / 2.0))
    m = len(col_recs)
    parent = list(range(m))

    def find2(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union2(i, j):
        ri, rj = find2(i), find2(j)
        if ri != rj:
            parent[rj] = ri

    # 2) 离得近的相邻列合成一句；不再按句末标点强行拆开
    for i in range(m):
        bi = col_recs[i][0]["box"]
        ui = col_recs[i][1]
        cxi = (bi[0] + bi[2]) / 2.0
        for j in range(i + 1, m):
            bj = col_recs[j][0]["box"]
            uj = col_recs[j][1]
            cxj = (bj[0] + bj[2]) / 2.0
            u = max(1.0, (ui + uj) / 2.0)
            if cxi >= cxj:
                gap_x = bi[0] - bj[2]
            else:
                gap_x = bj[0] - bi[2]
            if gap_x > u * 1.35:
                continue
            if gap_x < -u * 0.9:
                continue
            ygap = max(0.0, max(bi[1], bj[1]) - min(bi[3], bj[3]))
            if ygap > u * 1.15:
                continue
            union2(i, j)

    blocks = {}
    for i in range(m):
        blocks.setdefault(find2(i), []).append(i)

    out = []
    for idxs in blocks.values():
        idxs.sort(key=lambda k: -((col_recs[k][0]["box"][0] + col_recs[k][0]["box"][2]) / 2.0))
        recs = [col_recs[k][0] for k in idxs]
        out.append(_pack_block(recs, True, sep="\n"))
    return out


def _merge_horizontal_rows(items):
    """横排文字：同行碎块拼在一起，再把离得近的换行拼成一句话（换行保留为 \\n）。"""
    if not items:
        return []
    items = sorted(items, key=lambda it: ((it["box"][1] + it["box"][3]) / 2.0, it["box"][0]))

    visual_lines = []
    for it in items:
        b = it["box"]
        h = max(1.0, b[3] - b[1])
        cy = (b[1] + b[3]) / 2.0
        best_idx = -1
        best_dy = 1e18
        for li, line in enumerate(visual_lines):
            lb = _union_box([x["box"] for x in line])
            lh = max(1.0, lb[3] - lb[1])
            lcy = (lb[1] + lb[3]) / 2.0
            ov = max(0.0, min(b[3], lb[3]) - max(b[1], lb[1]))
            if ov / max(1.0, min(h, lh)) >= 0.45 and abs(cy - lcy) <= max(h, lh) * 0.5:
                if abs(cy - lcy) < best_dy:
                    best_dy = abs(cy - lcy)
                    best_idx = li
        if best_idx >= 0:
            visual_lines[best_idx].append(it)
        else:
            visual_lines.append([it])

    line_records = []
    for line in visual_lines:
        line.sort(key=lambda x: x["box"][0])
        parts = []
        for it in line:
            if not parts:
                parts = [it]
                continue
            prev_box = _union_box([p["box"] for p in parts])
            gap = it["box"][0] - prev_box[2]
            mh = max(max(1.0, prev_box[3] - prev_box[1]), max(1.0, it["box"][3] - it["box"][1]))
            if gap <= mh * 1.25:
                parts.append(it)
            else:
                line_records.append(_pack_merged(parts, False))
                parts = [it]
        if parts:
            line_records.append(_pack_merged(parts, False))

    line_records.sort(key=lambda it: ((it["box"][1] + it["box"][3]) / 2.0, it["box"][0]))
    n = len(line_records)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i, j):
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[rj] = ri

    # 上下相邻且水平方向对齐/重叠的视觉行视为同一句话的换行
    for i in range(n):
        bi = line_records[i]["box"]
        cyi = (bi[1] + bi[3]) / 2.0
        for j in range(i + 1, n):
            bj = line_records[j]["box"]
            cyj = (bj[1] + bj[3]) / 2.0
            if cyi <= cyj:
                ub, lb = bi, bj
            else:
                ub, lb = bj, bi
            ph = max(1.0, ub[3] - ub[1])
            ch = max(1.0, lb[3] - lb[1])
            mh = max(ph, ch)
            vgap = lb[1] - ub[3]
            if vgap < -0.5 * mh or vgap > 1.25 * mh:
                continue
            xov = max(0.0, min(ub[2], lb[2]) - max(ub[0], lb[0]))
            min_w = max(1.0, min(ub[2] - ub[0], lb[2] - lb[0]))
            aligned = (xov / min_w >= 0.18) or (abs(ub[0] - lb[0]) <= mh * 1.6) or (
                abs((ub[0] + ub[2]) / 2.0 - (lb[0] + lb[2]) / 2.0) <= mh * 1.6
            )
            if aligned:
                union(i, j)

    blocks = {}
    for i in range(n):
        blocks.setdefault(find(i), []).append(i)

    out = []
    for idxs in blocks.values():
        idxs.sort(key=lambda k: ((line_records[k]["box"][1] + line_records[k]["box"][3]) / 2.0,
                                 line_records[k]["box"][0]))
        recs = [line_records[k] for k in idxs]
        out.append(_pack_block(recs, False, sep="\n"))
    return out


def merge_recognized_lines(items, prefer_vertical=False):
    if not items:
        return []
    vertical_items = [it for it in items if it.get("vertical")]
    horizontal_items = [it for it in items if not it.get("vertical")]

    def _col_aligned(it, verts):
        b = it.get("box") or [0, 0, 1, 1]
        w = max(1.0, float(b[2]) - float(b[0]))
        cx = (float(b[0]) + float(b[2])) / 2.0
        for v in verts:
            vb = v.get("box") or [0, 0, 1, 1]
            vw = max(1.0, float(vb[2]) - float(vb[0]))
            xov = max(0.0, min(float(b[2]), float(vb[2])) - max(float(b[0]), float(vb[0])))
            if xov / max(1.0, min(w, vw)) >= 0.45:
                return True
            vcx = (float(vb[0]) + float(vb[2])) / 2.0
            if abs(cx - vcx) <= max(w, vw) * 0.45:
                return True
        return False

    # 选区以竖排为主（或已有竖排块）时：短文本碎片与已有竖排块同列对齐 → 也改判竖排进入竖列合并
    sel_vertical = bool(prefer_vertical) or (len(vertical_items) > 0 and len(vertical_items) * 2 >= max(1, len(items)))
    for it in list(horizontal_items):
        text = str(it.get("text") or "")
        b = it.get("box") or [0, 0, 1, 1]
        w = max(1.0, float(b[2]) - float(b[0]))
        h = max(1.0, float(b[3]) - float(b[1]))
        mark = False
        if _is_punct_only_text(text) and h >= w * 1.15:
            # 单独的标点碎片容易因尺寸小被误判成横排：竖长框按竖排处理
            mark = True
        elif sel_vertical and h >= w * 0.75:
            compact = re.sub(r"\s+", "", text)
            if 0 < len(compact) <= 4 and (_col_aligned(it, vertical_items) or prefer_vertical):
                mark = True
        if mark:
            it["vertical"] = True
            horizontal_items.remove(it)
            vertical_items.append(it)
    merged = []
    if vertical_items:
        merged.extend(_merge_vertical_columns(vertical_items))
    if horizontal_items:
        merged.extend(_merge_horizontal_rows(horizontal_items))
    if merged:
        avg_h = float(np.median([max(1.0, it["box"][3] - it["box"][1]) for it in merged]))
        row_h = max(8.0, avg_h * 0.55)

        def sort_key(it):
            b = it["box"]
            cy = (b[1] + b[3]) / 2.0
            row = int(round(cy / row_h))
            return (row, -b[2])

        merged.sort(key=sort_key)
    return merged


# 字体识别报告存储 / 渲染已抽到 report_core.py（供 OCR 与报告服务共用）
def build_font_match(selection_img_bgr, text, yuzu_top, vertical=False):
    """仅使用 YuzuMarker 模型输出构建字体候选（不查询本地系统/本地 Fonts 文件夹字形）。

    整个选区图像送入模型推理一次，所有文字行共用同一份按模型置信度降序排列的候选字体。
    """
    yeng = YUZU_ENGINE
    if yeng is None or not yuzu_top:
        return None
    cands = []
    for y in yuzu_top:
        try:
            idx = int(y.get("index"))
            prob = max(0.0, float(y.get("prob") or 0.0))
        except Exception:
            continue
        if idx < 0 or idx >= len(yeng.labels):
            continue
        lbl = yeng.labels[idx]
        cands.append({
            "name": lbl["name"],
            "path": lbl["path"],
            "language": lbl["language"],
            "datasetIndex": idx,
            "modelProb": round(prob, 6),
            "score": round(prob, 6),
            "source": "model",
        })
    if not cands:
        return None
    cands.sort(key=lambda c: (float(c.get("score") or 0.0), -int(c.get("datasetIndex") or 0)), reverse=True)
    for i, c in enumerate(cands):
        c["rank"] = i + 1
    top = cands[0]

    rid = uuid.uuid4().hex[:16]
    img_jpg = b""
    try:
        if selection_img_bgr is not None and getattr(selection_img_bgr, "size", 0) > 0:
            thumb = selection_img_bgr
            th, tw = thumb.shape[:2]
            max_side = max(th, tw)
            if max_side > REPORT_THUMB_MAX:
                sc = float(REPORT_THUMB_MAX) / float(max_side)
                thumb = cv2.resize(selection_img_bgr, (max(16, int(round(tw * sc))), max(16, int(round(th * sc)))), interpolation=cv2.INTER_AREA)
            ok, enc = cv2.imencode(".jpg", thumb, [int(cv2.IMWRITE_JPEG_QUALITY), 82])
            if ok:
                img_jpg = enc.tobytes()
    except Exception:
        img_jpg = b""
    report = {
        "id": rid,
        "text": str(text or ""),
        "vertical": bool(vertical),
        "created": time.time(),
        "cropJpg": img_jpg,
        "candidates": cands,
        "modelAvailable": True,
    }
    with REPORT_STORE_LOCK:
        REPORT_STORE[rid] = report
        _report_store_purge_locked()
    try:
        save_report_to_disk(report)
    except Exception:
        pass

    return {
        "name": top["name"],
        "score": round(float(top["score"]), 4),
        "source": "model",
        "datasetIndex": top["datasetIndex"],
        "datasetPath": top["path"],
        "language": top["language"],
        "modelProb": top["modelProb"],
        "candidateCount": len(cands),
        "reportId": rid,
        "reportUrl": "/font-report/" + rid,
    }


# ---------------------------------------------------------------- OCR 选区图像缓存
# 右键「识别字体」不再调用定位选区/复制剪贴板，而是直接用 OCR 时读到的选区原图按行框裁剪，
# 因此 /ocr 成功时把原始选区图像按 imageId 暂存在内存里（最多 3 张 + 总量上限，超出淘汰最旧）。
OCR_IMAGE_STORE = OrderedDict()
OCR_IMAGE_STORE_LOCK = threading.Lock()
OCR_IMAGE_STORE_MAX = 3
OCR_IMAGE_STORE_MAX_BYTES = 48 * 1024 * 1024


def store_ocr_image(img):
    if img is None or getattr(img, "size", 0) <= 0:
        return ""
    image_id = uuid.uuid4().hex[:16]
    arr = np.array(img, copy=True)
    with OCR_IMAGE_STORE_LOCK:
        OCR_IMAGE_STORE[image_id] = arr
        while len(OCR_IMAGE_STORE) > OCR_IMAGE_STORE_MAX:
            OCR_IMAGE_STORE.popitem(last=False)
        while len(OCR_IMAGE_STORE) > 1:
            total = sum(int(v.nbytes) for v in OCR_IMAGE_STORE.values())
            if total <= OCR_IMAGE_STORE_MAX_BYTES:
                break
            OCR_IMAGE_STORE.popitem(last=False)
    return image_id


def get_ocr_image(image_id):
    key = str(image_id or "").strip()
    if not key:
        return None
    with OCR_IMAGE_STORE_LOCK:
        img = OCR_IMAGE_STORE.get(key)
        if img is not None:
            OCR_IMAGE_STORE.move_to_end(key)
        return img


# ---------------------------------------------------------------- OCR 裁剪与标点后处理

_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")


def _is_cjk_char(ch):
    return bool(ch) and bool(_CJK_CHAR_RE.match(ch))


_ELLIPSIS_RUN_RE = re.compile(r"(?:\.{3,}|．{3,}|…+|‥+)")


def normalize_ellipsis(text):
    """把连续的点/省略号统一成一个三点省略号「…」。
    OCR 常把原本三点的「...」输出成六点「……」（或反过来多个省略号连在一起），
    这里统一收成单个三点省略号，避免三个点变成六个点。"""
    s = str(text or "")
    if not s:
        return s
    try:
        return _ELLIPSIS_RUN_RE.sub("…", s)
    except Exception:
        return s


def normalize_ocr_punctuation(text):
    """中文语境下的标点规范化：把紧邻中文的半角标点/括号统一成全角。
    - 只在中文语境生效，英文、数字（如 3.14、1,000、Hello, world!、Version 2.0 (2026-12-19)）保持原样；
    - 成对半角括号内只要含中文就整体转全角，避免只转一边出现「（… )」这种半全角混用。"""
    s = str(text or "")
    if not s:
        return s
    try:
        def _paren(m):
            inner = m.group(1)
            return ("（" + inner + "）") if _CJK_CHAR_RE.search(inner) else m.group(0)
        s = re.sub(r"\(([^()]*)\)", _paren, s)
        table = {",": "，", "!": "！", "?": "？", ":": "：", ";": "；"}
        out = []
        n = len(s)
        for i, ch in enumerate(s):
            prev_ch = s[i - 1] if i > 0 else ""
            next_ch = s[i + 1] if i + 1 < n else ""
            if ch == "(" and _is_cjk_char(next_ch):
                out.append("（")
            elif ch == ")" and _is_cjk_char(prev_ch):
                out.append("）")
            elif ch in table and (_is_cjk_char(prev_ch) or _is_cjk_char(next_ch)):
                out.append(table[ch])
            elif ch == "." and _is_cjk_char(prev_ch) and next_ch != ".":
                out.append("。")
            else:
                out.append(ch)
        return normalize_ellipsis("".join(out))
    except Exception:
        return s


def normalize_vertical_punctuation(text):
    """竖排文字末尾的点状标点规范化：模型常把竖排省略号识别成末尾的「：」或「..」/「.」，
    统一成单个三点省略号「…」，不再扩成六点「……」（避免把原本三点的省略号变成六个点）。
    仅当前一个字符是中文/句末标点时生效。"""
    s = str(text or "")
    if not s:
        return s
    try:
        s = normalize_ellipsis(s)
        m = re.search(r"([：:]|\.{1,2}|．{1,2})\s*$", s)
        if not m:
            return s
        prev = s[:m.start()]
        if not prev:
            return s
        last = prev[-1]
        if not (_is_cjk_char(last) or last in "」』）】》〉”’！？!?"):
            return s
        return prev + "…"
    except Exception:
        return s


def pad_ocr_rec_crop(img, raw_crop, bbox):
    """给送进识别模型的文字行裁剪图四周补一点原图背景（沿文字行方向补得多、垂直方向补得少）。
    检测框贴得紧时，行首/行尾的标点（… ， 括号 —— ！？）容易被裁掉或识别成半角；
    补边只影响识别输入，返回给前端的文字框仍使用原检测框坐标。"""
    try:
        if raw_crop is None or getattr(raw_crop, "size", 0) == 0:
            return raw_crop
        h, w = raw_crop.shape[:2]
        if h < 1 or w < 1:
            return raw_crop
        vertical = h >= w * 1.25
        thick = max(1, min(h, w))
        long_pad = max(6, min(12, int(round(thick * 0.25))))
        perp_pad = max(2, min(6, int(round(thick * 0.10))))
        if vertical:
            pad_l = pad_r = perp_pad
            pad_t = pad_b = long_pad
        else:
            pad_l = pad_r = long_pad
            pad_t = pad_b = perp_pad
        ih, iw = img.shape[:2]
        x0 = int(round(float(bbox[0])))
        y0 = int(round(float(bbox[1])))
        x1 = int(round(float(bbox[2])))
        y1 = int(round(float(bbox[3])))
        ex0 = max(0, x0 - pad_l)
        ex1 = min(iw, x1 + pad_r)
        ey0 = max(0, y0 - pad_t)
        ey1 = min(ih, y1 + pad_b)
        if ex0 == x0 and ex1 == x1 and ey0 == y0 and ey1 == y1:
            return raw_crop
        crop = img[ey0:ey1, ex0:ex1]
        if crop is None or crop.size == 0:
            return raw_crop
        return crop
    except Exception:
        return raw_crop


# ---------------------------------------------------------------- HTTP 服务

def _parse_max_side(body):
    """解析并夹紧 max_side：非法值回退 1800，范围限制在 [64, 4096]。"""
    try:
        v = int((body or {}).get("max_side", 1800) or 1800)
    except Exception:
        v = 1800
    return max(64, min(4096, v))


def _parse_pad_origin(body, clip_w, clip_h):
    """解析客户端传回的选区外扩信息（origin=[L,T]、origSize=[W,H]）。
    返回 (pad_l, pad_t, sel_w, sel_h, expanded)，旧客户端缺省视为未外扩。"""
    pad_l = pad_t = 0
    sel_w, sel_h = clip_w, clip_h
    try:
        origin = (body or {}).get("origin")
        if origin and len(origin) >= 2:
            pad_l = max(0, int(round(float(origin[0]))))
            pad_t = max(0, int(round(float(origin[1]))))
    except Exception:
        pad_l = pad_t = 0
    try:
        osz = (body or {}).get("origSize")
        if osz and len(osz) >= 2:
            sel_w = max(1, int(round(float(osz[0]))))
            sel_h = max(1, int(round(float(osz[1]))))
    except Exception:
        sel_w, sel_h = clip_w, clip_h
    pad_l = max(0, min(pad_l, max(0, clip_w - 1)))
    pad_t = max(0, min(pad_t, max(0, clip_h - 1)))
    sel_w = max(1, min(sel_w, clip_w - pad_l))
    sel_h = max(1, min(sel_h, clip_h - pad_t))
    expanded = (pad_l > 0 or pad_t > 0 or sel_w < clip_w or sel_h < clip_h)
    return pad_l, pad_t, sel_w, sel_h, expanded


def _box_in_region_keep(poly, region_w, region_h, min_overlap=0.35):
    """检测框与原选区 [0,0,region_w,region_h] 重叠 >= min_overlap，或中心落在选区内 → 保留。"""
    try:
        arr = np.asarray(poly, dtype=np.float32).reshape(-1, 2)
    except Exception:
        return False
    xs = arr[:, 0]
    ys = arr[:, 1]
    bx1, by1, bx2, by2 = float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())
    bw = max(1.0, bx2 - bx1)
    bh = max(1.0, by2 - by1)
    iw = max(0.0, min(bx2, float(region_w)) - max(bx1, 0.0))
    ih = max(0.0, min(by2, float(region_h)) - max(by1, 0.0))
    if (iw * ih) / (bw * bh) >= min_overlap:
        return True
    cx = (bx1 + bx2) / 2.0
    cy = (by1 + by2) / 2.0
    return (0.0 <= cx <= float(region_w)) and (0.0 <= cy <= float(region_h))


def _detect_subimage(eng, sub_bgr, max_side):
    """对检测用图（外扩后的选区或缩小 pad 后的子图）跑检测；返回缩放前的 polys/scores 与缩放后尺寸。"""
    h, w = sub_bgr.shape[:2]
    scale = 1.0
    work = sub_bgr
    if max(w, h) > max_side:
        scale = float(max_side) / float(max(w, h))
        nw = max(16, int(round(w * scale)))
        nh = max(16, int(round(h * scale)))
        work = cv2.resize(sub_bgr, (nw, nh), interpolation=cv2.INTER_AREA)
    with ENGINE_LOCK:
        polys, scores = eng.detect(cv2.cvtColor(work, cv2.COLOR_BGR2RGB))
    out_polys = []
    for p in polys:
        arr = np.asarray(p, dtype=np.float32)
        if scale != 1.0:
            arr = arr / scale
        out_polys.append(arr)
    return out_polys, [float(s) for s in scores], int(work.shape[1]), int(work.shape[0])


def _split_columns_by_projection(crop_bgr, max_cols=3):
    """近方形 / 偏宽框可能是两列竖排并在一起：按 x 方向墨迹投影切成 2~3 个竖列。
    返回 [(x0, x1, y0, y1), ...]（从左到右）；切不出有效多列时返回 []。"""
    try:
        if crop_bgr is None or getattr(crop_bgr, "size", 0) == 0:
            return []
        gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
        if float(gray.mean()) < 110:
            gray = 255 - gray
        blur = cv2.GaussianBlur(gray, (3, 3), 0)
        _, bw = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        h, w = bw.shape[:2]
        if w < 16 or h < 16:
            return []
        ink = (bw == 0).astype(np.float32)   # 背景亮、墨迹暗：阈值化后 0 为墨迹
        colsum = ink.sum(axis=0)
        if float(colsum.max()) <= 0:
            return []
        thr = max(1.0, h * 0.02)
        active = colsum > thr
        runs = []
        start = None
        for x in range(w):
            if active[x] and start is None:
                start = x
            elif not active[x] and start is not None:
                runs.append([start, x])
                start = None
        if start is not None:
            runs.append([start, w])
        if not runs:
            return []
        merged = [runs[0]]
        min_gap = max(2, int(round(w * 0.06)))
        for r in runs[1:]:
            if r[0] - merged[-1][1] < min_gap:
                merged[-1][1] = r[1]
            else:
                merged.append(r)
        while len(merged) > max_cols:
            gaps = [(merged[i + 1][0] - merged[i][1], i) for i in range(len(merged) - 1)]
            gaps.sort()
            gi = gaps[0][1]
            merged[gi][1] = merged[gi + 1][1]
            del merged[gi + 1]
        out = []
        min_col_w = max(4, int(round(w * 0.14)))
        for x0, x1 in merged:
            if x1 - x0 < min_col_w:
                continue
            ys = np.where(ink[:, x0:x1].sum(axis=1) > 0)[0]
            if ys.size == 0 or (ys[-1] - ys[0] + 1) < h * 0.35:
                continue
            out.append((int(x0), int(x1), int(ys[0]), int(ys[-1]) + 1))
        if 2 <= len(out) <= max_cols:
            return out
    except Exception:
        pass
    return []


def process_ocr(body):
    """执行一次 OCR 请求（同步、CPU 密集，由 /ocr 路由放到线程池里调用）。
    正常复用已加载模型；若模型因长时间空闲被释放，则在本次请求内按需重新加载。"""
    global OCR_ACTIVE, LAST_OCR_AT, DEVICE_PREF
    from fastapi.responses import JSONResponse
    if not isinstance(body, dict):
        return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
    with STATE_COND:
        if DEVICE_SWITCHING:
            return JSONResponse({"ok": False, "error": "正在切换推理设备，请稍后重试"}, status_code=409)
        OCR_ACTIVE += 1
        eng = ENGINE
    try:
        if eng is None:
            eng = _load_ocr_engine()
            if eng is None:
                return JSONResponse({"ok": False, "error": "OCR 模型加载失败：" + (ENGINE_ERROR or "未知错误")}, status_code=503)
        try:
            return _process_ocr_inner(body, eng)
        except Exception as e:
            if getattr(eng, "device", "cpu") == "cuda" and _is_cuda_error(e):
                print("[漫嵌 OCR] CUDA 推理失败，已自动回退 CPU：" + str(e), flush=True)
                DEVICE_PREF = "cpu"
                _unload_models_for_switch()
                eng_cpu = _load_ocr_engine()
                if eng_cpu is not None:
                    return _process_ocr_inner(body, eng_cpu)
            raise
    finally:
        with STATE_COND:
            OCR_ACTIVE -= 1
            LAST_OCR_AT = time.time()
            if OCR_ACTIVE <= 0:
                OCR_ACTIVE = 0
                STATE_COND.notify_all()


def _process_ocr_inner(body, eng):
    from fastapi.responses import JSONResponse
    t0 = time.time()
    image_path = str(body.get("image_path") or "").strip()
    use_clipboard = bool(body.get("clipboard"))
    max_side = _parse_max_side(body)
    if not use_clipboard and not image_path:
        return JSONResponse({"ok": False, "error": "缺少 image_path 或 clipboard 参数"}, status_code=400)
    if image_path and not is_allowed_path(image_path):
        return JSONResponse({"ok": False, "error": "image_path 不在允许的目录内"}, status_code=400)
    try:
        if use_clipboard:
            img = read_clipboard_image()
        else:
            img = imread_unicode(image_path)
    except Exception as e:
        prefix = "读取剪贴板图片失败：" if use_clipboard else "读取图片失败："
        return JSONResponse({"ok": False, "error": prefix + str(e)}, status_code=400)

    # 整页找字后「识别所选框」：从整页剪贴板图里裁出该框（四周补少量上下文），
    # 返回的坐标换算回整页坐标系；整页原图继续用于缓存，供右键「识别字体」按页坐标裁剪
    full_img = img
    page_h, page_w = full_img.shape[:2]
    crop_x0 = crop_y0 = 0
    is_crop = False
    crop_req = body.get("crop")
    if isinstance(crop_req, (list, tuple)) and len(crop_req) >= 4:
        try:
            cx0 = max(0, min(page_w - 2, int(round(float(crop_req[0])))))
            cy0 = max(0, min(page_h - 2, int(round(float(crop_req[1])))))
            cx1 = max(cx0 + 1, min(page_w, int(round(float(crop_req[2])))))
            cy1 = max(cy0 + 1, min(page_h, int(round(float(crop_req[3])))))
            pad = max(4, int(round(min(cx1 - cx0, cy1 - cy0) * 0.08)))
            px0 = max(0, cx0 - pad)
            py0 = max(0, cy0 - pad)
            px1 = min(page_w, cx1 + pad)
            py1 = min(page_h, cy1 + pad)
            img = np.ascontiguousarray(full_img[py0:py1, px0:px1])
            crop_x0, crop_y0 = px0, py0
            is_crop = True
        except Exception:
            img = full_img
            crop_x0 = crop_y0 = 0
            is_crop = False

    clip_h, clip_w = img.shape[:2]
    pad_l, pad_t, sel_w, sel_h, expanded = _parse_pad_origin(body, clip_w, clip_h)
    if is_crop:
        pad_l = pad_t = 0
        sel_w, sel_h = clip_w, clip_h
        expanded = False
    pad_r = max(0, clip_w - pad_l - sel_w)
    pad_b = max(0, clip_h - pad_t - sel_h)

    # 大选区：先找文字，再按「文字包围盒 + 四周留白」裁切工作图，不直接处理整块大选区。
    # 框住整个对话框 / 整页时，直接检测既慢又容易被网点、气泡边框干扰；
    # focus_off 记录工作图左上角在原选区坐标系里的偏移，返回行框仍统一用原选区坐标。
    focus_off = np.array([0.0, 0.0], dtype=np.float32)
    probe_polys = None       # 首轮定位到的文字框（原选区坐标），未缩放时可直接复用
    probe_scores = []
    probe_downscaled = False
    img0 = img
    sel_x0, sel_y0, sel_w0, sel_h0 = pad_l, pad_t, sel_w, sel_h
    if not is_crop and max(sel_w0, sel_h0) >= 480 and sel_w0 * sel_h0 >= 120000:
        try:
            fx0 = max(0, pad_l - 4)
            fy0 = max(0, pad_t - 4)
            fx1 = min(clip_w, pad_l + sel_w0 + 4)
            fy1 = min(clip_h, pad_t + sel_h0 + 4)
            probe = img0[fy0:fy1, fx0:fx1]
            probe_downscaled = max(probe.shape[:2]) > max_side
            p_probe, s_probe, _, _ = _detect_subimage(eng, probe, max_side)
            shift_probe = np.array([fx0 - pad_l, fy0 - pad_t], dtype=np.float32)
            kept, kept_scores = [], []
            for p, sc in zip(p_probe, s_probe):
                if sc < 0.3:
                    continue
                p_sel = np.asarray(p, dtype=np.float32) + shift_probe
                if _box_in_region_keep(p_sel, sel_w0, sel_h0, 0.5):
                    kept.append(p_sel)
                    kept_scores.append(sc)
            if kept:
                xs = np.concatenate([k[:, 0] for k in kept])
                ys = np.concatenate([k[:, 1] for k in kept])
                tx1, ty1, tx2, ty2 = float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())
                tw, th = max(1.0, tx2 - tx1), max(1.0, ty2 - ty1)
                # 检测模型需要足够背景上下文：以文字长边的 15% 外扩（64~160px），
                # 贴太紧会把两列竖排粘成一个宽框、误识别标点。
                margin = max(64.0, min(160.0, max(tw, th) * 0.15))
                cx0 = max(0, int(math.floor(tx1 - margin)) + pad_l)
                cy0 = max(0, int(math.floor(ty1 - margin)) + pad_t)
                cx1 = min(clip_w, int(math.ceil(tx2 + margin)) + pad_l)
                cy1 = min(clip_h, int(math.ceil(ty2 + margin)) + pad_t)
                win_w, win_h = cx1 - cx0, cy1 - cy0
                if win_w >= 32 and win_h >= 32 and win_w * win_h < sel_w0 * sel_h0 * 0.85:
                    img = np.ascontiguousarray(img0[cy0:cy1, cx0:cx1])
                    focus_off = np.array([cx0 - pad_l, cy0 - pad_t], dtype=np.float32)
                    pad_l, pad_t = 0, 0
                    sel_w, sel_h = win_w, win_h
                    pad_r, pad_b = 0, 0
                    expanded = False
                    if not probe_downscaled:
                        probe_polys, probe_scores = kept, kept_scores
        except Exception:
            traceback.print_exc()
            img = img0
            focus_off = np.array([0.0, 0.0], dtype=np.float32)
            probe_polys, probe_scores, probe_downscaled = None, [], False
            pad_l, pad_t, sel_w, sel_h = sel_x0, sel_y0, sel_w0, sel_h0
            pad_r = max(0, clip_w - pad_l - sel_w)
            pad_b = max(0, clip_h - pad_t - sel_h)
            expanded = False

    def _detect_with_pads(pl, pt, pr, pb):
        # 从外扩后的剪贴板图里取 (pl,pt,pr,pb) 范围内的检测图，结果坐标换算回原选区坐标系
        x0 = max(0, pad_l - pl)
        y0 = max(0, pad_t - pt)
        x1 = min(clip_w, pad_l + sel_w + pr)
        y1 = min(clip_h, pad_t + sel_h + pb)
        sub = img[y0:y1, x0:x1]
        polys_, scores_, ww, wh = _detect_subimage(eng, sub, max_side)
        # sub 中坐标 → 外扩图坐标（+x0,+y0）→ 原选区坐标（-pad_l,-pad_t）
        shift = np.array([pad_l - x0, pad_t - y0], dtype=np.float32)
        return [p - shift for p in polys_], scores_, ww, wh

    def _filter_region(polys_, scores_):
        kept_p, kept_s = [], []
        dropped_ = 0
        for p, sc in zip(polys_, scores_):
            if _box_in_region_keep(p, sel_w, sel_h):
                kept_p.append(p)
                kept_s.append(sc)
            else:
                dropped_ += 1
        return kept_p, kept_s, dropped_

    if probe_polys:
        # 首轮定位未缩放、文字框清晰：直接换算到聚焦图坐标复用，省掉第二次检测
        polys = [p - focus_off for p in probe_polys]
        scores = probe_scores
        work_w, work_h = img.shape[1], img.shape[0]
    else:
        try:
            polys, scores, work_w, work_h = _detect_with_pads(pad_l, pad_t, pad_r, pad_b)
        except Exception as e:
            if _is_cuda_error(e) and getattr(eng, "device", "cpu") == "cuda":
                raise
            traceback.print_exc()
            return JSONResponse({"ok": False, "error": "文字检测失败：" + str(e)}, status_code=500)

    # 外扩检测后：过滤掉落在原选区外的邻段文字；若滤掉了外部框且还能缩小 pad，
    # 用小 pad 再检测一次（防邻段贴太近粘连成宽框，最多重试 1 次）
    if expanded:
        polys, scores, dropped = _filter_region(polys, scores)
        if dropped > 0 and (pad_l > 8 or pad_t > 8 or pad_r > 8 or pad_b > 8):
            try:
                pl2 = min(pad_l, 8)
                pt2 = min(pad_t, 8)
                pr2 = min(pad_r, 8)
                pb2 = min(pad_b, 8)
                p2, s2, _, _ = _detect_with_pads(pl2, pt2, pr2, pb2)
                kp2, ks2, _ = _filter_region(p2, s2)
                if kp2:
                    polys, scores = kp2, ks2
            except Exception:
                pass

    # 识别继续使用工作图（外扩后的图，或大选区按文字定位后的裁切图）；
    # 返回坐标与 /font 缓存图统一使用原选区坐标系。
    clip_img = img
    img_orig = np.ascontiguousarray(img0[sel_y0:sel_y0 + sel_h0, sel_x0:sel_x0 + sel_w0])
    orig_h, orig_w = sel_h0, sel_w0

    # 裁切文字行（四周补少量背景，保住行首/行尾标点）
    items = []
    pad_off = np.array([pad_l, pad_t], dtype=np.float32)
    for poly, det_score in zip(polys, scores):
        poly_orig = np.asarray(poly, dtype=np.float32)
        poly_exp = poly_orig + pad_off
        crop, bbox_exp = crop_poly(clip_img, poly_exp)
        if crop.size == 0:
            continue
        h, w = crop.shape[:2]
        if h < 4 or w < 4:
            continue
        crop = pad_ocr_rec_crop(clip_img, crop, bbox_exp)
        h, w = crop.shape[:2]
        if h < 4 or w < 4:
            continue
        ox = float(focus_off[0]) - pad_l
        oy = float(focus_off[1]) - pad_t
        bbox = [float(bbox_exp[0]) + ox, float(bbox_exp[1]) + oy,
                float(bbox_exp[2]) + ox, float(bbox_exp[3]) + oy]
        poly_sel = (poly_orig + np.array([ox, oy], dtype=np.float32)).tolist()
        items.append({"poly": poly_sel, "box": bbox, "crop": crop, "det": float(det_score), "w": w, "h": h})

    # 先按位置排序（漫画阅读顺序：从上到下、同一行从右到左）
    if items:
        avg_h = float(np.median([it["box"][3] - it["box"][1] for it in items]))
        row_h = max(8.0, avg_h * 0.55)

        def sort_key(it):
            b = it["box"]
            cy = (b[1] + b[3]) / 2.0
            row = int(round(cy / row_h))
            return (row, -b[2])

        items.sort(key=sort_key)

    # 竖排识别（两段式 + 选区级竖排先验）：
    # - 高框（h > w*1.25）按 ccw 竖排识别；
    # - 近方形 / 短框（h > w*0.85）也作为竖排候选：选区整体竖长或已有竖长框时先试 ccw，
    #   置信度不足 / 纯标点 / 空结果时第二轮补试另一朝向；明显横长的框仍只做横排，不额外耗时。
    # - 若 YuzuMarker 字体模型已加载（用户用过「识别字体」），用方向头给候选框提供方向先验；没加载时不专门加载。
    # 可用 FONTAGS_OCR_VERT_HINT=0 关闭方向头与竖排先验 / =1 强制竖排先验（默认 auto：已加载才用方向头）。
    tall_flags = []
    not_wide_flags = []
    hints = [None] * len(items)   # True=竖排 / False=横排 / None=未知
    for idx, it in enumerate(items):
        c = it["crop"]
        ch, cw = c.shape[:2]
        tall_flags.append(ch > cw * 1.25)
        not_wide_flags.append(ch > cw * 0.85)
    vert_hint_mode = str(os.environ.get("FONTAGS_OCR_VERT_HINT") or "auto").strip().lower()
    tall_count = sum(1 for f in tall_flags if f)
    if vert_hint_mode == "0":
        vertical_prior = False
    elif vert_hint_mode == "1":
        vertical_prior = True
    else:
        vertical_prior = (tall_count > 0 and tall_count * 2 >= max(1, len(items))) or (orig_h > orig_w * 1.15)
    if any(not_wide_flags) and YUZU_ENGINE is not None and vert_hint_mode != "0":
        # 分批推理候选框方向：一次全塞入 ResNet50 在密集页面会造成较大内存峰值，
        # 每批最多 12 张，保持与文字识别批次一致。
        yeng = YUZU_ENGINE
        cand_idxs = [idx for idx, is_cand in enumerate(not_wide_flags) if is_cand]
        batch_hints = []
        for b0 in range(0, len(cand_idxs), 12):
            sub_idxs = cand_idxs[b0:b0 + 12]
            try:
                batch_hints.extend(yeng.direction_batch([items[idx]["crop"] for idx in sub_idxs]))
            except Exception:
                batch_hints.extend([None] * len(sub_idxs))
        for idx, hint in zip(cand_idxs, batch_hints):
            hints[idx] = hint

    def _variants_for(idx, stage):
        crop = items[idx]["crop"]
        if not not_wide_flags[idx]:
            return [] if stage else [("none", crop)]
        hint = hints[idx]
        verticalish = tall_flags[idx]
        ccw_v = ("ccw", cv2.rotate(crop, cv2.ROTATE_90_COUNTERCLOCKWISE))
        none_v = ("none", crop)
        cw_v = ("cw", cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE))
        if stage == 0:
            if hint is True:
                return [ccw_v]
            if hint is False:
                if verticalish or not vertical_prior:
                    return [none_v]
                return [ccw_v]
            if verticalish or vertical_prior:
                return [ccw_v]
            return [none_v]
        # stage 1：第一轮置信度不够 / 结果可疑时的补试
        prim = (best.get(idx) or {}).get("vname")
        if verticalish:
            if hint is True:
                return [none_v, cw_v]
            if hint is False:
                # 方向头对单独的标点 / 符号容易误判成横排，低置信度时补试逆时针旋转
                return [ccw_v] if prim != "ccw" else [none_v]
            if prim == "ccw":
                return [none_v, cw_v]
            return [ccw_v]
        # 近方形 / 短框：只补试与第一轮不同的另一朝向
        if prim == "ccw":
            return [none_v]
        return [ccw_v]

    def _run_stage(stage, idxs):
        cand_crops = []
        cand_map = []
        for idx in idxs:
            for vname, vcrop in _variants_for(idx, stage):
                cand_crops.append(Image.fromarray(cv2.cvtColor(vcrop, cv2.COLOR_BGR2RGB)))
                cand_map.append((idx, vname, vcrop))
        if not cand_crops:
            return []
        with ENGINE_LOCK:
            recs = eng.recognize(cand_crops)
        return list(zip(cand_map, recs))

    best = {}

    def _consider(idx, vname, vcrop, rec):
        text = normalize_ocr_punctuation(str((rec or {}).get("text", "") or "").strip())
        if not text:
            return
        try:
            score = float((rec or {}).get("score", 0) or 0)
        except Exception:
            score = 0.0
        if not math.isfinite(score) or score < 0:
            score = 0.0
        # 朝向取舍：普通情况原始方向略优先；竖排先验成立时，ccw 竖排读数略优先
        if vname == "none":
            adj = score
        elif vertical_prior and vname == "ccw":
            adj = score + 0.02
        else:
            adj = score - 0.03
        cur = best.get(idx)
        if cur is None or adj > cur["adj"]:
            best[idx] = {"adj": adj, "text": text, "score": score, "vname": vname, "crop": vcrop}

    try:
        for (idx, vname, vcrop), rec in _run_stage(0, list(range(len(items)))):
            _consider(idx, vname, vcrop, rec)
    except Exception as e:
        if _is_cuda_error(e) and getattr(eng, "device", "cpu") == "cuda":
            raise
        traceback.print_exc()
        return JSONResponse({"ok": False, "error": "文字识别失败：" + str(e)}, status_code=500)

    # 第二轮：高框置信度不足 0.90；近方形 / 短框置信度不足 0.95、纯标点或空结果 → 补试另一朝向
    retry_idxs = []
    for idx in range(len(items)):
        if not not_wide_flags[idx]:
            continue
        hit = best.get(idx)
        if not hit:
            retry_idxs.append(idx)
            continue
        score_now = float(hit.get("score") or 0.0)
        text_now = str(hit.get("text") or "").strip()
        if tall_flags[idx]:
            if score_now < 0.90:
                retry_idxs.append(idx)
        else:
            if score_now < 0.95 or _is_punct_only_text(text_now):
                retry_idxs.append(idx)
    if retry_idxs:
        try:
            for (idx, vname, vcrop), rec in _run_stage(1, retry_idxs):
                _consider(idx, vname, vcrop, rec)
        except Exception as e:
            if _is_cuda_error(e) and getattr(eng, "device", "cpu") == "cuda":
                raise
            traceback.print_exc()
            return JSONResponse({"ok": False, "error": "文字识别失败：" + str(e)}, status_code=500)

    # 竖排兜底：两列竖排被检测成一个框（高框或近方形 / 偏宽框）时，
    # 按 x 墨迹投影切成 2~3 列分别 ccw 识别（单列墨迹时切不出多列，不受影响）
    if vertical_prior or any(h is True for h in hints):
        for idx, it in enumerate(items):
            if not not_wide_flags[idx]:
                continue
            c = it["crop"]
            ch, cw = c.shape[:2]
            if cw > ch * 1.7:
                continue   # 明显横排长条框，不做竖列拆分
            hit = best.get(idx)
            text_now = str((hit or {}).get("text") or "").strip()
            score_now = float((hit or {}).get("score") or 0.0)
            has_nl = "\n" in text_now
            suspicious = (hit is None) or (len(text_now.replace("\n", "")) <= 2) or (score_now < 0.90) or (has_nl and ch > cw)
            if not suspicious:
                continue
            cols_split = _split_columns_by_projection(c)
            if not cols_split:
                continue
            try:
                cand_imgs = []
                col_crops = []
                for (x0, x1, y0, y1) in cols_split:
                    px2 = max(1, int(round((x1 - x0) * 0.12)))
                    py2 = max(1, int(round((y1 - y0) * 0.12)))
                    sx0 = max(0, x0 - px2)
                    sx1 = min(cw, x1 + px2)
                    sy0 = max(0, y0 - py2)
                    sy1 = min(ch, y1 + py2)
                    sub = c[sy0:sy1, sx0:sx1]
                    sub = cv2.rotate(sub, cv2.ROTATE_90_COUNTERCLOCKWISE)
                    col_crops.append(sub)
                    cand_imgs.append(Image.fromarray(cv2.cvtColor(sub, cv2.COLOR_BGR2RGB)))
                if len(cand_imgs) < 2:
                    continue
                with ENGINE_LOCK:
                    recs = eng.recognize(cand_imgs)
                texts = []
                scores_w = 0.0
                weight = 0
                for pos in range(len(recs) - 1, -1, -1):   # 竖排从右往左读
                    rr = recs[pos] or {}
                    tt = normalize_ocr_punctuation(str(rr.get("text", "") or "").strip())
                    if not tt:
                        continue
                    texts.append(tt)
                    wgt = max(1, len(tt))
                    scores_w += float(rr.get("score", 0) or 0) * wgt
                    weight += wgt
                if len(texts) >= 2 and weight > 0:
                    split_text = "\n".join(texts)
                    split_score = scores_w / weight
                    plain_now = text_now.replace("\n", "")
                    plain_split = split_text.replace("\n", "")
                    accept = (hit is None) or (split_score >= score_now - 0.05 and (
                        len(plain_split) > len(plain_now) or has_nl or score_now < 0.90))
                    if accept:
                        widest = max(range(len(col_crops)), key=lambda k: int(col_crops[k].size))
                        best[idx] = {"adj": split_score + (0.02 if vertical_prior else 0.0), "text": split_text,
                                     "score": split_score, "vname": "split", "crop": col_crops[widest]}
            except Exception:
                pass

    lines = []
    recognized = []
    for idx, it in enumerate(items):
        hit = best.get(idx)
        if not hit or not hit["text"].strip():
            continue
        is_vert = (hit["vname"] != "none") or (bool(tall_flags[idx]) and _is_punct_only_text(hit["text"])) or (bool(not_wide_flags[idx]) and bool(vertical_prior) and _is_punct_only_text(hit["text"]))
        recognized.append({
            "text": hit["text"].strip(),
            "score": round(float(hit["score"]), 4),
            "det": round(float(it["det"]), 4),
            "box": [float(v) for v in it["box"]],
            "poly": it["poly"],
            "vertical": is_vert,
            "crop": hit["crop"],
        })

    # 把同一句话被检测框切开的碎片重新拼成完整句子
    merged = merge_recognized_lines(recognized, prefer_vertical=vertical_prior)

    # 默认只做文字识别，不再自动识别字体；字体识别改为右键「识别字体」时调用 /font 按需完成。
    for mi, item in enumerate(merged):
        text = normalize_ellipsis(item["text"])
        if item.get("vertical"):
            text = normalize_vertical_punctuation(text)
        box = [int(round(v)) for v in item["box"]]
        if is_crop:
            # 裁切框识别的结果换算回整页坐标
            box[0] += crop_x0
            box[1] += crop_y0
            box[2] += crop_x0
            box[3] += crop_y0
        # 坐标夹回原选区 / 整页范围，保证生成文字图层不越界
        lim_w = page_w if is_crop else orig_w
        lim_h = page_h if is_crop else orig_h
        box[0] = max(0, min(lim_w - 1, box[0]))
        box[1] = max(0, min(lim_h - 1, box[1]))
        box[2] = max(box[0] + 1, min(lim_w, box[2]))
        box[3] = max(box[1] + 1, min(lim_h, box[3]))
        line_obj = {
            "index": len(lines) + 1,
            "text": text,
            "score": round(float(item["score"]), 4),
            "det": round(float(item["det"]), 4),
            "box": box,
            "polygon": [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]],
            "vertical": bool(item["vertical"]),
            "fontPx": round(float(item.get("fontPx") or 0), 2),
            "fonts": [],
        }
        lines.append(line_obj)

    # 暂存原始选区图像，供右键「识别字体」按行框裁剪使用（不再改动 Photoshop 选区）；
    # 裁切框模式下行框是整页坐标，因此缓存整页原图
    image_id = ""
    try:
        image_id = store_ocr_image(full_img if is_crop else img_orig)
    except Exception:
        image_id = ""

    out_w = page_w if is_crop else orig_w
    out_h = page_h if is_crop else orig_h
    return {
        "ok": True,
        "width": int(out_w),
        "height": int(out_h),
        "clipWidth": int(clip_w),
        "clipHeight": int(clip_h),
        "ocrWidth": int(work_w),
        "ocrHeight": int(work_h),
        "cropOrigin": [int(crop_x0), int(crop_y0)],
        "imageId": image_id,
        "count": len(lines),
        "lines": lines,
        "fontReady": False,
        "fontError": "",
        "device": getattr(ENGINE, "device", "cpu"),
        "device_name": getattr(ENGINE, "device_name", ""),
        "elapsedMs": int((time.time() - t0) * 1000),
    }


def process_font(body):
    """按需识别字体（POST /font）：只加载 YuzuMarker 字体模型，不跑 OCR 文字识别。
    使用 Photoshop 当前选区（或 image_path）读取图片，选区自动外扩后推理，返回 fontMatch 与报告 ID。"""
    global OCR_ACTIVE, LAST_OCR_AT, DEVICE_PREF
    from fastapi.responses import JSONResponse
    if not isinstance(body, dict):
        return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
    with STATE_COND:
        if DEVICE_SWITCHING:
            return JSONResponse({"ok": False, "error": "正在切换推理设备，请稍后重试"}, status_code=409)
        OCR_ACTIVE += 1
    try:
        try:
            return _process_font_inner(body)
        except Exception as e:
            yeng = YUZU_ENGINE
            if yeng is not None and getattr(yeng, "device", "cpu") == "cuda" and _is_cuda_error(e):
                print("[漫嵌 OCR] 字体识别 CUDA 失败，已自动回退 CPU：" + str(e), flush=True)
                DEVICE_PREF = "cpu"
                _unload_models_for_switch()
                if _load_yuzu_engine() is not None:
                    return _process_font_inner(body)
            raise
    finally:
        with STATE_COND:
            OCR_ACTIVE -= 1
            LAST_OCR_AT = time.time()
            if OCR_ACTIVE <= 0:
                OCR_ACTIVE = 0
                STATE_COND.notify_all()


def _process_font_inner(body):
    from fastapi.responses import JSONResponse
    t0 = time.time()
    image_path = str(body.get("image_path") or "").strip()
    use_clipboard = bool(body.get("clipboard"))
    image_id = body.get("imageId") or ""
    box = body.get("box")
    sel_img = None
    if image_path:
        if not is_allowed_path(image_path):
            return JSONResponse({"ok": False, "error": "image_path 不在允许的目录内"}, status_code=400)
        try:
            sel_img = imread_unicode(image_path)
        except Exception as e:
            return JSONResponse({"ok": False, "error": "读取图片失败：" + str(e)}, status_code=400)
    elif use_clipboard:
        try:
            sel_img = read_clipboard_image()
        except Exception as e:
            return JSONResponse({"ok": False, "error": "读取剪贴板图片失败：" + str(e)}, status_code=400)
    else:
        # 右键「识别字体」：从 /ocr 缓存的选区原图中按该行 box 裁剪，不触碰 Photoshop 选区
        full_img = get_ocr_image(image_id)
        if full_img is None:
            return JSONResponse({"ok": False, "error": "选区图像已失效，请重新识别文字后再识别字体"}, status_code=410)
        if isinstance(box, (list, tuple)) and len(box) >= 4:
            try:
                fh, fw = full_img.shape[:2]
                x1 = max(0, min(fw - 1, int(round(float(box[0])))))
                y1 = max(0, min(fh - 1, int(round(float(box[1])))))
                x2 = max(0, min(fw, int(round(float(box[2])))))
                y2 = max(0, min(fh, int(round(float(box[3])))))
            except Exception:
                return JSONResponse({"ok": False, "error": "选区位置格式不正确"}, status_code=400)
            if x2 - x1 < 2 or y2 - y1 < 2:
                return JSONResponse({"ok": False, "error": "选区太小，无法识别字体"}, status_code=400)
            sel_img = full_img[y1:y2, x1:x2].copy()
        else:
            sel_img = np.array(full_img, copy=True)
    yeng = _load_yuzu_engine()
    if yeng is None:
        return JSONResponse({"ok": False, "error": "字体识别模型加载失败：" + (YUZU_ERROR or "未知错误")}, status_code=503)
    try:
        font_input_img = expand_selection_image(sel_img)
        sel_rgb = cv2.cvtColor(font_input_img, cv2.COLOR_BGR2RGB)
        preds_all = yeng.predict([sel_rgb], YUMARKER_TOP_K, chinese_only=True)
        yuzu_top = preds_all[0] if preds_all else []
        if not yuzu_top:
            return JSONResponse({"ok": False, "error": "没有识别到字体结果"}, status_code=422)
        text = str(body.get("text") or "")
        if len(text) > 180:
            text = text[:180] + "…"
        fm = build_font_match(font_input_img, text, yuzu_top, bool(body.get("vertical")))
        if not fm:
            return JSONResponse({"ok": False, "error": "字体匹配失败"}, status_code=500)
        return {
            "ok": True,
            "fontMatch": fm,
            "width": int(sel_img.shape[1]),
            "height": int(sel_img.shape[0]),
            "device": getattr(yeng, "device", "cpu"),
            "device_name": getattr(yeng, "device_name", ""),
            "elapsedMs": int((time.time() - t0) * 1000),
        }
    except Exception as e:
        if _is_cuda_error(e) and getattr(yeng, "device", "cpu") == "cuda":
            raise
        traceback.print_exc()
        return JSONResponse({"ok": False, "error": "字体识别失败：" + str(e)}, status_code=500)


def create_app():
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse

    app = FastAPI(title=SERVICE_NAME)
    add_auth_middleware(app, lambda: SERVICE_TOKEN, lambda: SERVICE_PORT)

    @app.get("/health")
    def health():
        ws, priv = _model_footprint_mb()
        dev, dev_name = _resolve_device()
        torch_ver = ""
        torch_cuda = ""
        try:
            import torch
            torch_ver = str(torch.__version__)
            torch_cuda = str(torch.version.cuda or "")
        except Exception:
            pass
        return {
            "ok": True,
            "service": SERVICE_NAME,
            "api": OCR_API_VERSION,
            "ready": bool(ENGINE_READY),
            "loading": (not bool(ENGINE_READY)) and not bool(ENGINE_ERROR),
            "error": ENGINE_ERROR,
            "font_ready": bool(YUZU_ENGINE is not None),
            "font_error": YUZU_ERROR,
            "font_model": os.path.basename(YUZU_ENGINE.model_path) if YUZU_ENGINE is not None else "",
            "models": model_root(),
            "models_loaded": {
                "ocr": ENGINE is not None,
                "font": YUZU_ENGINE is not None,
            },
            "idle_unload_sec": OCR_IDLE_UNLOAD_SEC,
            "memory": {"working_mb": ws, "private_mb": priv},
            "reports": len(REPORT_STORE),
            "device": dev,
            "device_name": dev_name,
            "device_pref": DEVICE_PREF,
            "cuda_available": _cuda_available(),
            "torch_version": torch_ver,
            "torch_cuda": torch_cuda,
        }

    @app.post("/device")
    async def device_api(request: Request):
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        return set_device_pref(body.get("device"))

    @app.post("/ocr")
    async def ocr_api(request: Request):
        # 首次加载未完成 / 加载失败时返回 503；空闲释放后 ENGINE_READY 仍为 True，
        # 请求会进入 process_ocr 按需重新加载模型。
        if not ENGINE_READY and ENGINE is None:
            if ENGINE_ERROR:
                return JSONResponse({"ok": False, "error": "OCR 模型加载失败：" + ENGINE_ERROR}, status_code=503)
            return JSONResponse({"ok": False, "error": "OCR 模型还没有加载完成"}, status_code=503)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        # 检测 / 识别 都是 CPU 密集的同步操作，放到工作线程执行，
        # 避免阻塞事件循环：识别期间 /health 仍能立即响应，面板轮询不会被卡住
        from starlette.concurrency import run_in_threadpool
        return await run_in_threadpool(process_ocr, body)

    @app.post("/font")
    async def font_api(request: Request):
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        # 字体识别是 CPU 密集的同步操作，放到工作线程执行，避免阻塞 /health
        from starlette.concurrency import run_in_threadpool
        return await run_in_threadpool(process_font, body)

    return app


def main():
    global ENGINE, ENGINE_READY, SERVICE_TOKEN, SERVICE_PORT, DEVICE_PREF
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("FONTAGS_OCR_PORT") or os.environ.get("MANG_OCR_PORT") or 0))
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--token", default="")
    parser.add_argument("--device", default="", help="推理设备偏好：auto / cpu / gpu（默认取 FONTAGS_OCR_DEVICE 或 auto）")
    args = parser.parse_args()

    if args.device and str(args.device).strip().lower() in ("auto", "cpu", "gpu"):
        DEVICE_PREF = str(args.device).strip().lower()

    explicit_token = bool((args.token or os.environ.get("FONTAGS_SERVICE_TOKEN") or "").strip())
    SERVICE_TOKEN = resolve_token(args.token)
    SERVICE_PORT = resolve_port(args.port)
    if not explicit_token:
        print("[漫嵌 OCR] 未提供 --token，已生成本次访问令牌：" + SERVICE_TOKEN, flush=True)

    print("[漫嵌 OCR] 正在启动离线服务并后台加载 PP-OCRv6 medium 模型… det=" + det_dir() + " rec=" + rec_dir(), flush=True)
    # 模型放到后台线程加载：uvicorn 先监听端口，/health 立刻可访问（loading=true），
    # 面板不会因为长时间连不上服务而误以为进程没起来、重复拉起多个实例。
    loader = threading.Thread(target=init_engine, daemon=True)
    loader.start()
    threading.Thread(target=_model_watchdog, daemon=True).start()

    import uvicorn
    app = create_app()
    print("[漫嵌 OCR] 服务已监听 http://%s:%d（模型加载完成后 /health 的 ready 变为 true）" % (args.host, SERVICE_PORT), flush=True)
    uvicorn.run(app, host=args.host, port=SERVICE_PORT, log_level="warning", access_log=False)


if __name__ == "__main__":
    main()
