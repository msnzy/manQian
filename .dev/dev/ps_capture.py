import ctypes, time, os, sys
from ctypes import wintypes
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gdihelper as gh

u = ctypes.windll.user32

WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def ps_hwnd():
    import subprocess
    out = subprocess.check_output(
        'tasklist /FI "IMAGENAME eq Photoshop.exe" /FO CSV /NH',
        shell=True, text=True, encoding="gbk", errors="ignore")
    if "Photoshop.exe" not in out:
        return None
    pid = int(out.split(",")[1].strip().strip('"'))
    res = []

    def cb(h, l):
        p = wintypes.DWORD()
        u.GetWindowThreadProcessId(h, ctypes.byref(p))
        if p.value == pid and u.IsWindowVisible(h):
            cls = ctypes.create_unicode_buffer(128)
            u.GetClassNameW(h, cls, 128)
            if cls.value == "Photoshop":
                res.append(h)
        return True

    u.EnumWindows(WNDENUMPROC(cb), 0)
    return res[0] if res else None


def cef_panels(ps):
    res = []

    def cb(h, l):
        cls = ctypes.create_unicode_buffer(128)
        u.GetClassNameW(h, cls, 128)
        if cls.value == "CefBrowserWindow" and u.IsWindowVisible(h):
            r = gh.RECT()
            u.GetWindowRect(h, ctypes.byref(r))
            w, ht = r.right - r.left, r.bottom - r.top
            if w > 150 and ht > 150:
                res.append({"hwnd": h, "x": r.left, "y": r.top,
                            "w": w, "h": ht})
        return True

    u.EnumChildWindows(wintypes.HWND(ps), WNDENUMPROC(cb), 0)
    return res


def capture_panel(ps, out_path=None, prefer_min_w=250):
    panels = cef_panels(ps)
    # 面板特征：高且宽，排除拾色器那种小方块
    cands = [p for p in panels if p["h"] > 300 and p["w"] >= prefer_min_w]
    if not cands:
        cands = panels
    if not cands:
        return None, None
    p = max(cands, key=lambda d: d["w"] * d["h"])
    img = gh.capture(ctypes.c_void_p(p["hwnd"]), p["w"], p["h"])
    if out_path:
        img.save(out_path)
    return p, img


if __name__ == "__main__":
    ps = ps_hwnd()
    print("ps main hwnd:", ps)
    if ps:
        for p in cef_panels(ps):
            print("panel", hex(p["hwnd"]), p["x"], p["y"], p["w"], p["h"])
        out = r"c:\Users\msnzy\Desktop\FonTags\dev\ps-panel-shot.png"
        p, img = capture_panel(ps, out)
        if p:
            print("captured", hex(p["hwnd"]), img.size, "->", out)
