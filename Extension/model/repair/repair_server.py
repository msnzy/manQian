# -*- coding: utf-8 -*-
"""
漫嵌 LaMa 漫画修补本地服务（anime-manga-big-lama，CPU 推理）

- 仅监听 127.0.0.1，供 Photoshop CEP 面板里的 Node 调用；
- 模型：repair/lama-manga.safetensors（Big-LaMa FFCResNetGenerator，4 通道输入 RGB+mask）；
- POST /repair：
    * 接收 Photoshop 导出的无损 PNG：整幅原图 + 选区掩码（白=需要修补）；
    * 与 iopaint 用法一致：以选区为中心裁切大上下文窗口交给模型推理（保留必要的 image*(1-mask) 与 sigmoid，
      但去掉 LAB 亮度/颜色对齐、黑白漫锁黑白点等后处理，不改动选区明暗度/颜色），
      窗口带着周围条纹/明暗让模型参考整幅画面风格，同时避免整幅大图缩小抹掉选区高频细节；
    * 合成时仅把掩码区域写回模型输出，掩码外保持原图逐字节一致；
    * 输出 RGBA PNG：掩码区域不透明、其余透明（边缘 1~2px 羽化），贴回 PS 不需要图层蒙版。
- GET /health：返回模型加载状态与内存占用（含 service=manqian-repair）。
- 安全：所有请求需带 X-MF-Token（--token 传入）；image_path / mask_path 限制在数据目录或临时目录，
  output_path 限制在上述目录内且必须是 .png；端口由面板动态分配（--port 0 自动选空闲端口）。
- 运行： python repair_server.py [--port 0] [--token <token>]
"""
import os
import sys
import gc
import json
import time
import uuid
import threading
import traceback
import argparse

import numpy as np
import cv2
from PIL import Image

# ---------------------------------------------------------------- 配置
DEFAULT_PORT = 0  # 0 表示自动分配空闲端口（面板会传入 --port）
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
# 修补相关文件统一放在 repair 文件夹根下：模型权重 / config.json / README 与 repair_server.py 同级
DEFAULT_MODEL_DIR = BASE_DIR
MODEL_FILE_NAME = "lama-manga.safetensors"
PAD_MULTIPLE = 8
SERVICE_NAME = "manqian-repair"
SERVICE_TOKEN = ""
SERVICE_PORT = 0

# 复用 ocr 目录下的通用安全/路径工具（仅标准库）
_OCR_DIR = os.path.join(os.path.dirname(BASE_DIR), "ocr")
if _OCR_DIR not in sys.path and os.path.isdir(_OCR_DIR):
    sys.path.insert(0, _OCR_DIR)
from service_guard import add_auth_middleware, is_allowed_path, resolve_port, resolve_token  # noqa: E402

# 推理上下文窗口：以选区为中心外扩该像素数裁切，模型既能看到周围条纹/明暗（整幅画面风格），
# 又不会因整幅图缩放而丢失选区高频细节。窗口最长边超过 MAX_SIDE 时仍会缩放（CPU 速度兜底）。
# 可用环境变量 FONTAGS_REPAIR_CTX 调整（越大上下文越广但越慢，建议 320~640）。
DEFAULT_CTX = int(os.environ.get("FONTAGS_REPAIR_CTX") or 448)
# 推理窗口最长边上限（超过才缩放）；环境变量可调（越大越清晰但越慢）
DEFAULT_MAX_SIDE = int(os.environ.get("FONTAGS_REPAIR_MAX_SIDE") or 1536)
# 选区掩码膨胀像素（吃掉文字/黑条抗锯齿残影，默认 2px）
DEFAULT_DILATE_PX = int(os.environ.get("FONTAGS_REPAIR_DILATE") or 2)
# 结果边缘羽化像素（默认 1px，与原先 3x3 高斯一致；过大会让底层原字透出）
DEFAULT_FEATHER_PX = float(os.environ.get("FONTAGS_REPAIR_FEATHER") or 1)
# 模型空闲多久后释放内存（秒；0 表示不释放）
MODEL_IDLE_UNLOAD_SEC = float(os.environ.get("FONTAGS_REPAIR_IDLE_UNLOAD_SEC") or 600)

# ---------------------------------------------------------------- 状态
MODEL = None
MODEL_LOCK = threading.Lock()
STATE_LOCK = threading.Lock()
MODEL_READY = False
MODEL_LOADING = False
MODEL_ERROR = ""
MODEL_LOAD_SECONDS = 0.0
MODEL_PATH = ""
MODEL_THREADS = 0
# 推理设备："cpu" 或 "cuda"（由 torch.cuda.is_available() 决定）；DEVICE_PREF 是用户偏好 auto/cpu/gpu
MODEL_DEVICE = "cpu"
MODEL_DEVICE_NAME = ""
DEVICE_PREF = (os.environ.get("FONTAGS_REPAIR_DEVICE") or "auto").strip().lower()
if DEVICE_PREF not in ("auto", "cpu", "gpu"):
    DEVICE_PREF = "auto"
