# -*- coding: utf-8 -*-
"""漫嵌：PyTorch 构建切换工具（CUDA 版 / CPU 版）

插件运行时同时保留两套 PyTorch：
  runtime/torch-cuda/   CUDA 版（默认启用，可跑 GPU 也可跑 CPU）
  runtime/torch-cpu/    CPU 版（无 NVIDIA 显卡 / CUDA 不可用 / 想省显存时切回）
当前启用的那一份在 runtime/python/Lib/site-packages 里（torch、torchvision 及 dist-info）。

用法（用插件自带运行时或系统 Python 均可，只依赖标准库）：
  python tools/switch_torch.py --status     查看当前启用的是哪一套
  python tools/switch_torch.py --to cpu     切换到 CPU 版
  python tools/switch_torch.py --to cuda    切换到 CUDA 版

切换只是在同一磁盘内重命名目录，瞬间完成；切换后重启 Photoshop 面板即可生效。
"""
import argparse
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
EXT_ROOT = os.path.dirname(HERE)                       # Extension/
RUNTIME = os.path.join(EXT_ROOT, "runtime")
SITE = os.path.join(RUNTIME, "python", "Lib", "site-packages")
STASH = {
    "cpu": os.path.join(RUNTIME, "torch-cpu"),
    "cuda": os.path.join(RUNTIME, "torch-cuda"),
}
PKG_NAMES = ("torch", "torchvision")


def _dist_info_kind(name):
    """torch-2.14.1+cu130.dist-info -> cuda；torch-2.15.0+cpu.dist-info -> cpu；其它 -> ''"""
    low = name.lower()
    if not low.startswith(("torch-", "torchvision-")):
        return ""
    if "+cu" in low:
        return "cuda"
    if "+cpu" in low:
        return "cpu"
    return ""


def _items_in(folder):
    out = []
    if not os.path.isdir(folder):
        return out
    for name in os.listdir(folder):
        if name in PKG_NAMES:
            out.append(name)
        elif _dist_info_kind(name):
            out.append(name)
    return out


def _kind_of(folder):
    """判断某个目录里装的是哪一套构建"""
    for name in os.listdir(folder) if os.path.isdir(folder) else []:
        k = _dist_info_kind(name)
        if k and name.startswith("torch-"):
            return k
    return ""


def status():
    cur = _kind_of(SITE)
    print("当前启用：%s" % (cur or "未知（site-packages 里没有 torch）"))
    for k, d in STASH.items():
        have = bool(_items_in(d))
        ver = ""
        if have:
            for n in os.listdir(d):
                if n.startswith("torch-") and n.endswith(".dist-info"):
                    ver = n[len("torch-"):-len(".dist-info")]
        print("  %-4s 备份 %s -> %s%s" % (k, "有" if have else "无", d, ("（" + ver + "）") if ver else ""))
    return cur


def switch(target):
    target = target.lower()
    if target not in STASH:
        print("未知目标：%s（只支持 cpu / cuda）" % target)
        return 1
    cur = _kind_of(SITE)
    if cur == target:
        print("已经是 %s，无需切换" % target)
        return 0
    if not _items_in(STASH[target]):
        print("找不到 %s 备份目录内容：%s" % (target, STASH[target]))
        return 1

    # 1) 把当前启用的搬到它自己的备份目录（先清空旧备份）
    cur_stash = STASH.get(cur) if cur else None
    if cur_stash:
        for name in _items_in(SITE):
            dst = os.path.join(cur_stash, name)
            if os.path.exists(dst):
                shutil.rmtree(dst, ignore_errors=True)
            os.makedirs(cur_stash, exist_ok=True)
            shutil.move(os.path.join(SITE, name), dst)
    else:
        # 认不出当前构建：直接删除 site-packages 里的 torch 相关目录
        for name in _items_in(SITE):
            p = os.path.join(SITE, name)
            shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else os.remove(p)

    # 2) 把目标构建搬进 site-packages
    for name in _items_in(STASH[target]):
        shutil.move(os.path.join(STASH[target], name), os.path.join(SITE, name))

    print("已切换到 %s 版 PyTorch；重启 Photoshop 面板后生效" % target)
    return 0


def main():
    ap = argparse.ArgumentParser(description="漫嵌 PyTorch 构建切换（CUDA / CPU）")
    ap.add_argument("--status", action="store_true", help="查看当前启用与备份情况")
    ap.add_argument("--to", default="", help="切换到：cpu / cuda")
    args = ap.parse_args()
    if args.status or not args.to:
        status()
        return 0
    return switch(args.to)


if __name__ == "__main__":
    sys.exit(main())
