# -*- coding: utf-8 -*-
"""
漫嵌 选区 OCR 本地服务（PP-OCRv6 medium det + rec，transformers 推理）

- 仅监听 127.0.0.1，供 Photoshop CEP 面板里的 Node 调用；
- 完全离线运行：PP-OCRv6 det/rec 模型随插件放在 ocr/models/ 下，不再联网下载；
- 运行时优先使用插件自带的 runtime/python（不依赖用户安装 Python 或额外组件）；
- POST /ocr：支持 image_path 或 clipboard=true（直接读取系统剪贴板里的选区图像，
  面板侧由 Photoshop 把选区无损复制到剪贴板，不再创建任何临时文档）；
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
SERVICE_TOKEN = ""
SERVICE_PORT = 0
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
    def __init__(self):
        import torch
        from transformers import AutoImageProcessor, AutoModelForObjectDetection, AutoModelForTextRecognition
        self.torch = torch
        self.ready = False
        self.stage = "loading"
        self.error = ""
        t0 = time.time()
        det_path = ensure_model(det_dir())
        rec_path = ensure_model(rec_dir())
        self.det_proc = AutoImageProcessor.from_pretrained(det_path, local_files_only=True)
        self.det_model = AutoModelForObjectDetection.from_pretrained(det_path, local_files_only=True).eval()
        self.rec_proc = AutoImageProcessor.from_pretrained(rec_path, local_files_only=True)
        self.rec_model = AutoModelForTextRecognition.from_pretrained(rec_path, local_files_only=True).eval()
        self.ready = True
        self.stage = "ready"
        self.load_seconds = round(time.time() - t0, 2)

    def detect(self, img_rgb):
        """img_rgb: HxWx3 uint8；返回 polygons (N,4,2) 和 scores (N,)"""
        torch = self.torch
        pil = Image.fromarray(img_rgb)
        inputs = self.det_proc(images=pil, return_tensors="pt")
        with torch.inference_mode():
            out = self.det_model(**inputs)
        target_sizes = inputs.get("target_sizes")
        if target_sizes is None:
            target_sizes = torch.tensor([img_rgb.shape[0:2]])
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
            inputs = self.rec_proc(images=part, return_tensors="pt")
            with torch.inference_mode():
                out = self.rec_model(**inputs)
            texts = self.rec_proc.post_process_text_recognition(out)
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
        # channels_last：CPU 卷积更友好，实测约再提速 10%，top1 完全一致（概率差 ~1e-6）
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
        print("[漫嵌 OCR] YuzuMarker 字体识别模型已加载：%s（%d 类，其中中文字体 %d 类，%d 线程 channels_last，%s）" % (
            self.model_file, len(self.labels), int(self.chinese_indices.size), self.num_threads, model_path), flush=True)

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
        try:
            arr = np.asarray(crop_bgr, dtype=np.uint8)
            if arr.ndim == 2:
                arr = np.stack([arr, arr, arr], axis=-1)
            pil = Image.fromarray(np.ascontiguousarray(arr[:, :, :3])).convert("RGB").resize((512, 512), Image.BILINEAR)
            x = np.asarray(pil, dtype=np.float32) / 255.0
            x = np.ascontiguousarray(np.transpose(x, (2, 0, 1)))[None, ...]
            x_t = self.torch.from_numpy(x)
            try:
                x_t = x_t.contiguous(memory_format=self.torch.channels_last)
            except Exception:
                pass
            with self.torch.inference_mode():
                out = self.model(x_t)[0].detach().cpu().numpy().astype(np.float32)
            return bool(out[YUMARKER_FONT_COUNT + 1] > out[YUMARKER_FONT_COUNT])
        except Exception:
            return None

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
            print("[漫嵌 OCR] 模型已就绪（%.2fs）" % eng.load_seconds, flush=True)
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
    try:
        import torch
        if hasattr(torch, "cuda") and torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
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


# ---------------------------------------------------------------- 笔形分析

def binarize_gray(gray):
    """深色字浅色底 → 二值前景 255；返回 (bw, trimmed_gray, bbox)"""
    if gray.size == 0:
        return None, None, None
    mean = float(gray.mean())
    if mean < 110:
        gray = 255 - gray
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    try:
        _, bw = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    except Exception:
        _, bw = cv2.threshold(blur, 128, 255, cv2.THRESH_BINARY_INV)
    if bw.mean() > 180:
        bw = 255 - bw
    ys, xs = np.where(bw > 0)
    if len(xs) == 0:
        return None, None, None
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    if x1 - x0 < 3 or y1 - y0 < 3:
        return None, None, None
    return bw[y0:y1, x0:x1], gray[y0:y1, x0:x1], (x0, y0, x1, y1)


def analyze_style(crop_bgr):
    """粗略分析 OCR 文字行的笔形（给界面展示用）"""
    try:
        gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
        bw, _, _ = binarize_gray(gray)
        if bw is None:
            return None
        h, w = bw.shape[:2]
        fg = (bw > 127).astype(np.uint8)
        dt = cv2.distanceTransform(fg, cv2.DIST_L2, 5)
        vals = dt[fg > 0]
        stroke = float(vals.mean()) * 2.0 if vals.size else 0.0
        # 纯色块等退化输入下 distanceTransform 可能给出 inf/nan，保证返回的 JSON 始终可序列化
        if not math.isfinite(stroke):
            stroke = 0.0
        ratio = stroke / float(max(1, h))
        ink = float(fg.mean())
        bold = max(0.0, min(1.0, (ratio - 0.045) / 0.10))
        return {
            "stroke": round(stroke, 2),
            "height": int(h),
            "inkRatio": round(ink, 3),
            "bold": round(bold, 2),
            "aspect": round(float(w) / float(max(1, h)), 3),
        }
    except Exception:
        return None


# ---------------------------------------------------------------- 原稿样式（颜色 / 描边 / 斜体 / 旋转）

def _bg_color_bgr(crop_bgr):
    """文字行裁剪图四边像素的中位色当作背景色"""
    try:
        border = np.concatenate([crop_bgr[0, :, :], crop_bgr[-1, :, :], crop_bgr[:, 0, :], crop_bgr[:, -1, :]], axis=0)
        return np.median(border, axis=0).astype(np.float32)
    except Exception:
        return np.array([255.0, 255.0, 255.0], dtype=np.float32)


def _color_dist(a, b):
    d = np.asarray(a, dtype=np.float32) - np.asarray(b, dtype=np.float32)
    return float(np.sqrt(float((d * d).sum())))


def _poly_rotation_deg(poly, vertical=False):
    """由检测四边形估算整行旋转角（度，顺时针为正，归一到 -45..45）；失败返回 0"""
    try:
        pts = np.asarray(poly, dtype=np.float32).reshape(-1, 2)
        if pts.shape[0] < 3:
            return 0.0
        best_len, best_vec = -1.0, None
        n = pts.shape[0]
        for i in range(n):
            p1, p2 = pts[i], pts[(i + 1) % n]
            dx, dy = float(p2[0] - p1[0]), float(p2[1] - p1[1])
            L = dx * dx + dy * dy
            if L > best_len:
                best_len, best_vec = L, (dx, dy)
        if not best_vec:
            return 0.0
        ang = math.degrees(math.atan2(best_vec[1], best_vec[0]))
        if vertical:
            ang -= 90.0
        ang = ((ang + 45.0) % 90.0) - 45.0
        if abs(ang) < 1.0:
            ang = 0.0
        return round(ang, 1)
    except Exception:
        return 0.0


def analyze_ink_style(crop_bgr):
    """从文字行裁剪图统计原稿样式（供生成文字图层时还原）：
    - fill：前景墨色（离背景最远的前 35% 墨迹像素的中位色，RGB）；
    - stroke：字边向外逐圈看环带中位色，与背景/填充色都差异明显且覆盖率高 → 判定有外描边，并估宽度（px）；
    - italic / skew：shear 扫描，让竖直笔画列投影最“尖锐”的角度 ≥ 6° 判为斜体；
    - bold：沿用 analyze_style 的笔画粗细比例。
    任何一步失败都只影响对应字段，不影响 OCR 主流程。"""
    out = {"fill": None, "stroke": {"on": False, "color": None, "width": 0.0},
           "italic": False, "skew": 0.0, "bold": 0.0, "rotation": 0.0}
    try:
        if crop_bgr is None or getattr(crop_bgr, "size", 0) == 0:
            return out
        h, w = crop_bgr.shape[:2]
        if h < 6 or w < 6:
            return out
        bg = _bg_color_bgr(crop_bgr)
        diff = crop_bgr.astype(np.float32) - bg[None, None, :]
        dist = np.sqrt((diff * diff).sum(axis=2))
        dmax = float(dist.max()) if dist.size else 0.0
        if dmax < 24.0:
            return out
        dist_u8 = np.clip(dist / dmax * 255.0, 0, 255).astype(np.uint8)
        try:
            thr, _ = cv2.threshold(dist_u8, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        except Exception:
            thr = 128.0
        mask = (dist_u8 > max(40.0, thr)).astype(np.uint8)
        if int(mask.sum()) < 10:
            return out
        ys, xs = np.where(mask > 0)
        dvals = dist[ys, xs]
        cut = float(np.percentile(dvals, 65))
        sel = dvals >= cut
        if int(sel.sum()) >= 3:
            cols = crop_bgr[ys[sel], xs[sel]].astype(np.float32)
            med = np.median(cols, axis=0)
            out["fill"] = [int(round(float(cm))) for cm in med[::-1]]
        fill_bgr = np.array(out["fill"][::-1], dtype=np.float32) if out["fill"] else bg

        # ---- 外描边：外扩 2px 的环带中位色 → 与背景/填充色都差得开就是描边色 ----
        k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        d2 = cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
        ring = (d2 > 0) & (mask == 0)
        if int(ring.sum()) >= 10:
            ring_cols = crop_bgr[ring].astype(np.float32)
            stroke_bgr = np.median(ring_cols, axis=0)
            if _color_dist(stroke_bgr, bg) >= 55.0 and _color_dist(stroke_bgr, fill_bgr) >= 55.0:
                cd = np.sqrt(((ring_cols - stroke_bgr[None, :]) ** 2).sum(axis=1))
                if float((cd < 60.0).mean()) >= 0.5:
                    width = 2.0
                    cur = d2
                    for step in range(3, 13):
                        nxt = cv2.dilate(cur, k3)
                        ring_k = (nxt > 0) & (cur == 0)
                        if int(ring_k.sum()) < 8:
                            break
                        cols_k = crop_bgr[ring_k].astype(np.float32)
                        if _color_dist(np.median(cols_k, axis=0), stroke_bgr) > 60.0:
                            break
                        cd_k = np.sqrt(((cols_k - stroke_bgr[None, :]) ** 2).sum(axis=1))
                        if float((cd_k < 60.0).mean()) < 0.5:
                            break
                        width = float(step)
                        cur = nxt
                    out["stroke"] = {"on": True,
                                    "color": [int(round(float(c))) for c in stroke_bgr[::-1]],
                                    "width": round(width, 1)}

        # ---- 斜体：shear 扫描，看哪个角度让列投影最集中 ----
        try:
            m = (mask * 255).astype(np.uint8)
            hh, ww = m.shape[:2]
            cy = hh / 2.0
            best_a, best_s, s0 = 0.0, -1.0, -1.0
            for ang in range(-24, 25, 3):
                t = math.tan(math.radians(ang))
                M = np.float32([[1, t, -t * cy], [0, 1, 0]])
                warped = cv2.warpAffine(m, M, (ww, hh), flags=cv2.INTER_NEAREST, borderValue=0)
                prof = warped.sum(axis=0).astype(np.float32)
                sc = float((prof * prof).sum())
                if ang == 0:
                    s0 = sc
                if sc > best_s:
                    best_s, best_a = sc, float(ang)
            out["skew"] = round(best_a, 1)
            if abs(best_a) >= 6.0 and s0 > 0 and best_s > s0 * 1.06:
                out["italic"] = True
        except Exception:
            pass

        try:
            st = analyze_style(crop_bgr)
            if st:
                out["bold"] = float(st.get("bold") or 0.0)
        except Exception:
            pass
    except Exception:
        pass
    return out


# ---------------------------------------------------------------- 断句 / 合并
# 检测模型经常把同一句话拆成多个框（竖排多列、横排一行被切断、一句话换行），
# 这里按几何距离把它们重新拼成一句话：离得近的文字合并到同一个结果里，
# 同一行/同一列内部直接拼接，换行/换列之间保留换行符。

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
            "rotation": _poly_rotation_deg(p.get("poly"), bool(vertical)),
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
    try:
        rots = sorted(_poly_rotation_deg(p.get("poly"), bool(vertical)) for p in parts)
        rot_med = rots[len(rots) // 2] if rots else 0.0
    except Exception:
        rot_med = 0.0
    return {
        "text": text,
        "score": round(score_w / total_w, 4),
        "det": round(sum(dets) / len(dets), 4),
        "box": box,
        "poly": [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]],
        "vertical": bool(vertical),
        "fontPx": round(_median([_unit_size(p) for p in parts]), 2),
        "crop": parts[0]["crop"],
        "rotation": rot_med,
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
            if vgap <= max(ui, uj) * 1.5:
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


def merge_recognized_lines(items):
    if not items:
        return []
    vertical_items = [it for it in items if it.get("vertical")]
    horizontal_items = [it for it in items if not it.get("vertical")]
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
        return "".join(out)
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


def process_ocr(body):
    """执行一次 OCR 请求（同步、CPU 密集，由 /ocr 路由放到线程池里调用）。
    正常复用已加载模型；若模型因长时间空闲被释放，则在本次请求内按需重新加载。"""
    global OCR_ACTIVE, LAST_OCR_AT
    from fastapi.responses import JSONResponse
    if not isinstance(body, dict):
        return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
    with STATE_LOCK:
        OCR_ACTIVE += 1
        eng = ENGINE
    try:
        if eng is None:
            eng = _load_ocr_engine()
            if eng is None:
                return JSONResponse({"ok": False, "error": "OCR 模型加载失败：" + (ENGINE_ERROR or "未知错误")}, status_code=503)
        return _process_ocr_inner(body, eng)
    finally:
        with STATE_LOCK:
            OCR_ACTIVE -= 1
            LAST_OCR_AT = time.time()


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

    orig_h, orig_w = img.shape[:2]
    scale = 1.0
    work = img
    if max(orig_w, orig_h) > max_side:
        scale = float(max_side) / float(max(orig_w, orig_h))
        nw = max(16, int(round(orig_w * scale)))
        nh = max(16, int(round(orig_h * scale)))
        work = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA)

    with ENGINE_LOCK:
        try:
            polys, scores = eng.detect(cv2.cvtColor(work, cv2.COLOR_BGR2RGB))
        except Exception as e:
            traceback.print_exc()
            return JSONResponse({"ok": False, "error": "文字检测失败：" + str(e)}, status_code=500)

    # 裁切文字行（四周补少量背景，保住行首/行尾标点）
    items = []
    for poly, det_score in zip(polys, scores):
        poly = poly / scale if scale != 1.0 else poly
        crop, bbox = crop_poly(img, poly)
        if crop.size == 0:
            continue
        h, w = crop.shape[:2]
        if h < 4 or w < 4:
            continue
        crop = pad_ocr_rec_crop(img, crop, bbox)
        h, w = crop.shape[:2]
        if h < 4 or w < 4:
            continue
        items.append({"poly": poly.tolist(), "box": list(bbox), "crop": crop, "det": float(det_score), "w": w, "h": h})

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

    # 竖排识别（两段式）：实测中文漫画竖排文字框逆时针 90°（ccw）识别率最高（置信度 0.95~1.0），
    # 所以第一轮每个框只试一个最可能的朝向（普通框 none；高框 ccw）；置信度 >= 0.90 就直接采信，
    # 只有置信度不够的高框才在第二轮补试 none / cw。比原来「高框固定 3 个变体」省一大半 rec 调用。
    # 若 YuzuMarker 字体模型已经加载（用户用过「识别字体」），顺手用它的方向头（输出第 6151/6150 维）
    # 直接判横/竖排；没加载时不为了方向专门去加载它（单框前向 ~0.2s，比多跑两次 rec 还慢）。
    # 可用 FONTAGS_OCR_VERT_HINT=0 关闭方向头 / =1 强制使用（默认 auto：已加载才用）。
    tall_flags = []
    hints = [None] * len(items)   # True=竖排 / False=横排 / None=未知
    for idx, it in enumerate(items):
        c = it["crop"]
        tall_flags.append(c.shape[0] > c.shape[1] * 1.25)
    vert_hint_mode = str(os.environ.get("FONTAGS_OCR_VERT_HINT") or "auto").strip().lower()
    if any(tall_flags) and YUZU_ENGINE is not None and vert_hint_mode != "0":
        try:
            for idx, is_tall in enumerate(tall_flags):
                if not is_tall:
                    continue
                hints[idx] = YUZU_ENGINE.direction(items[idx]["crop"])
        except Exception:
            pass

    def _variants_for(idx, stage):
        crop = items[idx]["crop"]
        if not tall_flags[idx]:
            return [] if stage else [("none", crop)]
        hint = hints[idx]
        if stage == 0:
            if hint is False:
                return [("none", crop)]
            return [("ccw", cv2.rotate(crop, cv2.ROTATE_90_COUNTERCLOCKWISE))]
        # stage 1：第一轮置信度不够时的补试
        if hint is True:
            return [("cw", cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE))]
        if hint is False:
            return []
        return [("none", crop), ("cw", cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE))]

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
        # 原始方向略优先：置信度接近时优先非旋转结果
        adj = score - (0.0 if vname == "none" else 0.03)
        cur = best.get(idx)
        if cur is None or adj > cur["adj"]:
            best[idx] = {"adj": adj, "text": text, "score": score, "vname": vname, "crop": vcrop}

    try:
        for (idx, vname, vcrop), rec in _run_stage(0, list(range(len(items)))):
            _consider(idx, vname, vcrop, rec)
    except Exception as e:
        traceback.print_exc()
        return JSONResponse({"ok": False, "error": "文字识别失败：" + str(e)}, status_code=500)

    # 第二轮：高框第一轮置信度不足 0.90 的，补试其它旋转
    retry_idxs = []
    for idx in range(len(items)):
        if not tall_flags[idx]:
            continue
        hit = best.get(idx)
        if not hit or float(hit.get("score") or 0.0) < 0.90:
            retry_idxs.append(idx)
    if retry_idxs:
        try:
            for (idx, vname, vcrop), rec in _run_stage(1, retry_idxs):
                _consider(idx, vname, vcrop, rec)
        except Exception as e:
            traceback.print_exc()
            return JSONResponse({"ok": False, "error": "文字识别失败：" + str(e)}, status_code=500)

    lines = []
    recognized = []
    for idx, it in enumerate(items):
        hit = best.get(idx)
        if not hit or not hit["text"].strip():
            continue
        recognized.append({
            "text": hit["text"].strip(),
            "score": round(float(hit["score"]), 4),
            "det": round(float(it["det"]), 4),
            "box": [float(v) for v in it["box"]],
            "poly": it["poly"],
            "vertical": hit["vname"] != "none",
            "crop": hit["crop"],
        })

    # 把同一句话被检测框切开的碎片重新拼成完整句子
    merged = merge_recognized_lines(recognized)

    # 默认只做文字识别，不再自动识别字体；字体识别改为右键「识别字体」时调用 /font 按需完成。
    for mi, item in enumerate(merged):
        text = item["text"]
        crop_used = item["crop"]
        box = [int(round(v)) for v in item["box"]]
        ink = analyze_ink_style(crop_used)
        try:
            ink["rotation"] = float(item.get("rotation") or 0.0)
        except Exception:
            ink["rotation"] = 0.0
        line_obj = {
            "index": len(lines) + 1,
            "text": text,
            "score": round(float(item["score"]), 4),
            "det": round(float(item["det"]), 4),
            "box": box,
            "polygon": [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]],
            "vertical": bool(item["vertical"]),
            "fontPx": round(float(item.get("fontPx") or 0), 2),
            "style": ink,
            "fonts": [],
        }
        lines.append(line_obj)

    # 暂存原始选区图像，供右键「识别字体」按行框裁剪使用（不再改动 Photoshop 选区）
    image_id = ""
    try:
        image_id = store_ocr_image(img)
    except Exception:
        image_id = ""

    return {
        "ok": True,
        "width": int(orig_w),
        "height": int(orig_h),
        "ocrWidth": int(work.shape[1]),
        "ocrHeight": int(work.shape[0]),
        "imageId": image_id,
        "count": len(lines),
        "lines": lines,
        "fontReady": False,
        "fontError": "",
        "elapsedMs": int((time.time() - t0) * 1000),
    }


def process_font(body):
    """按需识别字体（POST /font）：只加载 YuzuMarker 字体模型，不跑 OCR 文字识别。
    使用 Photoshop 当前选区（或 image_path）读取图片，选区自动外扩后推理，返回 fontMatch 与报告 ID。"""
    global OCR_ACTIVE, LAST_OCR_AT
    from fastapi.responses import JSONResponse
    if not isinstance(body, dict):
        return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
    with STATE_LOCK:
        OCR_ACTIVE += 1
    try:
        return _process_font_inner(body)
    finally:
        with STATE_LOCK:
            OCR_ACTIVE -= 1
            LAST_OCR_AT = time.time()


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
            "elapsedMs": int((time.time() - t0) * 1000),
        }
    except Exception as e:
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
        return {
            "ok": True,
            "service": SERVICE_NAME,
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
        }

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
    global ENGINE, ENGINE_READY, SERVICE_TOKEN, SERVICE_PORT
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("FONTAGS_OCR_PORT") or os.environ.get("MANG_OCR_PORT") or 0))
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--token", default="")
    args = parser.parse_args()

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
