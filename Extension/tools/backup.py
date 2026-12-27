# -*- coding: utf-8 -*-
"""漫嵌 全量备份 / 恢复工具（只依赖标准库 zipfile）

用法：
  python tools/backup.py --export <zip> --config <configDir> --fonts <fontsDir> --history <historyDir>
  python tools/backup.py --import <zip> --config <configDir> --fonts <fontsDir> --history <historyDir>

备份内容（zip 内路径）：
  manifest.json    备份元信息（时间 / 数量）
  settings.json    设置（主题 / 语言 / 标签 / OCR 生成图层字体 / 修补参数 / 面板尺寸…）
  fontages.json    旧版字体列表缓存（存在则带）
  Fonts/...        Fonts 字体库（字体文件 + Fonts.json / 组名.json；跳过 .removed 回收站）
  History/...      OCR 识别历史（*.json）

结果以 JSON 打印到 stdout：{"ok": true, ...} / {"ok": false, "error": "..."}
"""
import argparse
import json
import os
import sys
import time
import zipfile


def _walk(base, skip_dirs=()):
    out = []
    if not base or not os.path.isdir(base):
        return out
    for root, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, base).replace("\\", "/")
            out.append((full, rel))
    return out


def do_export(zip_path, config_dir, fonts_dir, history_dir):
    if not zip_path:
        return {"ok": False, "error": "缺少导出路径"}
    out_dir = os.path.dirname(os.path.abspath(zip_path))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    fonts = _walk(fonts_dir, skip_dirs=(".removed", "__pycache__"))
    hist = [(p, r) for (p, r) in _walk(history_dir, skip_dirs=("__pycache__",)) if r.lower().endswith(".json")]
    tmp = zip_path + ".tmp"
    has_settings = False
    try:
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
            manifest = {
                "app": "manqian",
                "kind": "backup",
                "version": 1,
                "exportedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
                "fonts": len(fonts),
                "history": len(hist),
            }
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            for name in ("settings.json", "fontages.json"):
                p = os.path.join(config_dir or "", name)
                if config_dir and os.path.isfile(p):
                    z.write(p, name)
                    if name == "settings.json":
                        has_settings = True
            for full, rel in fonts:
                z.write(full, "Fonts/" + rel)
            for full, rel in hist:
                z.write(full, "History/" + rel)
        if os.path.exists(zip_path):
            os.remove(zip_path)
        os.replace(tmp, zip_path)
    except Exception as e:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass
        return {"ok": False, "error": str(e)}
    return {
        "ok": True,
        "zip": zip_path,
        "settings": has_settings,
        "fonts": len(fonts),
        "history": len(hist),
        "size": os.path.getsize(zip_path),
    }


def _safe_rel(name):
    n = str(name or "").replace("\\", "/")
    if not n or n.startswith("/") or ":" in n:
        return ""
    parts = n.split("/")
    if any(p == ".." or p == "" for p in parts):
        return ""
    return n


def _write_bytes(dst, data):
    d = os.path.dirname(os.path.abspath(dst))
    if d:
        os.makedirs(d, exist_ok=True)
    tmp = dst + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, dst)


def do_import(zip_path, config_dir, fonts_dir, history_dir):
    if not zip_path or not os.path.isfile(zip_path):
        return {"ok": False, "error": "找不到备份文件"}
    counts = {"fonts": 0, "history": 0, "settings": False}
    try:
        with zipfile.ZipFile(zip_path, "r") as z:
            for info in z.infolist():
                if info.is_dir():
                    continue
                rel = _safe_rel(info.filename)
                if not rel:
                    continue
                data = z.read(info)
                if rel in ("settings.json", "fontages.json"):
                    if not config_dir:
                        continue
                    _write_bytes(os.path.join(config_dir, rel), data)
                    if rel == "settings.json":
                        counts["settings"] = True
                elif rel.startswith("Fonts/"):
                    if not fonts_dir:
                        continue
                    sub = rel[len("Fonts/"):]
                    dst = os.path.join(fonts_dir, sub.replace("/", os.sep))
                    _write_bytes(dst, data)
                    counts["fonts"] += 1
                elif rel.startswith("History/"):
                    if not history_dir:
                        continue
                    sub = rel[len("History/"):]
                    if not sub.lower().endswith(".json"):
                        continue
                    dst = os.path.join(history_dir, sub.replace("/", os.sep))
                    _write_bytes(dst, data)
                    counts["history"] += 1
    except Exception as e:
        return {"ok": False, "error": str(e)}
    counts["ok"] = True
    return counts


def main():
    ap = argparse.ArgumentParser(description="漫嵌 全量备份 / 恢复（设置 + Fonts 字体库 + OCR 历史）")
    ap.add_argument("--export", default="", help="导出到指定 zip 路径")
    ap.add_argument("--import", dest="imp", default="", help="从指定 zip 备份恢复")
    ap.add_argument("--config", default="", help="设置目录（<插件目录>/data）")
    ap.add_argument("--fonts", default="", help="Fonts 字体库目录")
    ap.add_argument("--history", default="", help="History 识别历史目录")
    args = ap.parse_args()
    try:
        if args.export:
            res = do_export(args.export, args.config, args.fonts, args.history)
        elif args.imp:
            res = do_import(args.imp, args.config, args.fonts, args.history)
        else:
            res = {"ok": False, "error": "缺少 --export 或 --import"}
    except Exception as e:
        res = {"ok": False, "error": str(e)}
    try:
        sys.stdout.write(json.dumps(res, ensure_ascii=False))
    except Exception:
        pass
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
