# -*- coding: utf-8 -*-
"""漫嵌 字体识别报告按需服务（端口由面板动态分配，--port 0 表示自动选空闲端口）

- 只在面板点击「查看详细信息」时由 CEP 面板临时拉起，不随 OCR 服务常驻；
- 同一个浏览器标签页内轮询 /state，面板再次点击其他字体的「详细信息」时通过 /select 切换 rid，
  页面检测到 rid 变化后在同一标签页 location.replace 刷新内容（不会打开多个标签页）；
- 浏览器标签页关闭后页面不再轮询 /state，守护线程约 3 秒后自动退出进程，释放端口与内存；
- 安全：面板请求带 X-MF-Token；浏览器首次打开报告 URL 用 ?token= 校验并种下 SameSite=Strict 的
  HttpOnly Cookie，之后页面内的 /state、/closed、图片请求凭 Cookie 访问；拒绝跨站 Origin。
"""
import os
import re
import sys
import json
import time
import argparse
import threading
import traceback
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

import report_core as core
from service_guard import origin_allowed, resolve_port, resolve_token, token_ok

TOKEN = ""
SERVICE_PORT = 0
STATE_LOCK = threading.Lock()
STATE = {
    "rid": "",
    "started": time.time(),
    "ever_seen": False,
    "last_seen": 0.0,
    "closed_at": 0.0,
}
CLOSE_AFTER_IDLE_SEC = 3.0
PAGEHIDE_GRACE_SEC = 2.0   # 页面 pagehide 上报关闭后的宽限期：刷新/切换报告时新页面会在这个时间内重新连上
FIRST_CLIENT_TIMEOUT_SEC = 20.0


def _touch_client():
    with STATE_LOCK:
        STATE["ever_seen"] = True
        STATE["last_seen"] = time.time()
        STATE["closed_at"] = 0.0


def _watchdog():
    while True:
        try:
            time.sleep(0.4)
            now = time.time()
            with STATE_LOCK:
                ever = STATE["ever_seen"]
                last = STATE["last_seen"]
                started = STATE["started"]
            if ever:
                if now - last > CLOSE_AFTER_IDLE_SEC:
                    print("[漫嵌 Report] 浏览器标签页已关闭，停止字体报告服务", flush=True)
                    os._exit(0)
            else:
                if now - started > FIRST_CLIENT_TIMEOUT_SEC:
                    print("[漫嵌 Report] 长时间没有浏览器访问，停止字体报告服务", flush=True)
                    os._exit(0)
        except Exception:
            pass


def _inject_live_script(html_text, rid):
    """在报告页注入单标签页实时切换脚本：轮询 /state，rid 变化时在同一标签页刷新内容。"""
    rid_js = json.dumps(str(rid or ""))
    script = (
        "<script>window.__FT_REPORT_RID=" + rid_js + ";"
        "(function(){"
        "var cur=window.__FT_REPORT_RID||'';var busy=false;"
        "function poll(){"
        "if(busy)return;busy=true;"
        "fetch('/state?t='+Date.now(),{cache:'no-store'}).then(function(r){return r.json();}).then(function(st){"
        "busy=false;"
        "if(st&&st.ok&&st.rid&&st.rid!==cur){"
        "cur=st.rid;"
        "window.location.replace('/font-report/'+encodeURIComponent(st.rid));"
        "}"
        "}).catch(function(){busy=false;});"
        "}"
        "setInterval(poll,700);setTimeout(poll,200);"
        "window.addEventListener('pagehide',function(){"
        "try{navigator.sendBeacon('/closed','');}catch(e){}"
        "});"
        "})();</script>"
    )
    idx = html_text.rfind("</body>")
    if idx >= 0:
        return html_text[:idx] + script + html_text[idx:]
    return html_text + script


