# -*- coding: utf-8 -*-
"""本地服务通用安全 / 路径工具（仅使用标准库，避免给报告服务引入重依赖）。

提供：
- data_root() / allowed_roots() / is_allowed_path()：统一数据目录与接口文件路径白名单；
- resolve_port()：未指定端口时分配本机临时端口（解决固定端口冲突）；
- resolve_token() / token_ok() / origin_allowed() / add_auth_middleware()：本机服务访问令牌校验。
"""
import os
import hmac
import secrets
import socket
import tempfile


def data_root():
    """插件运行数据目录：优先 FONTAGS_DATA_DIR（面板传入 configDir，
    位于 <插件目录>/data），默认 <插件目录>/data（插件目录 = Extension 的上一级）。"""
    env = str(os.environ.get("FONTAGS_DATA_DIR") or "").strip()
    if env:
        return env
    here = os.path.dirname(os.path.abspath(__file__))   # Extension/model/ocr
    ext = os.path.dirname(here)                         # Extension/model
    if os.path.basename(ext).lower() == "model":
        ext = os.path.dirname(ext)                      # Extension
    root = os.path.dirname(ext) if os.path.basename(ext).lower() == "extension" else ext
    return os.path.join(root, "data")


def allowed_roots(extra=None):
    roots = [data_root(), tempfile.gettempdir()]
    if extra:
        for p in extra:
            if p:
                roots.append(p)
    out = []
    for r in roots:
        try:
            out.append(os.path.realpath(r))
        except Exception:
            pass
    return out


def is_allowed_path(path, extra_roots=None):
    """路径必须位于允许的根目录内（解析符号链接/.. 后判断），防止通过 HTTP 读取/覆盖任意文件。"""
    if not path or not isinstance(path, str):
        return False
    try:
        rp = os.path.realpath(path)
    except Exception:
        return False
    for root in allowed_roots(extra_roots):
        try:
            if os.path.commonpath([rp, root]) == root:
                return True
        except Exception:
            continue
    return False


def resolve_port(port):
    """端口 >0 直接使用；否则向系统申请一个 127.0.0.1 空闲端口。"""
    try:
        port = int(port)
    except Exception:
        port = 0
    if port > 0:
        return port
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])
    finally:
        try:
            s.close()
        except Exception:
            pass


def resolve_token(arg_token=""):
    """令牌来源：--token 参数 > FONTAGS_SERVICE_TOKEN 环境变量 > 自动生成随机令牌。"""
    tok = str(arg_token or os.environ.get("FONTAGS_SERVICE_TOKEN") or "").strip()
    if tok:
        return tok
    return secrets.token_hex(16)


def token_ok(got, expected):
    if not expected:
        return True
    if not got:
        return False
    try:
        return hmac.compare_digest(str(got), str(expected))
    except Exception:
        return False


def origin_allowed(origin, port):
    """面板 Node 请求不带 Origin；浏览器同源页面允许 http://127.0.0.1:port / localhost:port。"""
    if not origin:
        return True
    o = str(origin).strip().lower().rstrip("/")
    if port:
        allowed = {"http://127.0.0.1:%d" % int(port), "http://localhost:%d" % int(port)}
        return o in allowed
    return False


def add_auth_middleware(app, get_token, get_port=None):
    """FastAPI 统一鉴权：校验 X-MF-Token 请求头，并拒绝非本机同源的浏览器跨站请求。"""
    from fastapi.responses import JSONResponse

    @app.middleware("http")
    async def _mf_auth(request, call_next):
        token = get_token() if callable(get_token) else ""
        if token:
            got = request.headers.get("x-mf-token", "")
            if not token_ok(got, token):
                return JSONResponse({"ok": False, "error": "unauthorized"}, status_code=401)
            origin = request.headers.get("origin", "")
            if origin:
                port = get_port() if callable(get_port) else 0
                if not origin_allowed(origin, port):
                    return JSONResponse({"ok": False, "error": "forbidden origin"}, status_code=403)
        return await call_next(request)
