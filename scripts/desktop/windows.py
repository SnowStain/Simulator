"""Build an unpacked Electron app from the verified Windows runtime and public assets."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import time
import uuid
import zipfile

import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = Path(__file__).resolve().parent
CACHE = ROOT / "build/desktop-team"
RUNTIME = CACHE / "electron-v42.11.14-win32-x64.zip"
EDITOR = ROOT / "build/setup-tools/node_modules/rcedit/bin/rcedit-x64.exe"


def build(dest, dist, engine, assemble):
    expected = "1724371bbd74040f27e2b88dd959361abbe2152f00027e72af1e7867b65c77ae"
    with RUNTIME.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != expected:
            raise ValueError("Electron runtime checksum mismatch")
    dest.mkdir(parents=True, exist_ok=False)
    with zipfile.ZipFile(RUNTIME) as archive:
        for entry in archive.infolist():
            if entry.filename != "resources/default_app.asar":
                archive.extract(entry, dest)
    app = dest / "resources/app"
    app.mkdir(parents=True)
    version = json.loads((ROOT / "package.json").read_text("utf8"))["version"]
    (app / "package.json").write_text(json.dumps(dict(name="artinx-soul",
        productName="ARTINX-Soul", version=version, main="main.cjs")), encoding="utf8")
    shared = ROOT / "scripts/online"
    for file in ("panel.cjs", "delta.cjs", "public.pem", "update.cjs"):
        shutil.copyfile(shared / file, app / file)
    shutil.copyfile(ROOT / "frontend/src/decision.mjs", app / "decision.mjs")
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    subprocess.run([compiler, "/nologo", "/target:winexe", "/codepage:65001",
                    "/out:" + str(app / "Apply.exe"), shared / "Apply.cs"], check=True)
    shutil.copyfile(SRC / "main.cjs", app / "main.cjs")
    shutil.copyfile(ROOT / "website/media/2711.webp", app / "2711.webp")
    with (app / "start.html").open("wb") as page:
        subprocess.run([shutil.which("bun"), "scripts/desktop/splash.tsx"],
                       cwd=ROOT, stdout=page, check=True)
    with pymupdf.open(dist / "favicon.svg") as doc:
        page = doc[0]
        pix = page.get_pixmap(matrix=pymupdf.Matrix(256/page.rect.width, 256/page.rect.height), alpha=True)
        icon = Image.frombytes("RGBa", (pix.width, pix.height), pix.samples).convert("RGBA")
        icon.save(app / "icon.png")
        icon.save(app / "app.ico")
    exe = dest / "ARTINX-Soul.exe"
    (dest / "electron.exe").rename(exe)
    subprocess.run([EDITOR, exe, "--set-icon", app / "app.ico", "--set-file-version", version,
                    "--set-product-version", version, "--set-version-string", "ProductName", "ARTINX-Soul",
                    "--set-version-string", "FileDescription", "ARTINX-Soul",
                    "--set-version-string", "OriginalFilename", exe.name], check=True)
    assemble(dist, engine, dest / "resources/game", desktop=True)
    shutil.copyfile(ROOT / "Play-ARTINX-Soul.cmd", dest / "Play-ARTINX-Soul.cmd")


def _play_directory(dest, dist, engine, assemble):
    if (dest / "ready").is_file():
        return dest
    temp = dest.with_name(dest.name + "-" + uuid.uuid4().hex)
    build(temp, dist, engine, assemble)
    (temp / "ready").touch()
    # A scanner can briefly hold files open without sharing deletion on Windows.
    # The completed app is relocatable, so even a lasting lock needn't block play.
    for delay in (0, 0.05, 0.1, 0.2, 0.4, 0.8):
        if delay:
            time.sleep(delay)
        try:
            temp.rename(dest)
            return dest
        except (PermissionError, FileExistsError):
            if (dest / "ready").is_file():
                # Another launcher finished first. Only discard our own copy.
                shutil.rmtree(temp, ignore_errors=True)
                return dest
    return temp


def play(dist, engine, assemble):
    # Cache only local development builds. Public packages always start from scratch.
    fingerprint = hashlib.sha256()
    for f in [Path(__file__), ROOT / "frontend/src/decision.mjs", SRC / "main.cjs", SRC / "start.html", SRC / "splash.tsx",
              ROOT / "website/media/2711.webp", ROOT / "scripts/package_full.py",
              ROOT / "package.json", ROOT / "build/play-inputs.json"]:
        fingerprint.update(f.read_bytes())
    for file in ("panel.cjs", "delta.cjs", "public.pem", "update.cjs", "Apply.cs"):
        fingerprint.update((ROOT / "scripts/online" / file).read_bytes())
    stamp = fingerprint.hexdigest()[:20]
    dest = _play_directory(ROOT / "build/electron-play" / stamp, dist, engine, assemble)
    env = os.environ.copy()
    env.pop("ELECTRON_RUN_AS_NODE", None)
    subprocess.Popen([dest / "ARTINX-Soul.exe"], cwd=dest, env=env,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
