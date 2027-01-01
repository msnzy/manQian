# -*- coding: utf-8 -*-
"""Windows 原生新式文件选择框（IFileOpenDialog），供「导入备份 / 导入译文表」选文件。

用法：
  runtime\\python\\python.exe tools\\pick_backup.py [--spec "*.csv;*.json"] [--title "导入译文对照表"]
输出单行 ASCII 安全 JSON：{"ok": true, "path": "..."} / {"ok": false, "error": "..."}
取消时 ok=true 且 path=""。

只调用系统 COM 组件（与 WinForms AutoUpgradeEnabled=true 同一个 IFileOpenDialog），
不依赖 PowerShell，进程启动约 0.1s。
"""
import argparse
import ctypes
import json
import os
import sys
from ctypes import wintypes


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def _guid(s):
    s = s.strip("{}")
    parts = s.split("-")
    d4_hex = parts[3] + parts[4]
    d4 = bytes(int(d4_hex[i:i + 2], 16) for i in (0, 2, 4, 6, 8, 10, 12, 14))
    return GUID(int(parts[0], 16), int(parts[1], 16), int(parts[2], 16),
                (ctypes.c_ubyte * 8)(*d4))


CLSID_FILE_OPEN_DIALOG = _guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")
IID_FILE_OPEN_DIALOG = _guid("D57C7288-D4AD-4768-BE02-9D969532D960")
IID_SHELL_ITEM = _guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")
FOLDERID_DESKTOP = _guid("B4BFCC3A-DB2C-424C-B029-7FE99A87C641")

SIGDN_FILESYSPATH = 0x80058000
FOS_FORCEFILESYSTEM = 0x00000040
FOS_FILEMUSTEXIST = 0x00000100
FOS_PATHMUSTEXIST = 0x00000800
FOS_NOCHANGEDIR = 0x00000008
FOS_DONTADDTORECENT = 0x02000000
HRESULT_CANCELLED = -2147023673  # 0x800704C7 ERROR_CANCELLED


class COMDLG_FILTERSPEC(ctypes.Structure):
    _fields_ = [("pszName", wintypes.LPCWSTR), ("pszSpec", wintypes.LPCWSTR)]


def _vcall(obj, index, restype, argtypes, *args):
    vtbl_ptr = ctypes.cast(obj, ctypes.POINTER(ctypes.c_void_p))[0]
    vtbl = ctypes.cast(vtbl_ptr, ctypes.POINTER(ctypes.c_void_p))
    fn_type = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    fn = fn_type(vtbl[index])
    return fn(obj, *args)


def _hr(value):
    if value < 0:
        err = ctypes.WinError(value & 0xFFFFFFFF)
        raise err
    return value


def _bstr_free(ole32, ptr):
    try:
        if ptr:
            ole32.CoTaskMemFree(ctypes.c_void_p(ptr))
    except Exception:
        pass


def _release(ptr):
    # IUnknown::Release (vtable 2)
    if ptr:
        try:
            _vcall(ptr, 2, ctypes.c_ulong, [])
        except Exception:
            pass


