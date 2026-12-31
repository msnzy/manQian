# -*- coding: utf-8 -*-
"""漫嵌 字体安装助手（Windows，使用内置 runtime/python 执行，不再依赖 PowerShell / C# 动态编译）。

用法：
  runtime\\python\\python.exe tools\\font_install.py <payload.json>
      payload: {"entries":[{"filePath":"...","fileName":"...","family":"...","names":["..."]}]}
      输出单行 JSON：{ok, added, addedPaths, already, failed, error}
  runtime\\python\\python.exe tools\\font_install.py --cleanup <font-install-cache.json>
      移除插件之前安装到当前用户字体目录的字体与 HKCU 注册表项（需用户主动调用）。
  runtime\\python\\python.exe tools\\font_install.py --recycle <file> [file...]
      把指定文件移到 Windows 回收站（可从回收站还原）。

说明：
- 只写入当前用户字体目录（%LOCALAPPDATA%\\Microsoft\\Windows\\Fonts）和 HKCU 注册表，无需管理员权限；
- 通过 gdi32.AddFontResourceW + user32.SendMessageTimeoutW(WM_FONTCHANGE) 通知系统刷新字体；
- stdout 输出 ASCII 安全 JSON（ensure_ascii=True），避免 Windows 控制台编码差异影响 JS 解析。
"""
import os
import re
import sys
import json
import shutil

try:
    import winreg
except Exception:  # pragma: no cover - 仅 Windows 使用
    winreg = None

_FONT_SUFFIX_RE = re.compile(r"\s*\((TrueType|OpenType|Type 1)\)\s*$", re.I)
_REG_FONTS = r"Software\Microsoft\Windows NT\CurrentVersion\Fonts"
_REG_FONTS_HKLM = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts"


def _user_font_dir():
    local = os.environ.get("LOCALAPPDATA") or ""
    return os.path.join(local, "Microsoft", "Windows", "Fonts")


def _reg_suffix(path):
    ext = os.path.splitext(str(path or ""))[1].lower()
    return " (OpenType)" if ext in (".otf", ".otc") else " (TrueType)"


def read_installed():
    """读取 HKLM / HKCU 字体注册表，返回 (已安装字体名集合, 已安装文件名集合)。"""
    names = set()
    files = set()
    if winreg is None:
        return names, files
    for hive, path in ((winreg.HKEY_CURRENT_USER, _REG_FONTS), (winreg.HKEY_LOCAL_MACHINE, _REG_FONTS_HKLM)):
        try:
            with winreg.OpenKey(hive, path) as key:
                i = 0
                while True:
                    try:
                        name, val, _typ = winreg.EnumValue(key, i)
                    except OSError:
                        break
                    i += 1
                    nm = _FONT_SUFFIX_RE.sub("", str(name or "")).strip().lower()
                    if nm:
                        names.add(nm)
                    if val:
                        fn = os.path.basename(str(val)).lower()
                        if fn:
                            files.add(fn)
        except OSError:
            continue
    return names, files


def _font_display_name(entry, file_name):
    """用于注册表数值名称的完整字体名（含 Bold/Light/Thin 等字重，不能用家族名）。"""
    e = entry or {}
    for key in ("displayName", "name", "fullName", "postScriptName"):
        v = str(e.get(key) or "").strip()
        if v:
            return v
    base = os.path.splitext(os.path.basename(str(file_name or "")))[0]
    return base


def _reg_value_name(entry, file_path):
    """该字重写入 HKCU Fonts 的数值名称：完整字体名 + (TrueType)/(OpenType)。"""
    return _font_display_name(entry, file_path) + _reg_suffix(file_path)


def _entry_installed(file_name, names, installed_files, installed_names):
    """判断一个字体条目是否已安装。

    - 文件名已在注册表值指向的文件集合里 → 已安装；
    - 或 names 中的完整显示名 / PostScript 名（含字重）命中已安装名称 → 已安装。
    注意：不能仅凭不带字重的家族名判「已安装」，否则同族其它字重会被永久跳过。
    """
    fn = str(file_name or "").strip().lower()
    if fn and fn in installed_files:
        return True
    for nm in (names or []):
        k = str(nm or "").strip().lower()
        if k and k in installed_names:
            return True
    return False