class ReportHandler(BaseHTTPRequestHandler):
    server_version = "ManQianReport/1.0"

    def log_message(self, fmt, *args):
        pass

    def _send_bytes(self, status, data, content_type, cache="no-store", extra_headers=None):
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache)
            self.send_header("Connection", "close")
            set_cookie = getattr(self, "_set_cookie", "")
            if set_cookie:
                self.send_header("Set-Cookie", set_cookie)
                self._set_cookie = ""
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            if data:
                self.wfile.write(data)
        except Exception:
            pass

    def _send_text(self, status, text, content_type="text/html; charset=utf-8", cache="no-store"):
        self._send_bytes(status, text.encode("utf-8"), content_type, cache)

    def _send_json(self, status, obj):
        self._send_text(status, json.dumps(obj, ensure_ascii=False), "application/json; charset=utf-8", "no-store")

    def _request_tokens(self, query):
        """返回 (header_token, query_token, cookie_token)。"""
        header_tok = str(self.headers.get("X-MF-Token") or "").strip()
        query_tok = str((query.get("token") or [""])[0]).strip() if query else ""
        cookie_tok = ""
        raw_cookie = self.headers.get("Cookie") or ""
        if raw_cookie:
            try:
                c = SimpleCookie()
                c.load(raw_cookie)
                if "mf_token" in c:
                    cookie_tok = str(c["mf_token"].value or "").strip()
            except Exception:
                cookie_tok = ""
        return header_tok, query_tok, cookie_tok

    def _authorize(self, query):
        """校验令牌与 Origin；合法时按需种下 Cookie。失败时已写出响应并返回 False。"""
        header_tok, query_tok, cookie_tok = self._request_tokens(query)
        ok = token_ok(header_tok, TOKEN) or token_ok(query_tok, TOKEN) or token_ok(cookie_tok, TOKEN)
        if not ok:
            self._send_bytes(401, b"unauthorized", "text/plain; charset=utf-8")
            return False
        origin = self.headers.get("Origin") or ""
        if origin and not origin_allowed(origin, self.server.server_port):
            self._send_bytes(403, b"forbidden origin", "text/plain; charset=utf-8")
            return False
        if TOKEN and not token_ok(cookie_tok, TOKEN) and (token_ok(query_tok, TOKEN) or token_ok(header_tok, TOKEN)):
            self._set_cookie = "mf_token=%s; Path=/; SameSite=Strict; HttpOnly" % TOKEN
        return True

    def do_GET(self):
        try:
            parsed = urlparse(self.path)
            path = parsed.path or "/"
            query = parse_qs(parsed.query or "")
            if not self._authorize(query):
                return
            if path == "/health":
                now = time.time()
                with STATE_LOCK:
                    ever = STATE["ever_seen"]
                    last = STATE["last_seen"]
                    rid = STATE["rid"]
                    started = STATE["started"]
                    closed_at = STATE["closed_at"]
                self._send_json(200, {
                    "ok": True,
                    "service": "manqian-report",
                    "rid": rid,
                    "client_active": bool(ever and not closed_at and (now - last) < 2.2),
                    "ever_seen": bool(ever),
                    "age": round(now - started, 2),
                })
                return
            if path == "/select":
                rid = str((query.get("rid") or [""])[0]).strip()
                if not rid or core.load_report_from_disk(rid) is None:
                    self._send_json(404, {"ok": False, "error": "report not found"})
                    return
                now = time.time()
                with STATE_LOCK:
                    was_active = bool(STATE["ever_seen"] and not STATE["closed_at"] and (now - STATE["last_seen"]) < 2.2)
                    STATE["rid"] = rid
                    if not was_active:
                        # 当前没有正在查看报告的标签页：重置为首个客户端等待状态，
                        # 避免旧标签页刚关闭时进程在面板打开新标签页之前退出。
                        STATE["ever_seen"] = False
                        STATE["last_seen"] = 0.0
                        STATE["closed_at"] = 0.0
                        STATE["started"] = now
                self._send_json(200, {"ok": True, "rid": rid, "client_active": was_active})
                return
            if path == "/state":
                _touch_client()
                with STATE_LOCK:
                    rid = STATE["rid"]
                self._send_json(200, {"ok": True, "rid": rid})
                return
            if path.startswith("/font-report/"):
                rest = path[len("/font-report/"):]
                parts = rest.split("/")
                rid = parts[0] if parts else ""
                if len(parts) >= 2 and parts[1] == "input.jpg":
                    _touch_client()
                    try:
                        if not rid or not re.match(r"^[A-Za-z0-9_-]{4,64}$", rid):
                            self._send_bytes(404, b"", "text/plain")
                            return
                        jpg = os.path.join(core.font_reports_dir(), rid + ".jpg")
                        if not os.path.exists(jpg):
                            self._send_bytes(404, b"", "text/plain")
                            return
                        with open(jpg, "rb") as f:
                            data = f.read()
                        self._send_bytes(200, data, "image/jpeg", "private, max-age=1800")
                    except Exception:
                        self._send_bytes(404, b"", "text/plain")
                    return
                # 报告 HTML 页面
                _touch_client()
                rep = core.load_report_from_disk(rid)
                if rep is None:
                    html_text = core.render_font_report_missing_html(rid)
                    self._send_text(404, _inject_live_script(html_text, rid), "text/html; charset=utf-8", "no-store")
                    return
                try:
                    html_text = core.render_font_report_html(rep)
                    html_text = _inject_live_script(html_text, rid)
                    self._send_text(200, html_text, "text/html; charset=utf-8", "no-store")
                except Exception:
                    traceback.print_exc()
                    html_text = core.render_font_report_missing_html(rid)
                    self._send_text(500, _inject_live_script(html_text, rid), "text/html; charset=utf-8", "no-store")
                return
            if path.startswith("/font-sample/"):
                name = path[len("/font-sample/"):]
                try:
                    idx = int(str(name).split(".")[0])
                except Exception:
                    self._send_bytes(404, b"", "text/plain")
                    return
                p = core.demo_sample_path(idx)
                if not p:
                    self._send_bytes(404, b"", "text/plain")
                    return
                try:
                    with open(p, "rb") as f:
                        data = f.read()
                    self._send_bytes(200, data, "image/jpeg", "public, max-age=86400, immutable")
                except Exception:
                    self._send_bytes(404, b"", "text/plain")
                return
            if path == "/favicon.ico":
                self._send_bytes(204, b"", "image/x-icon")
                return
            self._send_bytes(404, b"not found", "text/plain")
        except Exception:
            traceback.print_exc()
            try:
                self._send_bytes(500, b"internal error", "text/plain")
            except Exception:
                pass

    def do_POST(self):
        try:
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except Exception:
                length = 0
            if length > 0:
                try:
                    self.rfile.read(min(length, 4096))
                except Exception:
                    pass
            parsed = urlparse(self.path)
            if not self._authorize(parse_qs(parsed.query or "")):
                return
            if parsed.path == "/closed":
                now = time.time()
                with STATE_LOCK:
                    if STATE["ever_seen"]:
                        STATE["closed_at"] = now
                        # 提前推进空闲计时，给刷新/切换报告留出 PAGEHIDE_GRACE_SEC 的重新连接宽限期
                        STATE["last_seen"] = min(STATE["last_seen"], now - (CLOSE_AFTER_IDLE_SEC - PAGEHIDE_GRACE_SEC))
                self._send_bytes(204, b"", "text/plain")
                return
            self._send_bytes(404, b"not found", "text/plain")
        except Exception:
            traceback.print_exc()
            try:
                self._send_bytes(500, b"internal error", "text/plain")
            except Exception:
                pass


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    global TOKEN, SERVICE_PORT
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("FONTAGS_REPORT_PORT") or 0))
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--rid", default="")
    parser.add_argument("--token", default="")
    args = parser.parse_args()
    explicit_token = bool((args.token or os.environ.get("FONTAGS_SERVICE_TOKEN") or "").strip())
    TOKEN = resolve_token(args.token)
    SERVICE_PORT = resolve_port(args.port)
    if not explicit_token:
        print("[漫嵌 Report] 未提供 --token，已生成本次访问令牌：" + TOKEN, flush=True)
    with STATE_LOCK:
        STATE["started"] = time.time()
        STATE["rid"] = str(args.rid or "").strip()
        STATE["ever_seen"] = False
        STATE["last_seen"] = 0.0
        STATE["closed_at"] = 0.0
    threading.Thread(target=_watchdog, daemon=True).start()
    httpd = ReusableThreadingHTTPServer((args.host, SERVICE_PORT), ReportHandler)
    print("[漫嵌 Report] 按需报告服务已监听 http://%s:%d（rid=%s）" % (args.host, SERVICE_PORT, STATE["rid"]), flush=True)
    try:
        httpd.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            httpd.server_close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
