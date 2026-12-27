import ctypes
from ctypes import wintypes
from PIL import Image

u = ctypes.windll.user32
g = ctypes.windll.gdi32


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long),
                ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


class BIH(ctypes.Structure):
    _fields_ = [("s", wintypes.DWORD), ("w", wintypes.LONG), ("h", wintypes.LONG),
                ("p", wintypes.WORD), ("b", wintypes.WORD), ("c", wintypes.DWORD),
                ("sz", wintypes.DWORD), ("x", wintypes.LONG), ("y", wintypes.LONG),
                ("u", wintypes.DWORD), ("i", wintypes.DWORD)]


def capture(hwnd, w, ht):
    hdc = u.GetWindowDC(hwnd)
    mem = g.CreateCompatibleDC(hdc)
    bmp = g.CreateCompatibleBitmap(hdc, w, ht)
    g.SelectObject(mem, bmp)
    u.PrintWindow(hwnd, mem, 2)
    bi = BIH()
    bi.s = ctypes.sizeof(BIH)
    bi.w = w
    bi.h = -ht
    bi.p = 1
    bi.b = 32
    bi.c = 0
    buf = ctypes.create_string_buffer(w * ht * 4)
    g.GetDIBits(mem, bmp, 0, ht, buf, ctypes.byref(bi), 0)
    img = Image.frombuffer("RGB", (w, ht), buf.raw, "raw", "BGRX", 0, 1)
    g.DeleteObject(bmp)
    g.DeleteDC(mem)
    u.ReleaseDC(hwnd, hdc)
    return img