def _norm_path_cmp(p):
    try:
        return os.path.normcase(os.path.realpath(str(p or "")))
    except Exception:
        return os.path.normcase(os.path.abspath(str(p or "")))


def _normalize_user_reg_entry(reg_name, dest, file_name):
    """修正旧版本按家族名写入的注册表值名（同族字重共用同名会互相覆盖）。

    只处理指向当前用户字体目录里该文件的 HKCU 值：如果目标数值名称还不存在，
    就把指向同一文件、但名称与完整字体名不一致的旧值改名过来。
    """
    try:
        if winreg is None or not dest or not os.path.isfile(dest):
            return False
        want = str(reg_name or "").strip()
        if not want:
            return False
        dest_cmp = _norm_path_cmp(dest)
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _REG_FONTS, 0,
                            winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
            have_want = False
            try:
                cur, _t = winreg.QueryValueEx(key, want)
                if _norm_path_cmp(cur) == dest_cmp:
                    have_want = True
            except OSError:
                pass
            if have_want:
                return False
            same_file_names = []
            i = 0
            while True:
                try:
                    name, val, _typ = winreg.EnumValue(key, i)
                except OSError:
                    break
                i += 1
                try:
                    if _norm_path_cmp(val) == dest_cmp:
                        same_file_names.append(name)
                except Exception:
                    pass
            for old_name in same_file_names:
                try:
                    winreg.DeleteValue(key, old_name)
                except Exception:
                    pass
            winreg.SetValueEx(key, want, 0, winreg.REG_SZ, dest)
            return True
    except Exception:
        return False


def notify_font_change(paths):
    """刷新字体：AddFontResourceW 注册已安装字体文件，再广播 WM_FONTCHANGE。"""
    try:
        import ctypes
        from ctypes import wintypes
        gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        add_font = gdi32.AddFontResourceW
        add_font.argtypes = [wintypes.LPCWSTR]
        add_font.restype = ctypes.c_int
        send_timeout = user32.SendMessageTimeoutW
        send_timeout.argtypes = [
            wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
            wintypes.UINT, wintypes.UINT, ctypes.POINTER(wintypes.DWORD),
        ]
        send_timeout.restype = ctypes.c_size_t
        for p in paths or []:
            try:
                add_font(str(p))
            except Exception:
                pass
        result = wintypes.DWORD(0)
        try:
            send_timeout(wintypes.HWND(0xFFFF), 0x001D, wintypes.WPARAM(0), wintypes.LPARAM(0),
                         0x0002, 1000, ctypes.byref(result))
        except Exception:
            pass
    except Exception:
        pass


def install_from_payload(payload_path):
    out = {"ok": True, "added": [], "addedPaths": [], "already": 0, "failed": [], "error": ""}
    try:
        with open(payload_path, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
        entries = data.get("entries") or []
    except Exception as ex:
        out["ok"] = False
        out["error"] = "读取字体安装数据失败：" + str(ex)
        return out
    if os.name != "nt":
        return {"ok": True, "supported": False, "added": [], "addedPaths": [], "already": 0, "failed": [], "error": ""}
    if winreg is None:
        out["ok"] = False
        out["error"] = "当前系统不支持 winreg，无法安装字体"
        return out
    installed_names, installed_files = read_installed()
    user_dir = _user_font_dir()
    added_paths = []
    # 预处理每条条目的完整字体名 / 目标路径 / 注册表数值名。
    # 第一遍先修正「已存在文件但旧版注册表值名是家族名」的记录，再重读注册表做判重：
    # 否则旧家族名会误命中同族 Regular 字重的显示名（如「文渊圆体」）导致漏装。
    plans = []
    mutated_reg = False
    for entry in entries:
        entry = entry or {}
        file_path = str(entry.get("filePath") or "")
        file_name = str(entry.get("fileName") or "") or os.path.basename(file_path)
        reg_name = _reg_value_name(entry, file_path or file_name)
        dest = os.path.join(user_dir, file_name) if file_name else ""
        plans.append((entry, file_path, file_name, reg_name, dest))
        try:
            if file_name and os.path.isfile(dest):
                if _normalize_user_reg_entry(reg_name, dest, file_name):
                    mutated_reg = True
        except Exception:
            pass
    if mutated_reg:
        installed_names, installed_files = read_installed()
    for entry, file_path, file_name, reg_name, dest in plans:
        try:
            is_installed = _entry_installed(file_name, (entry.get("names") or []), installed_files, installed_names)
            if is_installed:
                out["already"] += 1
                continue
            if not file_path or not os.path.isfile(file_path):
                raise RuntimeError("源文件不存在")
            os.makedirs(user_dir, exist_ok=True)
            try:
                shutil.copy2(file_path, dest)
            except Exception:
                shutil.copyfile(file_path, dest)
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, _REG_FONTS) as key:
                winreg.SetValueEx(key, reg_name, 0, winreg.REG_SZ, dest)
            out["added"].append(file_name)
            added_paths.append(dest)
            installed_files.add(file_name.lower())
            base_name = _FONT_SUFFIX_RE.sub("", reg_name).strip().lower()
            if base_name:
                installed_names.add(base_name)
            for nm in (entry.get("names") or []):
                k = str(nm or "").strip().lower()
                if k:
                    installed_names.add(k)
        except Exception as ex:
            out["failed"].append({"file": file_name, "error": str(ex)})
    if added_paths:
        notify_font_change(added_paths)
    out["addedPaths"] = added_paths
    return out