def pick_zip(spec="*.zip", title=None):
    if os.name != "nt":
        return {"ok": False, "error": "only Windows supported"}
    ole32 = ctypes.OleDLL("ole32")
    shell32 = ctypes.WinDLL("shell32", use_last_error=True)
    user32 = ctypes.WinDLL("user32", use_last_error=True)

    ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, wintypes.DWORD]
    ole32.CoInitializeEx.restype = ctypes.c_long
    ole32.CoCreateInstance.argtypes = [ctypes.POINTER(GUID), ctypes.c_void_p, wintypes.DWORD,
                                       ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    ole32.CoCreateInstance.restype = ctypes.c_long
    ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    ole32.CoTaskMemFree.restype = None
    shell32.SHGetKnownFolderPath.argtypes = [ctypes.POINTER(GUID), wintypes.DWORD,
                                             ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    shell32.SHGetKnownFolderPath.restype = ctypes.c_long
    shell32.SHCreateItemFromParsingName.argtypes = [wintypes.LPCWSTR, ctypes.c_void_p,
                                                    ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    shell32.SHCreateItemFromParsingName.restype = ctypes.c_long

    hr_init = ole32.CoInitializeEx(None, 0x2)  # COINIT_APARTMENTTHREADED
    if hr_init < 0 and hr_init != -2147417850:  # RPC_E_CHANGED_MODE
        raise ctypes.WinError(hr_init & 0xFFFFFFFF)
    dialog = ctypes.c_void_p()
    desktop_item = ctypes.c_void_p()
    result_item = ctypes.c_void_p()
    name_ptr = ctypes.c_void_p()
    try:
        _hr(ole32.CoCreateInstance(ctypes.byref(CLSID_FILE_OPEN_DIALOG), None, 0x1,
                                   ctypes.byref(IID_FILE_OPEN_DIALOG), ctypes.byref(dialog)))
        d = dialog.value
        # SetOptions (IFileDialog vtable 9)
        _hr(_vcall(d, 9, ctypes.c_long, [wintypes.DWORD],
                   FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST |
                   FOS_NOCHANGEDIR | FOS_DONTADDTORECENT))
        # SetFileTypes (vtable 4)
        specs = [s.strip() for s in str(spec or "*.zip").split(";") if s.strip()] or ["*.zip"]
        label = title if title else "\u5bfc\u5165\u6f2b\u5d4c\u5907\u4efd"
        filters = (COMDLG_FILTERSPEC * len(specs))()
        for fi, fspec in enumerate(specs):
            filters[fi].pszName = label + " (" + fspec + ")"
            filters[fi].pszSpec = fspec
        _hr(_vcall(d, 4, ctypes.c_long, [wintypes.UINT, ctypes.POINTER(COMDLG_FILTERSPEC)], len(specs), filters))
        # SetTitle (vtable 17)
        _hr(_vcall(d, 17, ctypes.c_long, [wintypes.LPCWSTR], label))
        # 默认桌面：SHGetKnownFolderPath -> IShellItem -> SetFolder (vtable 12)
        desk_ptr = ctypes.c_void_p()
        if shell32.SHGetKnownFolderPath(ctypes.byref(FOLDERID_DESKTOP), 0, None, ctypes.byref(desk_ptr)) == 0 and desk_ptr.value:
            try:
                if shell32.SHCreateItemFromParsingName(ctypes.cast(desk_ptr, wintypes.LPCWSTR), None,
                                                       ctypes.byref(IID_SHELL_ITEM), ctypes.byref(desktop_item)) == 0:
                    _vcall(d, 12, ctypes.c_long, [ctypes.c_void_p], desktop_item.value)
            finally:
                _bstr_free(ole32, desk_ptr.value)
        # Show(hwndOwner) (IModalWindow vtable 3)
        owner = user32.GetForegroundWindow()
        hr_show = _vcall(d, 3, ctypes.c_long, [wintypes.HWND], owner)
        if hr_show == HRESULT_CANCELLED:
            return {"ok": True, "path": ""}
        _hr(hr_show)
        # GetResult (vtable 20) -> IShellItem::GetDisplayName (vtable 5)
        _hr(_vcall(d, 20, ctypes.c_long, [ctypes.POINTER(ctypes.c_void_p)], ctypes.byref(result_item)))
        _hr(_vcall(result_item.value, 5, ctypes.c_long,
                   [wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p)],
                   SIGDN_FILESYSPATH, ctypes.byref(name_ptr)))
        path = ctypes.wstring_at(name_ptr.value)
        return {"ok": True, "path": path}
    finally:
        _bstr_free(ole32, name_ptr.value)
        _release(result_item.value)
        _release(desktop_item.value)
        _release(dialog.value)
        if hr_init >= 0:
            ole32.CoUninitialize()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--spec", default="*.zip")
    parser.add_argument("--title", default="")
    args = parser.parse_args()
    try:
        res = pick_zip(args.spec, args.title or None)
    except Exception as ex:
        # 用户点击取消时 WinError(0x800704C7) 已在 pick_zip 内处理
        res = {"ok": False, "error": str(ex)}
    try:
        sys.stdout.write(json.dumps(res, ensure_ascii=True))
        sys.stdout.flush()
    except Exception:
        pass
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