LAST_USED_AT = 0.0


# ---------------------------------------------------------------- 模型结构（LaMa FFCResNetGenerator）
def _build_model_classes():
    import torch
    import torch.nn as nn

    class FourierUnit(nn.Module):
        def __init__(self, in_channels, out_channels, groups=1):
            super(FourierUnit, self).__init__()
            self.groups = groups
            self.conv_layer = nn.Conv2d(in_channels * 2, out_channels * 2, kernel_size=1, stride=1,
                                        padding=0, groups=groups, bias=False)
            self.bn = nn.BatchNorm2d(out_channels * 2)
            self.relu = nn.ReLU(inplace=True)

        def forward(self, x):
            batch = x.shape[0]
            ffted = torch.fft.rfftn(x, dim=(-2, -1), norm="ortho")
            ffted = torch.stack((ffted.real, ffted.imag), dim=-1)
            ffted = ffted.permute(0, 1, 4, 2, 3).contiguous()
            ffted = ffted.view((batch, -1,) + ffted.size()[3:])
            ffted = self.conv_layer(ffted)
            ffted = self.relu(self.bn(ffted))
            ffted = ffted.view((batch, -1, 2,) + ffted.size()[2:]).permute(0, 1, 3, 4, 2).contiguous()
            ffted = torch.complex(ffted[..., 0], ffted[..., 1])
            return torch.fft.irfftn(ffted, s=x.shape[-2:], dim=(-2, -1), norm="ortho")

    class SpectralTransform(nn.Module):
        def __init__(self, in_channels, out_channels, stride=1, groups=1, enable_lfu=False):
            super(SpectralTransform, self).__init__()
            self.enable_lfu = enable_lfu
            if stride == 2:
                self.downsample = nn.AvgPool2d(kernel_size=(2, 2), stride=2)
            else:
                self.downsample = nn.Identity()
            self.stride = stride
            self.conv1 = nn.Sequential(
                nn.Conv2d(in_channels, out_channels // 2, kernel_size=1, groups=groups, bias=False),
                nn.BatchNorm2d(out_channels // 2),
                nn.ReLU(inplace=True),
            )
            self.fu = FourierUnit(out_channels // 2, out_channels // 2, groups)
            self.conv2 = nn.Conv2d(out_channels // 2, out_channels, kernel_size=1, groups=groups, bias=False)

        def forward(self, x):
            x = self.downsample(x)
            x = self.conv1(x)
            output = self.fu(x)
            return self.conv2(x + output)

    class FFC(nn.Module):
        def __init__(self, in_channels, out_channels, kernel_size, ratio_gin, ratio_gout, stride=1,
                     padding=0, dilation=1, groups=1, bias=False, enable_lfu=False,
                     padding_type="reflect"):
            super(FFC, self).__init__()
            self.stride = stride
            in_cg = int(in_channels * ratio_gin)
            in_cl = in_channels - in_cg
            out_cg = int(out_channels * ratio_gout)
            out_cl = out_channels - out_cg
            self.ratio_gin = ratio_gin
            self.ratio_gout = ratio_gout
            self.global_in_num = in_cg
            module = nn.Identity if in_cl == 0 or out_cl == 0 else nn.Conv2d
            self.convl2l = module(in_cl, out_cl, kernel_size, stride, padding, dilation, groups,
                                  bias, padding_mode=padding_type)
            module = nn.Identity if in_cl == 0 or out_cg == 0 else nn.Conv2d
            self.convl2g = module(in_cl, out_cg, kernel_size, stride, padding, dilation, groups,
                                  bias, padding_mode=padding_type)
            module = nn.Identity if in_cg == 0 or out_cl == 0 else nn.Conv2d
            self.convg2l = module(in_cg, out_cl, kernel_size, stride, padding, dilation, groups,
                                  bias, padding_mode=padding_type)
            module = nn.Identity if in_cg == 0 or out_cg == 0 else SpectralTransform
            self.convg2g = module(in_cg, out_cg, stride, 1 if groups == 1 else groups // 2, enable_lfu)

        def forward(self, x):
            x_l, x_g = x if type(x) is tuple else (x, 0)
            out_xl, out_xg = 0, 0
            if self.ratio_gout != 1:
                out_xl = self.convl2l(x_l) + self.convg2l(x_g)
            if self.ratio_gout != 0:
                out_xg = self.convl2g(x_l) + self.convg2g(x_g)
            return out_xl, out_xg

    class FFC_BN_ACT(nn.Module):
        def __init__(self, in_channels, out_channels, kernel_size, ratio_gin, ratio_gout, stride=1,
                     padding=0, dilation=1, groups=1, bias=False, norm_layer=nn.BatchNorm2d,
                     activation_layer=nn.ReLU, padding_type="reflect", enable_lfu=False):
            super(FFC_BN_ACT, self).__init__()
            self.ffc = FFC(in_channels, out_channels, kernel_size, ratio_gin, ratio_gout, stride,
                           padding, dilation, groups, bias, enable_lfu, padding_type=padding_type)
            lnorm = nn.Identity if ratio_gout == 1 else norm_layer
            gnorm = nn.Identity if ratio_gout == 0 else norm_layer
            global_channels = int(out_channels * ratio_gout)
            self.bn_l = lnorm(out_channels - global_channels)
            self.bn_g = gnorm(global_channels)
            lact = nn.Identity if ratio_gout == 1 else activation_layer
            gact = nn.Identity if ratio_gout == 0 else activation_layer
            self.act_l = lact(inplace=True)
            self.act_g = gact(inplace=True)

        def forward(self, x):
            x_l, x_g = self.ffc(x)
            x_l = self.act_l(self.bn_l(x_l))
            x_g = self.act_g(self.bn_g(x_g))
            return x_l, x_g

    class FFCResnetBlock(nn.Module):
        def __init__(self, dim, padding_type, norm_layer, activation_layer=nn.ReLU, dilation=1,
                     **conv_kwargs):
            super(FFCResnetBlock, self).__init__()
            self.conv1 = FFC_BN_ACT(dim, dim, kernel_size=3, padding=dilation, dilation=dilation,
                                    norm_layer=norm_layer, activation_layer=activation_layer,
                                    padding_type=padding_type, **conv_kwargs)
            self.conv2 = FFC_BN_ACT(dim, dim, kernel_size=3, padding=dilation, dilation=dilation,
                                    norm_layer=norm_layer, activation_layer=activation_layer,
                                    padding_type=padding_type, **conv_kwargs)

        def forward(self, x):
            x_l, x_g = x if type(x) is tuple else (x, 0)
            id_l, id_g = x_l, x_g
            x_l, x_g = self.conv1((x_l, x_g))
            x_l, x_g = self.conv2((x_l, x_g))
            return id_l + x_l, id_g + x_g

    class ConcatTupleLayer(nn.Module):
        def forward(self, x):
            x_l, x_g = x
            if not torch.is_tensor(x_g):
                return x_l
            return torch.cat(x, dim=1)

    class FFCResNetGenerator(nn.Module):
        def __init__(self, input_nc=4, output_nc=3, ngf=64, n_downsampling=3, n_blocks=18,
                     norm_layer=nn.BatchNorm2d, padding_type="reflect", activation_layer=nn.ReLU,
                     up_norm_layer=nn.BatchNorm2d, max_features=1024):
            super(FFCResNetGenerator, self).__init__()
            init_conv_kwargs = dict(ratio_gin=0.0, ratio_gout=0.0)
            downsample_conv_kwargs = dict(ratio_gin=0.0, ratio_gout=0.0)
            resnet_conv_kwargs = dict(ratio_gin=0.75, ratio_gout=0.75, enable_lfu=False)
            up_activation = nn.ReLU(inplace=True)
            model = [nn.ReflectionPad2d(3),
                     FFC_BN_ACT(input_nc, ngf, kernel_size=7, padding=0, norm_layer=norm_layer,
                                activation_layer=activation_layer, **init_conv_kwargs)]
            for i in range(n_downsampling):
                mult = 2 ** i
                if i == n_downsampling - 1:
                    cur_conv_kwargs = dict(downsample_conv_kwargs)
                    cur_conv_kwargs["ratio_gout"] = resnet_conv_kwargs.get("ratio_gin", 0)
                else:
                    cur_conv_kwargs = downsample_conv_kwargs
                model += [FFC_BN_ACT(min(max_features, ngf * mult), min(max_features, ngf * mult * 2),
                                     kernel_size=3, stride=2, padding=1, norm_layer=norm_layer,
                                     activation_layer=activation_layer, **cur_conv_kwargs)]
            mult = 2 ** n_downsampling
            feats = min(max_features, ngf * mult)
            for _ in range(n_blocks):
                model += [FFCResnetBlock(feats, padding_type=padding_type,
                                         activation_layer=activation_layer, norm_layer=norm_layer,
                                         **resnet_conv_kwargs)]
            model += [ConcatTupleLayer()]
            for i in range(n_downsampling):
                mult = 2 ** (n_downsampling - i)
                model += [nn.ConvTranspose2d(min(max_features, ngf * mult),
                                             min(max_features, int(ngf * mult / 2)),
                                             kernel_size=3, stride=2, padding=1, output_padding=1),
                          up_norm_layer(min(max_features, int(ngf * mult / 2))),
                          up_activation]
            model += [nn.ReflectionPad2d(3), nn.Conv2d(ngf, output_nc, kernel_size=7, padding=0)]
            self.model = nn.Sequential(*model)

        def forward(self, x):
            return self.model(x)

    return FFCResNetGenerator


def model_dir():
    env = os.environ.get("FONTAGS_REPAIR_MODEL_DIR")
    return env if env else DEFAULT_MODEL_DIR


def model_path():
    return os.path.join(model_dir(), MODEL_FILE_NAME)


def _read_model_config():
    cfg = {}
    try:
        p = os.path.join(model_dir(), "config.json")
        if os.path.exists(p):
            with open(p, "r", encoding="utf-8") as f:
                cfg = json.load(f)
    except Exception:
        cfg = {}
    return cfg


def _pick_thread_count():
    cpu = os.cpu_count() or 4
    if cpu >= 4:
        n = int(round(cpu * 0.875))
        n = max(4, min(14, n))
    else:
        n = max(1, cpu)
    return min(cpu, n)


def _device_info(pref=None):
    """根据用户偏好选推理设备，返回 (torch设备串, 设备名, 是否 CUDA)。
    pref: auto / cpu / gpu；GPU 不可用（当前 torch 为 CPU 版或没显卡）时自动回退 CPU。"""
    pref = str(pref if pref is not None else DEVICE_PREF or "auto").strip().lower()
    if pref == "cpu":
        return "cpu", "", False
    try:
        import torch
        if torch.cuda.is_available():
            try:
                name = str(torch.cuda.get_device_name(0) or "CUDA")
            except Exception:
                name = "CUDA"
            return "cuda", name, True
    except Exception:
        pass
    return "cpu", "", False


def _cuda_available():
    try:
        import torch
        return bool(torch.cuda.is_available())
    except Exception:
        return False


def load_model(pref=None):
    """加载 LaMa safetensors 权重并返回 eval 模型（同时设置线程数与推理设备）。"""
    global MODEL, MODEL_READY, MODEL_LOADING, MODEL_ERROR, MODEL_LOAD_SECONDS, MODEL_PATH, MODEL_THREADS
    global MODEL_DEVICE, MODEL_DEVICE_NAME
    with STATE_LOCK:
        if MODEL_READY and MODEL is not None:
            return MODEL
        if MODEL_LOADING:
            return None
        MODEL_LOADING = True
        MODEL_ERROR = ""
    t0 = time.time()
    try:
        import torch
        from safetensors.torch import load_file
        threads = _pick_thread_count()
        try:
            torch.set_num_threads(threads)
        except Exception:
            pass
        try:
            torch.set_num_interop_threads(1)
        except Exception:
            pass
        path = model_path()
        if not os.path.exists(path):
            raise RuntimeError("未找到 LaMa 模型文件：" + path)
        cfg = _read_model_config()
        gen_cls = _build_model_classes()
        model = gen_cls(
            input_nc=int(cfg.get("input_channels") or 4),
            output_nc=int(cfg.get("output_channels") or 3),
            ngf=int(cfg.get("base_features") or 64),
            n_downsampling=int(cfg.get("downsampling_stages") or 3),
            n_blocks=int(cfg.get("residual_blocks") or 18),
            max_features=int(cfg.get("max_features") or 1024),
        )
        state = load_file(path)
        model.load_state_dict(state, strict=True)
        del state
        gc.collect()
        model.eval()
        # 设备：有可用 CUDA 且偏好不是 cpu 时把模型放到 GPU；失败就留在 CPU
        dev, dev_name, _is_cuda = _device_info(pref)
        if _is_cuda:
            try:
                model = model.to(dev)
            except Exception as eDev:
                print("[漫嵌 Repair] 模型移到 CUDA 失败，回退 CPU：" + str(eDev), flush=True)
                dev, dev_name = "cpu", ""
            else:
                # 预热：CUDA 首次前向要编译 kernel / 选算法（实测首次 ~9s，之后 ~1s），这里先跑一次小图
                try:
                    import torch as _torch
                    with _torch.inference_mode():
                        _ = model(_torch.zeros(1, 4, 64, 64, device=dev))
                    try:
                        _torch.cuda.synchronize()
                    except Exception:
                        pass
                    print("[漫嵌 Repair] CUDA 预热完成（%.2fs）" % (time.time() - t0), flush=True)
                except Exception as eWarm:
                    print("[漫嵌 Repair] CUDA 预热失败（不影响使用）：" + str(eWarm), flush=True)
        with STATE_LOCK:
            MODEL = model
            MODEL_READY = True
            MODEL_LOADING = False
            MODEL_PATH = path
            MODEL_THREADS = threads
            MODEL_DEVICE = dev
            MODEL_DEVICE_NAME = dev_name
            MODEL_LOAD_SECONDS = round(time.time() - t0, 2)
        print("[漫嵌 Repair] LaMa 模型已加载：%s（%.2fs，%d 线程，%s）" %
              (path, time.time() - t0, threads, ("GPU: " + dev_name) if dev == "cuda" else "CPU"), flush=True)
        return model
    except Exception as e:
        traceback.print_exc()
        with STATE_LOCK:
            MODEL = None
            MODEL_READY = False
            MODEL_LOADING = False
            MODEL_ERROR = str(e)
        print("[漫嵌 Repair] LaMa 模型加载失败：" + str(e), flush=True)
        return None


def _init_model_thread():
    load_model()


def _model_watchdog():
    global MODEL, MODEL_READY, LAST_USED_AT
    while True:
        time.sleep(20)
        if not MODEL_IDLE_UNLOAD_SEC or MODEL_IDLE_UNLOAD_SEC <= 0:
            continue
        with STATE_LOCK:
            if MODEL is None or not MODEL_READY:
                continue
            idle = time.time() - LAST_USED_AT
            if not (LAST_USED_AT > 0 and idle > MODEL_IDLE_UNLOAD_SEC):
                continue
        # 卸载前必须拿到推理锁：等待在途推理完成，避免把正在使用的模型引用清掉
        with MODEL_LOCK:
            with STATE_LOCK:
                if MODEL is None or not MODEL_READY:
                    continue
                idle = time.time() - LAST_USED_AT
                if not (LAST_USED_AT > 0 and idle > MODEL_IDLE_UNLOAD_SEC):
                    continue
                MODEL = None
                MODEL_READY = False
            gc.collect()
            print("[漫嵌 Repair] LaMa 模型空闲 %.0fs，已释放内存" % idle, flush=True)


def _model_footprint_mb():
    try:
        import ctypes
        from ctypes import wintypes

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(pmc)
        h = ctypes.windll.kernel32.GetCurrentProcess()
        if ctypes.windll.psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
            ws = round(pmc.WorkingSetSize / (1024.0 * 1024.0), 1)
            priv = round(pmc.PagefileUsage / (1024.0 * 1024.0), 1)
            return ws, priv
    except Exception:
        pass
    return 0.0, 0.0


# ---------------------------------------------------------------- 工具函数
def _to_int(v, default):
    try:
        x = int(round(float(v)))
        if np.isfinite(x):
            return x
    except Exception:
        pass
    return default


def _clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


def load_rgb_u8(path):
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"), dtype=np.uint8).copy()


def load_mask_u8(path):
    with Image.open(path) as im:
        if im.mode in ("RGBA", "LA"):
            arr = np.asarray(im.convert("RGBA"), dtype=np.uint8)
            rgb = arr[:, :, :3]
            alpha = arr[:, :, 3]
            if int(rgb.max()) == 0 and int(alpha.max()) > 0:
                gray = alpha
            else:
                gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        else:
            gray = np.asarray(im.convert("L"), dtype=np.uint8)
    return gray


def dilate_mask(mask_bool, expand_px):
    if expand_px <= 0:
        return mask_bool.copy()
    k = int(expand_px) * 2 + 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    src = (mask_bool.astype(np.uint8)) * 255
    dst = cv2.dilate(src, kernel, iterations=1)
    return dst > 127


# ---------------------------------------------------------------- 推理
def run_lama_on_window(img_u8, mask_bool, max_side):
    """
    对整幅图 + 二值 mask 推理，返回 RGB uint8 预测（与输入等大）。
    输入按 0~1 + mask 1=hole，RGB*(1-mask) 后与 mask 拼接 4 通道；输出经 sigmoid 到 0~1 RGB。
    内部把尺寸补齐到 8 的倍数，推理后裁回原尺寸（8 倍数对齐与还原）。
    """
    import torch
    global LAST_USED_AT
    h, w = img_u8.shape[:2]
    work_img = img_u8
    work_mask = mask_bool.astype(np.uint8)
    resized = False
    if max_side and max(h, w) > max_side:
        f = float(max_side) / float(max(h, w))
        nw = max(8, int(round(w * f)))
        nh = max(8, int(round(h * f)))
        work_img = cv2.resize(img_u8, (nw, nh), interpolation=cv2.INTER_AREA)
        work_mask = cv2.resize(work_mask * 255, (nw, nh), interpolation=cv2.INTER_NEAREST)
        work_mask = (work_mask > 127).astype(np.uint8)
        resized = True
    wh, ww = work_img.shape[:2]
    pad_h = (-wh) % PAD_MULTIPLE
    pad_w = (-ww) % PAD_MULTIPLE
    img_f = work_img.astype(np.float32) / 255.0
    mask_f = work_mask.astype(np.float32)
    if pad_h or pad_w:
        img_f = np.pad(img_f, ((0, pad_h), (0, pad_w), (0, 0)), mode="edge")
        mask_f = np.pad(mask_f, ((0, pad_h), (0, pad_w)), mode="constant", constant_values=0.0)
    img_t = torch.from_numpy(np.ascontiguousarray(img_f.transpose(2, 0, 1))).unsqueeze(0).float()
    mask_t = torch.from_numpy(np.ascontiguousarray(mask_f)).unsqueeze(0).unsqueeze(0).float()
    inp = torch.cat([img_t * (1.0 - mask_t), mask_t], dim=1)
    t0 = time.time()
    with MODEL_LOCK:
        if MODEL is None:
            raise RuntimeError("LaMa 模型尚未加载完成")
        dev = MODEL_DEVICE if MODEL_DEVICE in ("cuda", "cpu") else "cpu"
        if dev == "cuda":
            try:
                inp = inp.to("cuda", non_blocking=True)
            except Exception:
                pass
        try:
            with torch.inference_mode():
                out = MODEL(inp)
                out = torch.sigmoid(out)
        except RuntimeError as eRun:
            # GPU 显存不够（窗口过大 / 显存被占）：清缓存后把错误信息说清楚，由面板提示改小「最大边」或改 CPU
            if "out of memory" in str(eRun).lower():
                try:
                    torch.cuda.empty_cache()
                except Exception:
                    pass
                raise RuntimeError("GPU 显存不足：请把「最大边」调小（如 1024）或把推理设备改回 CPU") from eRun
            raise
        result = out[0].permute(1, 2, 0).detach().cpu().numpy().astype(np.float32)
        LAST_USED_AT = time.time()
    result = result[:wh, :ww, :]
    result = np.clip(result, 0.0, 1.0)
    if resized:
        result = cv2.resize(result, (w, h), interpolation=cv2.INTER_LINEAR)
        result = np.clip(result, 0.0, 1.0)
    out_u8 = np.clip(np.round(result * 255.0), 0, 255).astype(np.uint8)
    return out_u8, round(time.time() - t0, 3)


# ---------------------------------------------------------------- 主流程
def process_repair(body):
    """同步处理一次修补请求（由 /repair 放到线程池执行）。"""
    global MODEL, MODEL_READY, MODEL_LOADING, MODEL_ERROR, DEVICE_PREF
    from fastapi.responses import JSONResponse
    t_all = time.time()
    if not isinstance(body, dict):
        return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
    image_path = str(body.get("image_path") or "").strip()
    mask_path = str(body.get("mask_path") or "").strip()
    output_path = str(body.get("output_path") or "").strip()
    if not image_path or not mask_path:
        return JSONResponse({"ok": False, "error": "缺少 image_path 或 mask_path"}, status_code=400)
    if not is_allowed_path(image_path):
        return JSONResponse({"ok": False, "error": "image_path 不在允许的目录内"}, status_code=400)
    if not is_allowed_path(mask_path):
        return JSONResponse({"ok": False, "error": "mask_path 不在允许的目录内"}, status_code=400)
    if output_path:
        if not is_allowed_path(output_path):
            return JSONResponse({"ok": False, "error": "output_path 不在允许的目录内"}, status_code=400)
        if not output_path.lower().endswith(".png"):
            return JSONResponse({"ok": False, "error": "output_path 只允许 .png 文件"}, status_code=400)
    if not os.path.exists(image_path):
        return JSONResponse({"ok": False, "error": "找不到原图：" + image_path}, status_code=400)
    if not os.path.exists(mask_path):
        return JSONResponse({"ok": False, "error": "找不到选区掩码：" + mask_path}, status_code=400)
    # 推理设备偏好：auto / cpu / gpu（先解析，首次加载模型也要按它来）
    dev_pref = str((body or {}).get("device") or "auto").strip().lower()
    if dev_pref not in ("auto", "cpu", "gpu"):
        dev_pref = "auto"
    DEVICE_PREF = dev_pref
    if not MODEL_READY or MODEL is None:
        if not MODEL_LOADING:
            threading.Thread(target=load_model, args=(dev_pref,), daemon=True).start()
        return JSONResponse({"ok": False, "error": "LaMa 模型正在加载，请稍后重试", "loading": True}, status_code=503)

    # 与当前已加载模型的设备不一致时，本次请求内重载模型（只发生一次）
    want_dev, _want_name, _want_cuda = _device_info(dev_pref)
    if MODEL is not None and MODEL_DEVICE != want_dev:
        # 等待在途推理释放模型锁后再卸载，避免清掉正在使用的模型
        with MODEL_LOCK:
            with STATE_LOCK:
                MODEL = None
                MODEL_READY = False
                MODEL_LOADING = False
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass
        gc.collect()
        load_model(dev_pref)
        if not MODEL_READY or MODEL is None:
            return JSONResponse({"ok": False, "error": "切换推理设备后模型重载失败：" + (MODEL_ERROR or "未知错误")}, status_code=503)

    max_side = int(_clamp(_to_int((body or {}).get("max_side", DEFAULT_MAX_SIDE), DEFAULT_MAX_SIDE), 128, 4096))
    ctx = int(_clamp(_to_int((body or {}).get("ctx", DEFAULT_CTX), DEFAULT_CTX), 0, 1024))
    dilate_px = int(_clamp(_to_int((body or {}).get("dilate_px", DEFAULT_DILATE_PX), DEFAULT_DILATE_PX), 0, 8))
    # 导出窗口左上角在文档中的坐标：JSX 现在只导出「选区 + 四周余量」的小窗口（不再导出整幅大图），
    # paste_rect / window 要换算回文档坐标；旧调用不传 origin 时按整幅图（0,0）处理。
    origin = (body or {}).get("origin")
    ox, oy = 0, 0
    if isinstance(origin, (list, tuple)) and len(origin) >= 2:
        ox = max(0, _to_int(origin[0], 0))
        oy = max(0, _to_int(origin[1], 0))
    try:
        feather_px = float((body or {}).get("feather_px", DEFAULT_FEATHER_PX))
        if not np.isfinite(feather_px):
            feather_px = DEFAULT_FEATHER_PX
    except Exception:
        feather_px = DEFAULT_FEATHER_PX
    feather_px = float(_clamp(feather_px, 0.0, 4.0))
    try:
        orig = load_rgb_u8(image_path)
        mask_gray = load_mask_u8(mask_path)
        h, w = orig.shape[:2]
        if mask_gray.shape[:2] != (h, w):
            mask_gray = cv2.resize(mask_gray, (w, h), interpolation=cv2.INTER_NEAREST)
        mask = mask_gray > 127
        if not mask.any():
            return JSONResponse({"ok": False, "error": "选区掩码为空（没有需要修补的像素）"}, status_code=400)

        # 膨胀 mask，覆盖选区边缘抗锯齿像素；不改动选区明暗度/颜色（默认 2px 与原先一致）
        mask_expanded = dilate_mask(mask, dilate_px)
        if not mask_expanded.any():
            return JSONResponse({"ok": False, "error": "选区掩码膨胀后为空"}, status_code=400)

        # 以选区为中心裁切上下文窗口：既带着周围条纹/明暗让模型参考整幅画面效果，
        # 又避免把整幅大图缩小导致选区高频细节（网点/速度线）被抹平。
        ys, xs = np.where(mask_expanded)
        sx1, sx2 = int(xs.min()), int(xs.max()) + 1
        sy1, sy2 = int(ys.min()), int(ys.max()) + 1
        wx1 = max(0, sx1 - ctx)
        wy1 = max(0, sy1 - ctx)
        wx2 = min(w, sx2 + ctx)
        wy2 = min(h, sy2 + ctx)
        win_img = orig[wy1:wy2, wx1:wx2]
        win_mask = mask_expanded[wy1:wy2, wx1:wx2]
        pred_win, model_ms = run_lama_on_window(win_img, win_mask, max_side)

        # 合成：只导出修补选区 bbox 的小图（PS placeEvent 会自动裁掉透明边并按 paste_rect 对齐），
        # 避免为整幅大文档分配 RGBA 与编码整幅 PNG。mask 外保持原图逐字节不变。
        cw, ch = sx2 - sx1, sy2 - sy1
        win_x0, win_y0 = sx1 - wx1, sy1 - wy1
        crop_mask = mask_expanded[sy1:sy2, sx1:sx2]
        rgb_out = orig[sy1:sy2, sx1:sx2].copy()
        pred_crop = pred_win[win_y0:win_y0 + ch, win_x0:win_x0 + cw]
        rgb_out[crop_mask] = pred_crop[crop_mask]
        alpha = (mask_expanded.astype(np.uint8)) * 255
        if feather_px > 0.01:
            ksize = int(round(feather_px)) * 2 + 1
            if ksize < 3:
                ksize = 3
            alpha = cv2.GaussianBlur(alpha, (ksize, ksize), 0)
        alpha[~mask_expanded] = 0
        alpha_crop = alpha[sy1:sy2, sx1:sx2]
        rgba = np.dstack([rgb_out, alpha_crop])

        if not output_path:
            out_dir = os.path.join(os.environ.get("TEMP") or os.environ.get("TMP") or BASE_DIR, "fontags-repair")
            os.makedirs(out_dir, exist_ok=True)
            output_path = os.path.join(out_dir, "lama_repair_%s.png" % uuid.uuid4().hex[:8])
        else:
            out_dir = os.path.dirname(os.path.abspath(output_path))
            if out_dir:
                os.makedirs(out_dir, exist_ok=True)
        Image.fromarray(rgba, "RGBA").save(output_path, format="PNG")

        # paste_rect = 非透明内容（膨胀后选区）在文档坐标的 bbox（窗口坐标 + 窗口原点）。
        # PS 的 placeEvent 会裁掉全透明边缘、只留下内容区并居中放置，JSX 据此把图层平移回选区原位。
        cys, cxs = np.where(mask_expanded)
        patch_rect = [ox + int(cxs.min()), oy + int(cys.min()), ox + int(cxs.max()) + 1, oy + int(cys.max()) + 1]
        res = {
            "ok": True,
            "output_path": output_path.replace("\\", "/"),
            "paste_rect": patch_rect,
            "origin": [ox, oy],
            "width": w,
            "height": h,
            "mask_pixels": int(mask_expanded.sum()),
            "ctx": ctx,
            "dilate_px": dilate_px,
            "feather_px": feather_px,
            "window": [ox + int(wx1), oy + int(wy1), ox + int(wx2), oy + int(wy2)],
            "device": MODEL_DEVICE,
            "device_name": MODEL_DEVICE_NAME,
            "model_ms": model_ms,
            "elapsed_ms": int((time.time() - t_all) * 1000),
        }
        return res
    except Exception as e:
        traceback.print_exc()
        return JSONResponse({"ok": False, "error": "修补失败：" + str(e)}, status_code=500)


# ---------------------------------------------------------------- HTTP 服务
def create_app():
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse

    app = FastAPI(title=SERVICE_NAME)
    add_auth_middleware(app, lambda: SERVICE_TOKEN, lambda: SERVICE_PORT)

    @app.get("/health")
    def health():
        global LAST_USED_AT
        with STATE_LOCK:
            ready = bool(MODEL_READY and MODEL is not None)
            loading = bool(MODEL_LOADING)
            err = MODEL_ERROR
            loading_sec = MODEL_LOAD_SECONDS
            dev = MODEL_DEVICE
            dev_name = MODEL_DEVICE_NAME
        if not ready and not loading and not err:
            threading.Thread(target=load_model, daemon=True).start()
            loading = True
        ws, priv = _model_footprint_mb()
        cuda_ok = _cuda_available()
        torch_ver = ""
        torch_cuda = ""
        try:
            import torch
            torch_ver = str(torch.__version__)
            torch_cuda = str(torch.version.cuda or "")
        except Exception:
            pass
        info = {
            "ok": True,
            "service": SERVICE_NAME,
            "ready": ready,
            "loading": loading,
            "error": err,
            "model_path": MODEL_PATH or model_path(),
            "model_file": os.path.basename(MODEL_PATH or model_path()),
            "threads": MODEL_THREADS,
            "load_seconds": loading_sec,
            "idle_unload_sec": MODEL_IDLE_UNLOAD_SEC,
            "device": dev,
            "device_name": dev_name,
            "device_pref": DEVICE_PREF,
            "cuda_available": cuda_ok,
            "torch_version": torch_ver,
            "torch_cuda": torch_cuda,
            "memory": {"working_mb": ws, "private_mb": priv},
        }
        if ready and LAST_USED_AT == 0.0:
            LAST_USED_AT = time.time()
        return info

    @app.post("/repair")
    async def repair_api(request: Request):
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"ok": False, "error": "请求格式不正确"}, status_code=400)
        from starlette.concurrency import run_in_threadpool
        return await run_in_threadpool(process_repair, body)

    return app


def main():
    global SERVICE_TOKEN, SERVICE_PORT
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("FONTAGS_REPAIR_PORT") or 0))
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--token", default="")
    parser.add_argument("--device", default="", help="推理设备偏好：auto / cpu / gpu（默认取 FONTAGS_REPAIR_DEVICE 或 auto）")
    args = parser.parse_args()

    global DEVICE_PREF
    if args.device and str(args.device).strip().lower() in ("auto", "cpu", "gpu"):
        DEVICE_PREF = str(args.device).strip().lower()

    explicit_token = bool((args.token or os.environ.get("FONTAGS_SERVICE_TOKEN") or "").strip())
    SERVICE_TOKEN = resolve_token(args.token)
    SERVICE_PORT = resolve_port(args.port)
    if not explicit_token:
        print("[漫嵌 Repair] 未提供 --token，已生成本次访问令牌：" + SERVICE_TOKEN, flush=True)

    print("[漫嵌 Repair] 正在启动 LaMa 漫画修补服务… 模型目录：" + model_dir(), flush=True)
    threading.Thread(target=_init_model_thread, daemon=True).start()
    threading.Thread(target=_model_watchdog, daemon=True).start()

    import uvicorn
    app = create_app()
    print("[漫嵌 Repair] 服务已监听 http://%s:%d（模型加载完成后 /health 的 ready 变为 true）" % (args.host, SERVICE_PORT), flush=True)
    uvicorn.run(app, host=args.host, port=SERVICE_PORT, log_level="warning", access_log=False)


if __name__ == "__main__":
    main()