def cleanup_from_cache(cache_path):
    """按安装缓存移除插件安装的用户字体的注册表项与字体文件（仅清理用户字体目录内的文件）。"""
    out = {"ok": True, "removed": [], "failed": [], "error": ""}
    try:
        with open(cache_path, "r", encoding="utf-8-sig") as f:
            cache = json.load(f)
        paths = [str(p) for p in (cache.get("addedPaths") or []) if p]
    except Exception as ex:
        out["ok"] = False
        out["error"] = "读取字体安装缓存失败：" + str(ex)
        return out
    if os.name != "nt" or winreg is None:
        out["ok"] = False
        out["error"] = "当前系统不支持字体清理"
        return out
    user_dir = os.path.realpath(_user_font_dir())
    for p in paths:
        try:
            rp = os.path.realpath(p)
            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _REG_FONTS, 0,
                                    winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
                    to_del = []
                    i = 0
                    while True:
                        try:
                            name, val, _typ = winreg.EnumValue(key, i)
                        except OSError:
                            break
                        i += 1
                        try:
                            if os.path.normcase(os.path.realpath(str(val))) == os.path.normcase(rp):
                                to_del.append(name)
                        except Exception:
                            pass
                    for name in to_del:
                        try:
                            winreg.DeleteValue(key, name)
                        except Exception:
                            pass
            except OSError:
                pass
            try:
                if os.path.commonpath([rp, user_dir]) == user_dir and os.path.isfile(rp):
                    os.remove(rp)
            except Exception:
                pass
            out["removed"].append(p)
        except Exception as ex:
            out["failed"].append({"file": p, "error": str(ex)})
    if out["removed"]:
        notify_font_change([])
    return out


def _font_basenames_in_dir(fonts_dir):
    names = set()
    try:
        for root, dirs, files in os.walk(fonts_dir):
            dirs[:] = [d for d in dirs if not d.startswith(".")]
            for fn in files:
                if fn.lower().endswith((".ttf", ".otf", ".ttc", ".otc")):
                    names.add(fn.lower())
    except Exception:
        pass
    return names


