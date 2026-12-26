"""Passive ARTINX-Soul room discovery, confined to selected IPv4 interfaces."""
from ipaddress import IPv4Address
import logging
import re
import secrets
import socket
import struct
import threading
import time

from fastapi import Request
from fastapi.responses import JSONResponse

from .lan_host import private
from .local_hosting import authorize, choices

GROUP = "239.255.27.27"
PORT = 62718
PROTOCOL = "ARTINX-SOUL/1"
MAGIC = PROTOCOL.encode("ascii")
# Identifier, player TCP port, seats taken, capacity, state bits, public room instance.
PACKET = struct.Struct(f"!{len(MAGIC)}sHBBB8s")
LIFETIME = 3.5
IDLE = 6.
MAX_ROOMS = 64


def presence(lobby):
    with lobby.room.lock:
        if not lobby.room.busy:
            # With no players polling, a full lobby still needs to release abandoned seats.
            lobby.expire()
        return dict(game=PROTOCOL, instance=lobby.instance, used=len(lobby.members),
                    capacity=len(lobby.rules["slots"]) * 2, busy=bool(lobby.room.busy),
                    dedicated=lobby.dedicated)


def register_room(app, lobby):
    lobby.instance = secrets.token_hex(8)

    @app.get("/api/lan/room")
    def room(request: Request):
        # Only this player-count check is readable across origins. No credentials.
        headers = {"Cache-Control": "no-store", "Vary": "Origin"}
        origin = request.headers.get("origin", "")
        if re.fullmatch(r"http://(?:127[.]0[.]0[.]1|localhost)(?::[0-9]{1,5})?", origin):
            headers["Access-Control-Allow-Origin"] = origin
        return JSONResponse(presence(lobby), headers=headers)


def encode(info, port):
    flags = int(info["busy"]) | (int(info["dedicated"]) << 1)
    return PACKET.pack(MAGIC, port, info["used"], info["capacity"], flags, bytes.fromhex(info["instance"]))


def decode(packet, source, local):
    if len(packet) != PACKET.size or not packet.startswith(MAGIC):
        return None
    _, port, used, capacity, flags, instance = PACKET.unpack(packet)
    if not port or not 0 < capacity <= 10 or used > capacity or flags > 3:
        return None
    if not private(IPv4Address(source)) or (flags & 2 and source in local):
        return None
    # The sender cannot advertise a URL, hostname, path, token or redirect.
    return dict(ip=source, port=port, used=used, capacity=capacity, busy=bool(flags & 1),
                dedicated=bool(flags & 2), instance=instance.hex())


def publish(lobby, host, port, stop):
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
            sender.bind((host, 0))
            sender.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(host))
            sender.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
            while not stop.is_set():
                sender.sendto(encode(presence(lobby), port), (GROUP, PORT))
                stop.wait(1.)
    except OSError as error:
        logging.warning("房间公告不可用，玩家仍可输入地址加入。%s", error)


def advertise(stack, lobby, host, port):
    stop = threading.Event()
    worker = threading.Thread(target=publish, args=(lobby, host, port, stop), daemon=True)
    worker.start()
    stack.callback(worker.join, 1.)
    stack.callback(stop.set)


def receiver(local):
    stream = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        stream.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        stream.bind(("", PORT))
        stream.settimeout(.4)
        joined = False
        for ip in local:
            try:
                membership = socket.inet_aton(GROUP) + socket.inet_aton(ip)
                stream.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, membership)
                joined = True
            except OSError:
                continue
        if not joined:
            raise OSError("本机无可用的局域网网卡")
        return stream
    except OSError:
        stream.close()
        raise


class Directory:
    """Open the receiver on demand and release it when the launcher leaves the room picker."""
    def __init__(self):
        self.lock = threading.Lock()
        self.rooms = {}
        self.worker = None
        self.end = 0.
        self.retry = 0.

    def listen(self, stream, local):
        with stream:
            while time.monotonic() < self.end:
                try:
                    data, peer = stream.recvfrom(65535)
                except socket.timeout:
                    continue
                except OSError:
                    return
                room = decode(data, peer[0], local)
                if room:
                    with self.lock:
                        key = room["ip"], room["port"]
                        if len(self.rooms) < MAX_ROOMS or key in self.rooms:
                            self.rooms[key] = (time.monotonic(), room)

    def close(self):
        self.end = 0.
        if self.worker:
            self.worker.join(1.)

    def snapshot(self):
        with self.lock:
            now = time.monotonic()
            self.end = now + IDLE
            if not self.worker or not self.worker.is_alive():
                self.rooms.clear()
                if now >= self.retry:
                    local = choices()
                    try:
                        stream = receiver(local)
                    except OSError:
                        self.retry = now + 4.
                    else:
                        self.worker = threading.Thread(target=self.listen, args=(stream, local), daemon=True)
                        self.worker.start()
            self.rooms = {k: v for k, v in self.rooms.items() if now-v[0] < LIFETIME}
            return dict(available=bool(self.worker and self.worker.is_alive()),
                        rooms=[value[1] for value in self.rooms.values()])


def register_local(app):
    directory = Directory()

    @app.get("/api/local/rooms")
    def rooms(request: Request):
        authorize(request)
        return JSONResponse(directory.snapshot(), headers={"Cache-Control": "no-store"})

    return directory
