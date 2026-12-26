"""TLS-only room admission. Installed on the player listener, never grants a seat."""
import secrets
from urllib.parse import parse_qs

from starlette.requests import HTTPConnection, Request
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse


def login(failed=False):
    return HTMLResponse("""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ARTINX-Soul · 加入训练房间</title>
<style>
body{margin:0;min-height:100dvh;background:radial-gradient(ellipse at 30% 0%,#402580,#0f091f 65%);
display:grid;place-items:center;color:white;font:16px Roboto,"Source Han Sans SC","Microsoft YaHei",sans-serif}
form{background:#19132b;border-top:3px solid #784cf6;padding:36px;width:min(380px, 70vw)}
small{color:#c9bfe0;letter-spacing:2px}h1{font-size:26px}p{color:#ffb5ae}
input,button{box-sizing:border-box;width:100%;margin:12px 0;padding:14px 16px;font:inherit;color:white}
input{border:1px solid #c2abff66;background:#0f091f}button{cursor:pointer;background:linear-gradient(110deg,#6441db,#4f2baa);
border:0;border-left:4px solid #afff00;clip-path:polygon(0 0,100% 0,100% calc(100% - 15px),calc(100% - 15px) 100%,0 100%)}
:focus-visible{outline:2px solid #afff00}
</style><form method="post" action="/api/room/access"><small>ARTINX-SOUL　/　RMUC 2027</small>
<h1>加入训练房间</h1><label>房间口令<input name="code" type="password" autocomplete="off"
maxlength="64" required autofocus></label>""" + ('<p role="alert">房间口令不正确</p>' if failed else '') +
                        '<button>进入联机大厅</button></form></html>', status_code=403 if failed else 200,
                        headers={"Cache-Control": "no-store", "X-Frame-Options": "DENY",
                                 "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; "
                                                            "form-action 'self'; frame-ancestors 'none'"})


class RoomAccess:
    def __init__(self, app, host, code):
        self.app = app
        self.host = host
        self.code = code.encode()
        self.ticket = secrets.token_urlsafe(32).encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        conn = HTTPConnection(scope)
        headers = conn.headers
        ws = scope["type"] == "websocket"
        port = scope["server"][1]
        authority = self.host if port == 443 else f"{self.host}:{port}"
        cookie = f"__Host-artinx-{port}"
        change = ws or scope["method"] != "GET"
        if (scope["scheme"] in ("https", "wss") and headers.get("host") == authority and
                (not change or headers.get("origin") == f"https://{authority}")):
            if secrets.compare_digest(conn.cookies.get(cookie, "").encode(), self.ticket):
                return await self.app(scope, receive, send)
            if not ws:
                if scope["method"] == "GET" and scope["path"] == "/":
                    return await login()(scope, receive, send)
                size = headers.get("content-length", "")
                if (scope["method"] == "POST" and scope["path"] == "/api/room/access"
                        and headers.get("content-type") == "application/x-www-form-urlencoded"
                        and not headers.get("transfer-encoding") and len(size) <= 3
                        and size.isascii() and size.isdecimal() and 0 < int(size) <= 256):
                    body = await Request(scope, receive).body()
                    fields = parse_qs(body.decode("utf-8", "replace"))
                    codes = fields.get("code", [])
                    if len(codes) == 1 and secrets.compare_digest(codes[0].strip().encode(), self.code):
                        response = RedirectResponse("/", status_code=303, headers={"Cache-Control": "no-store"})
                        response.set_cookie(cookie, self.ticket.decode(), secure=True, httponly=True, samesite="strict")
                        return await response(scope, receive, send)
                    return await login(True)(scope, receive, send)
        if ws:
            return await send({"type": "websocket.close", "code": 1008})
        await JSONResponse({"detail": "请通过本房间的安全入口加入"}, status_code=403)(scope, receive, send)