def prune_from_cache(cache_path, fonts_dir):
    """卸载已不在 Fonts 文件夹里的字体（仅处理插件安装缓存里记录过的用户字体）。"""
    out = {"ok": True, "removed": [], "failed": [], "kept": [], "error": ""}
    try:
        with open(cache_path, "r", encoding="utf-8-sig") as f:
            cache = json.load(f)
    except Exception:
        return out
    paths = [str(p) for p in (cache.get("addedPaths") or []) if p]
    if not paths:
        return out
    if os.name != "nt" or winreg is None:
        out["ok"] = False
        out["error"] = "当前系统不支持字体卸载"
        return out
    present = _font_basenames_in_dir(fonts_dir)
    user_dir = os.path.realpath(_user_font_dir())
    kept = []
    for p in paths:
        base = os.path.basename(p).lower()
        if base in present:
            kept.append(p)
            continue
        try:
            rp = os.path.realpath(p)
            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _REG_FONTS, 0,
                                    winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
                    to_del = []
                    i = 0
                    while True:
                        try:
                            name, val, _typ = winreg.EnumValue(key, i)
                        except OSError:
                            break
                        i += 1
                        try:
                            if os.path.normcase(os.path.realpath(str(val))) == os.path.normcase(rp):
                                to_del.append(name)
                        except Exception:
                            pass
                    for name in to_del:
                        try:
                            winreg.DeleteValue(key, name)
                        except Exception:
                            pass
            except OSError:
                pass
            try:
                if os.path.commonpath([rp, user_dir]) == user_dir and os.path.isfile(rp):
                    os.remove(rp)
            except Exception:
                pass
            out["removed"].append(p)
        except Exception as ex:
            out["failed"].append({"file": p, "error": str(ex)})
    out["kept"] = kept
    try:
        cache["addedPaths"] = kept
        with open(cache_path, "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False)
    except Exception:
        pass
    if out["removed"]:
        notify_font_change([])
    return out


def recycle_files(paths):
    """把文件移到 Windows 回收站（可从回收站还原）。"""
    out = {"ok": True, "recycled": [], "failed": [], "error": ""}
    if os.name != "nt":
        out["ok"] = False
        out["error"] = "当前系统不支持回收站"
        return out
    try:
        import ctypes
        from ctypes import wintypes
    except Exception as ex:
        out["ok"] = False
        out["error"] = "无法加载系统接口：" + str(ex)
        return out

    class _SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND),
            ("wFunc", wintypes.UINT),
            ("pFrom", wintypes.LPCWSTR),
            ("pTo", wintypes.LPCWSTR),
            ("fFlags", ctypes.c_ushort),
            ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    FO_DELETE = 3
    FOF_SILENT = 0x0004
    FOF_NOCONFIRMATION = 0x0010
    FOF_ALLOWUNDO = 0x0040
    FOF_NOERRORUI = 0x0400
    try:
        shell32 = ctypes.windll.shell32
        SHFileOperationW = shell32.SHFileOperationW
        SHFileOperationW.argtypes = [ctypes.POINTER(_SHFILEOPSTRUCTW)]
        SHFileOperationW.restype = ctypes.c_int
    except Exception as ex:
        out["ok"] = False
        out["error"] = "无法调用回收站接口：" + str(ex)
        return out
    for p in paths:
        src = str(p or "").strip()
        if not src:
            continue
        if not os.path.exists(src):
            out["failed"].append({"file": src, "error": "文件不存在"})
            continue
        try:
            op = _SHFILEOPSTRUCTW()
            op.hwnd = None
            op.wFunc = FO_DELETE
            op.pFrom = os.path.abspath(src) + "\0"
            op.pTo = None
            op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
            res = SHFileOperationW(ctypes.byref(op))
            if res == 0 and not op.fAnyOperationsAborted:
                out["recycled"].append(src)
            else:
                out["failed"].append({"file": src, "error": "系统错误码 %s" % res})
        except Exception as ex:
            out["failed"].append({"file": src, "error": str(ex)})
    out["ok"] = len(out["failed"]) == 0
    if out["recycled"]:
        try:
            notify_font_change([])
        except Exception:
            pass
    return out


def main():
    args = sys.argv[1:]
    result = {"ok": False, "error": "缺少参数"}
    try:
        if len(args) >= 2 and args[0] == "--cleanup":
            result = cleanup_from_cache(args[1])
        elif len(args) >= 3 and args[0] == "--prune":
            result = prune_from_cache(args[1], args[2])
        elif len(args) >= 2 and args[0] == "--recycle":
            result = recycle_files(args[1:])
        elif len(args) >= 1 and args[0]:
            result = install_from_payload(args[0])
    except Exception as ex:
        result = {"ok": False, "error": str(ex)}
    try:
        sys.stdout.write(json.dumps(result, ensure_ascii=True))
        sys.stdout.flush()
    except Exception:
        pass


if __name__ == "__main__":
    main()
