"""Run the single ARTINX-Soul player preview on loopback, preserving its replay directory."""
from pathlib import Path
from http.client import HTTPConnection
import json
import os
import sys
import threading
import time
import webbrowser

import uvicorn

root = Path(__file__).resolve().parents[1]
os.chdir(root)
sys.path.insert(0, str(root))
os.environ["RMUC_STRATEGY_UPDATES"] = "0"
from rmuc_arena.server import create_app

HOST, PORT = "127.0.0.1", 62716
URL = f"http://{HOST}:{PORT}/"


def ready():
    conn = HTTPConnection(HOST, PORT, timeout=1)
    try:
        conn.request("GET", "/")
        response = conn.getresponse()
        if response.status != 200 or response.read(65536) != (root / "frontend/dist/index.html").read_bytes():
            return False
        # A running older server also serves newly built files from disk.
        conn.request("GET", "/openapi.json")
        schema = conn.getresponse()
        return schema.status == 200 and "/api/commander" in json.load(schema)["paths"]
    except (OSError, ValueError, KeyError, TypeError):
        return False
    finally:
        conn.close()


def open_menu():
    for _ in range(100):
        if ready():
            webbrowser.open(URL)
            return
        time.sleep(.2)
    print(f"请检查启动日志，浏览器未自动打开。地址为 {URL}", flush=True)


if __name__ == "__main__":
    launch = "--open" in sys.argv
    if launch and ready():
        webbrowser.open(URL)
        sys.exit(0)
    data = root / ".arena_data"
    app = create_app("trusted-local", data / "submissions", data / "cup-data", test_mode=False)
    import socket
    with socket.socket() as listener:
        try:
            listener.bind((HOST, PORT))
        except OSError:
            listener.bind((HOST, 0))
        PORT = listener.getsockname()[1]
        URL = f"http://{HOST}:{PORT}/"
        print(f"ARTINX-Soul (A-SOUL)  {URL}", flush=True)
        if launch:
            threading.Thread(target=open_menu, daemon=True).start()
        config = uvicorn.Config(app, host=HOST, port=PORT, log_level="warning", ws_per_message_deflate=False)
        uvicorn.Server(config).run(sockets=[listener])
