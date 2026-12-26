"""Local Windows launcher only. No arbitrary executable, arguments or remote listener."""
from http.client import HTTPConnection, HTTPException as HTTPError
import json
from pathlib import Path
import subprocess
import sys
import threading
import time

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from .lan_host import addresses, private

PANEL_PORT = 62717
ROOT = Path(__file__).resolve().parents[1]
LOCK = threading.Lock()


class OpenRoom(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ip: str


def choices():
    try:
        return [str(ip) for ip in addresses() if private(ip)]
    except OSError:
        return []


def panel_running():
    conn = HTTPConnection("127.0.0.1", PANEL_PORT, timeout=.35)
    try:
        conn.request("GET", "/api/host/state")
        response = conn.getresponse()
        if response.status != 200:
            return False
        data = json.loads(response.read(262144))
        return isinstance(data, dict) and "stage" in data and "seats" in data and "url" in data
    except (OSError, HTTPError, ValueError):
        return False
    finally:
        conn.close()


def authorize(request):
    server = request.scope.get("server")
    if not server or server[0] != "127.0.0.1" or not request.client or request.client.host != "127.0.0.1":
        raise HTTPException(403, "只允许本机启动主持台")
    host = request.headers.get("host")
    if host not in (f"127.0.0.1:{server[1]}", f"localhost:{server[1]}"):
        raise HTTPException(403, "请从本机启动器进入")
    origin = request.headers.get("origin")
    if (origin or request.method == "POST") and origin != f"http://{host}":
        raise HTTPException(403, "请从本机游戏页面操作")


def launch(ip):
    if not (ROOT / "frontend/dist/host.html").is_file():
        raise HTTPException(409, "缺少主持页，请使用完整版本启动")
    try:
        process = subprocess.Popen(
            [sys.executable, "-X", "utf8", str(ROOT / "scripts/play_lan.py"),
             "--dedicated", "--host", ip, "--port", str(PANEL_PORT)],
            cwd=ROOT, creationflags=subprocess.CREATE_NEW_CONSOLE,
        )
    except OSError as exc:
        raise HTTPException(503, "打开主持窗口失败，请使用 Host-ARTINX-Soul.cmd") from exc
    for _ in range(80):
        if process.poll() is not None:
            raise HTTPException(409, "开房失败，请检查网卡和 62717 端口占用")
        if panel_running():
            return
        time.sleep(.15)
    raise HTTPException(503, "主持台尚未就绪，请查看主持窗口，稍后重新进入开房页")


def register(app, drive):
    @app.get("/api/local/hosting")
    def options(request: Request):
        authorize(request)
        return JSONResponse(dict(addresses=choices(), running=panel_running()), headers={"Cache-Control": "no-store"})

    @app.post("/api/local/hosting")
    def start(request: Request, data: OpenRoom):
        authorize(request)
        with LOCK:
            if drive.busy:
                raise HTTPException(409, "单人比赛仍在进行，请先结束本局")
            if data.ip not in choices():
                raise HTTPException(409, "局域网地址已变化，请重新进入开房页")
            if not panel_running():
                launch(data.ip)
            return {"running": True}
