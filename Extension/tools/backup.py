# -*- coding: utf-8 -*-
"""漫嵌 全量备份 / 恢复工具（只依赖标准库 zipfile）

用法：
  python tools/backup.py --export <zip> --config <configDir> --fonts <fontsDir>
  python tools/backup.py --import <zip> --config <configDir> --fonts <fontsDir>

备份内容（zip 内路径）：
  settings.json       设置（主题 / 语言 / 标签 / OCR 生成图层字体 / 修补参数 / 面板尺寸…）
                      并内嵌 _backup 元信息（app / kind / version / exportedAt / fonts），不再单独生成 manifest.json
  Fonts/...           Fonts 字体库（字体文件 + Fonts.json；跳过 .removed 回收站）

不再导出 fontages.json（与 Fonts/Fonts.json 重复，字体顺序/分组/标签/收藏以 Fonts/Fonts.json 为准）；
导入仍兼容旧备份里的 fontages.json 与 manifest.json（manifest.json 忽略，_backup 导入时剥离）；
旧备份里的 font-name-db.json 会被忽略。

导入为覆盖合并模式：覆盖同名文件并合入新增文件，不删除目标里备份之后新增的字体。
旧备份 zip 中可能存在的识别历史条目会被忽略，不影响导入。

结果以 JSON 打印到 stdout：{"ok": true, ...} / {"ok": false, "error": "..."}
"""
import argparse
import json
import os
import sys
import time
import zipfile

EXPORT_CONFIG_FILES = ("settings.json",)
# 导入兼容旧版备份：fontages.json / manifest.json 仍允许出现
IMPORT_CONFIG_FILES = ("settings.json", "fontages.json")
FONT_EXTS = (".ttf", ".otf", ".ttc", ".otc")


def _is_font_file(rel):
    return str(rel or "").lower().endswith(FONT_EXTS)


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


def do_export(zip_path, config_dir, fonts_dir, history_dir=""):
    if not zip_path:
        return {"ok": False, "error": "缺少导出路径"}
    out_dir = os.path.dirname(os.path.abspath(zip_path))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    fonts = _walk(fonts_dir, skip_dirs=(".removed", "__pycache__"))
    font_file_count = sum(1 for _full, rel in fonts if _is_font_file(rel))
    tmp = zip_path + ".tmp"
    has_settings = False
    # 备份元信息合并进 settings.json 的 _backup 字段，导入时剥离，不影响运行期设置
    backup_meta = {
        "app": "manqian",
        "kind": "backup",
        "version": 1,
        "exportedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "fonts": font_file_count,
    }
    settings_obj = {}
    if config_dir:
        sp = os.path.join(config_dir, "settings.json")
        if os.path.isfile(sp):
            try:
                with open(sp, "r", encoding="utf-8-sig") as f:
                    parsed = json.load(f)
                if isinstance(parsed, dict):
                    settings_obj = parsed
            except Exception:
                settings_obj = {}
    settings_obj["_backup"] = backup_meta
    try:
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
            z.writestr("settings.json", json.dumps(settings_obj, ensure_ascii=False, indent=2))
            has_settings = True
            for name in EXPORT_CONFIG_FILES[1:]:
                p = os.path.join(config_dir or "", name)
                if config_dir and os.path.isfile(p):
                    z.write(p, name)
            for full, rel in fonts:
                z.write(full, "Fonts/" + rel)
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
        "fonts": font_file_count,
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


def do_import(zip_path, config_dir, fonts_dir, history_dir=""):
    if not zip_path or not os.path.isfile(zip_path):
        return {"ok": False, "error": "找不到备份文件"}
    counts = {"fonts": 0, "settings": False}
    try:
        with zipfile.ZipFile(zip_path, "r") as z:
            for info in z.infolist():
                if info.is_dir():
                    continue
                rel = _safe_rel(info.filename)
                if not rel:
                    continue
                data = z.read(info)
                if rel in IMPORT_CONFIG_FILES:
                    if not config_dir:
                        continue
                    if rel == "settings.json":
                        # 剥离新备份内嵌的 _backup 元信息，写回纯设置
                        try:
                            obj = json.loads(data.decode("utf-8-sig"))
                            if isinstance(obj, dict) and "_backup" in obj:
                                obj.pop("_backup", None)
                                data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                        except Exception:
                            pass
                        counts["settings"] = True
                    _write_bytes(os.path.join(config_dir, rel), data)
                elif rel.startswith("Fonts/"):
                    if not fonts_dir:
                        continue
                    sub = rel[len("Fonts/"):]
                    dst = os.path.join(fonts_dir, sub.replace("/", os.sep))
                    _write_bytes(dst, data)
                    # 「字体 N 个文件」只统计真正的字体文件，不把 Fonts.json 等元数据算进去
                    if _is_font_file(sub):
                        counts["fonts"] += 1
                # 旧备份里的识别历史条目直接忽略
    except Exception as e:
        return {"ok": False, "error": str(e)}
    counts["ok"] = True
    return counts


def main():
    ap = argparse.ArgumentParser(description="漫嵌 全量备份 / 恢复（设置 + Fonts 字体库）")
    ap.add_argument("--export", default="", help="导出到指定 zip 路径")
    ap.add_argument("--import", dest="imp", default="", help="从指定 zip 备份恢复")
    ap.add_argument("--config", default="", help="设置目录（<插件目录>/data）")
    ap.add_argument("--fonts", default="", help="Fonts 字体库目录")
    ap.add_argument("--history", default="", help=argparse.SUPPRESS)  # 旧参数兼容，已忽略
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
