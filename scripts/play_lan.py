"""Serve one ARTINX-Soul match and the browser client on a selected LAN address."""
from contextlib import ExitStack
from http.client import HTTPConnection, HTTPSConnection
import secrets
import argparse
from ipaddress import IPv4Address
import os
from pathlib import Path
import socket
import sys
import threading
import time
import webbrowser

import uvicorn

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
os.environ["RMUC_STRATEGY_UPDATES"] = "0"
from rmuc_arena.server import create_app
from rmuc_arena.engine import binary_path
from rmuc_arena.lan_host import addresses, private


def choose_host(parser):
    choices = [ip for ip in addresses() if private(ip)]
    if not choices:
        parser.error("未找到局域网 IPv4 地址，请检查网络连接或通过 --host 指定本机地址")
    if len(choices) == 1:
        return choices[0]
    for i, ip in enumerate(choices, 1):
        print(f"{i}. {ip}")
    while True:
        index = input("选择与玩家处于同一局域网的网卡编号：").strip()
        if index in {str(n) for n in range(1, len(choices)+1)}:
            return choices[int(index)-1]


def open_panel(port, scheme):
    client = HTTPSConnection if scheme == "https" else HTTPConnection
    for _ in range(80):
        connection = client("127.0.0.1", port, timeout=1)
        try:
            connection.request("GET", "/api/host/state")
            response = connection.getresponse()
            if response.status == 200 and response.getheader("content-type") == "application/json":
                webbrowser.open(f"{scheme}://127.0.0.1:{port}/")
                return
        except OSError:
            pass
        finally:
            connection.close()
        time.sleep(.15)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=IPv4Address, help="Local private IPv4 address of the server")
    parser.add_argument("--no-discovery", action="store_true", help="Do not announce the room on the LAN")
    parser.add_argument("--dedicated", action="store_true", help="Reserve this computer for room management")
    parser.add_argument("--open", action="store_true", help="Open the local host panel")
    parser.add_argument("--port", type=int)
    parser.add_argument("--tls-cert", type=Path, help="TLS certificate chain for a private training room")
    parser.add_argument("--tls-key", type=Path, help="TLS private key (kept outside the project)")
    parser.add_argument("--frontend-dir", type=Path, default=root / "frontend/dist")
    parser.add_argument("--data-dir", type=Path, default=root / ".arena_data" / "lan")
    args = parser.parse_args()
    if bool(args.tls_cert) != bool(args.tls_key):
        parser.error("TLS 证书和私钥需同时提供")
    tls = {}
    if args.tls_cert:
        if not args.tls_key.is_file() or not args.tls_cert.is_file():
            parser.error("找不到 TLS 证书或私钥")
        tls = dict(ssl_certfile=args.tls_cert.resolve(), ssl_keyfile=args.tls_key.resolve())
    scheme = "https" if tls else "http"
    code = secrets.token_urlsafe(18) if tls else None
    if args.host is None:
        if not args.dedicated:
            parser.error("Provide the local IPv4 address with --host")
        args.host = choose_host(parser)
    if args.port is None:
        args.port = 62717 if args.dedicated else 62716
    if args.dedicated and args.host == IPv4Address("127.0.0.1"):
        parser.error("主持控制台独占 127.0.0.1，请给玩家端指定另一个本机地址")
    if not args.host.is_loopback and not private(args.host):
        parser.error("--host must be a private LAN or loopback IPv4 address")
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    assets = args.frontend_dir.resolve()
    if not (assets / "index.html").is_file() or args.dedicated and not (assets / "host.html").is_file():
        parser.error("Build the browser client first with bun run setup")
    data = args.data_dir.resolve()
    os.chdir(root)
    os.environ["RMUC_SIM_BINARY"] = str(binary_path().resolve())
    host = str(args.host)
    with ExitStack() as stack:
        sockets = []
        for ip in ([host, "127.0.0.1"] if args.dedicated else [host]):
            listener = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
            try:
                listener.bind((ip, args.port))
            except OSError as exc:
                parser.error(f"无法监听 {ip}:{args.port}，请检查本机地址及端口占用。{exc}")
            sockets.append(listener)
        app = create_app("trusted-local", data / "submissions", data / "cup-data",
                         workspace_registry=data / "workspaces.json", lan_host=host,
                         dedicated_host=args.dedicated, frontend_dir=assets, room_code=code)
        if not args.no_discovery and not tls and private(args.host):
            from rmuc_arena.discovery import advertise
            advertise(stack, app.state.drive.lobby, host, args.port)
        print(f"ARTINX-Soul LAN  {scheme}://{host}:{args.port}/  |  {data}", flush=True)
        if code:
            print(f"本次训练房间口令  {code}", flush=True)
        if args.dedicated:
            print(f"本机主持页  {scheme}://127.0.0.1:{args.port}/", flush=True)
            if args.open:
                threading.Thread(target=open_panel, args=(args.port, scheme), daemon=True).start()
        config = uvicorn.Config(app, host=host, port=args.port, workers=1, proxy_headers=False, access_log=False,
                                ws_max_size=16384, ws_per_message_deflate=True, ws_ping_interval=10, ws_ping_timeout=10,
                                **tls)
        uvicorn.Server(config).run(sockets=sockets)


if __name__ == "__main__":
    main()
