# -*- coding: utf-8 -*-
"""真实启动三个本地服务的冒烟测试：动态端口 + 令牌鉴权 + 路径白名单 + OCR/报告/修补。

测试素材统一直接从 `.dev/tests/` 下的三张测试文件获取（测试.webp / 测试.jpg / 测试.psd），
不再用合成图片代替；服务只允许读取数据目录/临时目录，所以测试前会复制到临时数据目录。

用法（内置运行时）：
  Extension\\runtime\\python\\python.exe -X utf8 .dev\\tests\\smoke_services.py
"""
import os
import sys
import json
import time
import socket
import shutil
import tempfile
import unittest
import subprocess
import urllib.request
import urllib.error
from http.cookiejar import CookieJar

from PIL import Image, ImageDraw

DEV_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(DEV_DIR)
TESTS_DIR = os.path.join(DEV_DIR, "tests")
PROGRAM = os.path.join(ROOT, "Extension")
PY = sys.executable
TOKEN = "smoke-token-0123456789abcdef"
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])
    finally:
        s.close()


def http(port, method, path, body=None, token=None, opener=None, timeout=60):
    url = "http://127.0.0.1:%d%s" % (port, path)
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    if token:
        headers["X-MF-Token"] = token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        if opener is not None:
            resp = opener.open(req, timeout=timeout)
        else:
            resp = urllib.request.urlopen(req, timeout=timeout)
        text = resp.read().decode("utf-8", "replace")
        return resp.status, dict(resp.headers), text
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace")
        return e.code, dict(e.headers), text


class ServiceProc:
    def __init__(self, name, script, data_dir, extra_args=None):
        self.name = name
        self.port = free_port()
        self.log_path = os.path.join(data_dir, name + "-smoke.log")
        env = os.environ.copy()
        env["FONTAGS_DATA_DIR"] = data_dir
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["HF_HUB_OFFLINE"] = "1"
        env["TRANSFORMERS_OFFLINE"] = "1"
        args = [PY, os.path.join(PROGRAM, script), "--port", str(self.port), "--token", TOKEN] + list(extra_args or [])
        self._log = open(self.log_path, "ab")
        self.proc = subprocess.Popen(args, stdout=self._log, stderr=subprocess.STDOUT, env=env,
                                     creationflags=NO_WINDOW)

    def stop(self):
        try:
            if self.proc.poll() is None:
                self.proc.terminate()
                try:
                    self.proc.wait(timeout=8)
                except Exception:
                    self.proc.kill()
        except Exception:
            pass
        try:
            self._log.close()
        except Exception:
            pass

    def log_text(self):
        try:
            with open(self.log_path, "r", encoding="utf-8", errors="replace") as f:
                return f.read()[-2000:]
        except Exception:
            return ""


def wait_ready(port, service_name, timeout=90):
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        # 服务刚启动时端口可能还没开始监听，连接被拒绝要重试而不是立刻失败
        try:
            st, _, txt = http(port, "GET", "/health", token=TOKEN, timeout=5)
        except Exception as ePoll:
            last = str(ePoll)
            time.sleep(0.4)
            continue
        last = txt[:300]
        if st == 200:
            try:
                obj = json.loads(txt)
            except Exception:
                obj = {}
            if obj.get("service") == service_name:
                if obj.get("error"):
                    raise AssertionError("service error: " + str(obj.get("error")))
                if obj.get("ready", True):
                    return obj
        time.sleep(0.4)
    raise AssertionError("service %s not ready on port %d: %s" % (service_name, port, last))


class SmokeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data_dir = tempfile.mkdtemp(prefix="ft_smoke_")
        repair_dir = os.path.join(cls.data_dir, "repair")
        os.makedirs(repair_dir, exist_ok=True)
        # 统一从 tests 目录下的三张测试文件取素材（测试.psd 留给 Photoshop 手工验证；服务冒烟用 webp/jpg）
        cls.ocr_src = os.path.join(TESTS_DIR, "测试.webp")
        cls.repair_src = os.path.join(TESTS_DIR, "测试.jpg")
        cls.psd_src = os.path.join(TESTS_DIR, "测试.psd")
        for p in (cls.ocr_src, cls.repair_src, cls.psd_src):
            if not os.path.isfile(p):
                raise RuntimeError("缺少测试素材（tests 目录）：" + p)

        # OCR 素材：直接复制 测试.webp 到允许的数据目录
        cls.ocr_img = os.path.join(cls.data_dir, "ocr_sample.webp")
        shutil.copy2(cls.ocr_src, cls.ocr_img)

        # 修补素材：从 测试.jpg 取中心 256×256 区域（仍直接源自测试图），掩码覆盖中心小块
        cls.repair_img = os.path.join(repair_dir, "sample.png")
        cls.repair_mask = os.path.join(repair_dir, "mask.png")
        cls.repair_out = os.path.join(repair_dir, "out.png")
        src_img = Image.open(cls.repair_src).convert("RGB")
        w, h = src_img.size
        half = 128
        cx, cy = w // 2, h // 2
        x1 = max(0, min(w - half * 2, cx - half))
        y1 = max(0, min(h - half * 2, cy - half))
        crop = src_img.crop((x1, y1, x1 + half * 2, y1 + half * 2))
        crop.save(cls.repair_img)
        mask = Image.new("L", crop.size, 0)
        ImageDraw.Draw(mask).rectangle([90, 90, 166, 166], fill=255)
        mask.save(cls.repair_mask)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.data_dir, ignore_errors=True)

    def test_ocr_service_auth_validation_and_offline_ocr(self):
        svc = ServiceProc("ocr", os.path.join("model", "ocr", "ocr_server.py"), self.data_dir)
        try:
            wait_ready(svc.port, "manqian-ocr")
            st, _, _ = http(svc.port, "GET", "/health")
            self.assertEqual(st, 401, "health without token must be 401")
            st, _, txt = http(svc.port, "POST", "/ocr", body=[1, 2], token=TOKEN)
            self.assertEqual(st, 400, "non-dict body must be 400: " + txt)
            st, _, txt = http(svc.port, "POST", "/ocr", body={"image_path": os.path.join(DEV_DIR, "README.md")}, token=TOKEN)
            self.assertEqual(st, 400, "path outside allowed roots must be 400: " + txt)
            self.assertIn("允许", txt)
            st, _, txt = http(svc.port, "POST", "/ocr", body={"image_path": self.ocr_img, "max_side": 480}, token=TOKEN, timeout=120)
            self.assertEqual(st, 200, "valid OCR request must be 200: " + txt)
            obj = json.loads(txt)
            self.assertTrue(obj.get("ok"))
            self.assertGreaterEqual(len(obj.get("lines") or []), 1)
            self.assertEqual(obj.get("clipWidth"), obj.get("width"), "no-pad OCR clipWidth == width")
            self.assertEqual(obj.get("clipHeight"), obj.get("height"), "no-pad OCR clipHeight == height")
            # 选区外扩协议：用 测试.jpg 的真实区域模拟「紧贴选区 + 四周外扩真实像素」，
            # 服务端需裁回原选区坐标系（width/height=原选区、clipWidth/clipHeight=外扩剪贴板）
            src = Image.open(self.ocr_src.replace("测试.webp", "测试.jpg")).convert("RGB")
            tx1, ty1, tx2, ty2 = 878, 478, 937, 735
            pad = 8
            exp = src.crop((tx1 - pad, ty1 - pad, tx2 + pad, ty2 + pad))
            exp_path = os.path.join(self.data_dir, "ocr_expanded.png")
            exp.save(exp_path)
            body = {"image_path": exp_path, "origin": [pad, pad], "origSize": [tx2 - tx1, ty2 - ty1], "max_side": 1800}
            st, _, txt = http(svc.port, "POST", "/ocr", body=body, token=TOKEN, timeout=120)
            self.assertEqual(st, 200, "expanded OCR must be 200: " + txt)
            ex = json.loads(txt)
            self.assertTrue(ex.get("ok"))
            self.assertEqual((ex.get("width"), ex.get("height")), (tx2 - tx1, ty2 - ty1))
            self.assertEqual((ex.get("clipWidth"), ex.get("clipHeight")), (tx2 - tx1 + 2 * pad, ty2 - ty1 + 2 * pad))
            self.assertGreaterEqual(len(ex.get("lines") or []), 1)
            joined = "".join(l.get("text") or "" for l in ex.get("lines") or [])
            self.assertIn("抓到", joined, "expanded OCR should read the tight vertical region: " + joined)
            for l in ex.get("lines") or []:
                bx = l.get("box") or [0, 0, 0, 0]
                self.assertTrue(0 <= bx[0] and bx[2] <= (tx2 - tx1) + 1 and 0 <= bx[1] and bx[3] <= (ty2 - ty1) + 1, bx)
            st, _, txt = http(svc.port, "POST", "/font", body="bad", token=TOKEN)
            self.assertEqual(st, 400, "non-dict /font body must be 400: " + txt)
            st, _, _ = http(svc.port, "GET", "/font-report/abcd", token=TOKEN)
            self.assertEqual(st, 404, "duplicate report route should be removed from OCR service")
        except Exception:
            print("OCR log tail:\n" + svc.log_text())
            raise
        finally:
            svc.stop()

    def test_report_service_token_cookie_and_origin(self):
        svc = ServiceProc("report", os.path.join("model", "ocr", "report_server.py"), self.data_dir, ["--rid", "smokeRid1"])
        try:
            wait_ready(svc.port, "manqian-report", timeout=20)
            st, _, _ = http(svc.port, "GET", "/health")
            self.assertEqual(st, 401, "report health without token must be 401")
            st, _, _ = http(svc.port, "GET", "/health", token=TOKEN)
            self.assertEqual(st, 200)
            st, _, _ = http(svc.port, "GET", "/font-report/smokeRid1")
            self.assertEqual(st, 401, "report page without token/cookie must be 401")
            st, _, _ = http(svc.port, "GET", "/font-report/smokeRid1", token=TOKEN,
                            opener=None)
            self.assertEqual(st, 404)
            # 浏览器路径：?token= 校验后种 Cookie，之后 /state 凭 Cookie 访问
            cj = CookieJar()
            opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
            st, headers, _ = http(svc.port, "GET", "/font-report/smokeRid1?token=" + TOKEN, opener=opener)
            self.assertEqual(st, 404, "missing report should return escaped 404 page")
            has_cookie = any(c.name == "mf_token" for c in cj)
            self.assertTrue(has_cookie or "Set-Cookie" in headers or "set-cookie" in headers, "cookie should be set")
            st, _, txt = http(svc.port, "GET", "/state", opener=opener)
            self.assertEqual(st, 200, "state with cookie should be 200: " + txt)
            st, _, _ = http(svc.port, "POST", "/closed", body={}, opener=opener,
                            token=None)
            self.assertEqual(st, 204, "closed with cookie should be 204")
            st, _, _ = http(svc.port, "GET", "/state")
            self.assertEqual(st, 401, "state without cookie/token must be 401")
        except Exception:
            print("Report log tail:\n" + svc.log_text())
            raise
        finally:
            svc.stop()

    def test_repair_service_auth_path_guard_and_inference(self):
        svc = ServiceProc("repair", os.path.join("model", "repair", "repair_server.py"), self.data_dir)
        try:
            wait_ready(svc.port, "manqian-repair", timeout=90)
            st, _, _ = http(svc.port, "POST", "/repair", body={})
            self.assertEqual(st, 401, "repair without token must be 401")
            body = {"image_path": self.repair_img, "mask_path": self.repair_mask,
                    "output_path": os.path.join(ROOT, "evil.png")}
            st, _, txt = http(svc.port, "POST", "/repair", body=body, token=TOKEN)
            self.assertEqual(st, 400, "output_path outside allowed roots must be 400: " + txt)
            self.assertIn("output_path", txt)
            body["output_path"] = os.path.join(ROOT, "evil.jpg")
            st, _, txt = http(svc.port, "POST", "/repair", body=body, token=TOKEN, timeout=120)
            self.assertEqual(st, 400)
            body["output_path"] = self.repair_out
            st, _, txt = http(svc.port, "POST", "/repair", body=body, token=TOKEN, timeout=120)
            self.assertEqual(st, 200, "valid repair must be 200: " + txt)
            obj = json.loads(txt)
            self.assertTrue(obj.get("ok"))
            self.assertTrue(os.path.exists(self.repair_out))
            # 推理设备：/health 与 /repair 都要报告 device 信息
            st_h, _, txt_h = http(svc.port, "GET", "/health", token=TOKEN)
            self.assertEqual(st_h, 200)
            health = json.loads(txt_h)
            self.assertIn(health.get("device"), ("cpu", "cuda"))
            self.assertIn("cuda_available", health)
            self.assertIn("device_pref", health)
            self.assertIn(obj.get("device"), ("cpu", "cuda"))
            # 设备偏好 cpu：照常返回 200 且 device=cpu
            body_cpu = dict(body)
            body_cpu["device"] = "cpu"
            st_c, _, txt_c = http(svc.port, "POST", "/repair", body=body_cpu, token=TOKEN, timeout=120)
            self.assertEqual(st_c, 200, "repair with device=cpu must be 200: " + txt_c)
            self.assertEqual(json.loads(txt_c).get("device"), "cpu")
            # 窗口原点（origin）：JSX 只导出选区附近的小窗口，paste_rect / window 需换算回文档坐标
            base_rect = obj.get("paste_rect")
            base_win = obj.get("window")
            self.assertEqual(len(base_rect), 4)
            body2 = dict(body)
            body2["origin"] = [100, 200]
            st2, _, txt2 = http(svc.port, "POST", "/repair", body=body2, token=TOKEN, timeout=120)
            self.assertEqual(st2, 200, "repair with origin must be 200: " + txt2)
            obj2 = json.loads(txt2)
            self.assertTrue(obj2.get("ok"))
            self.assertEqual(obj2.get("origin"), [100, 200])
            self.assertEqual(obj2.get("paste_rect"), [base_rect[0] + 100, base_rect[1] + 200,
                                                         base_rect[2] + 100, base_rect[3] + 200])
            self.assertEqual(obj2.get("window"), [base_win[0] + 100, base_win[1] + 200,
                                                  base_win[2] + 100, base_win[3] + 200])
        except Exception:
            print("Repair log tail:\n" + svc.log_text())
            raise
        finally:
            svc.stop()


if __name__ == "__main__":
    unittest.main(verbosity=2)
