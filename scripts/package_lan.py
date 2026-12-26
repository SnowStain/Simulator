"""Package the verified browser, server sources and bundled controllers."""
import argparse
from pathlib import Path
import tarfile
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]


def files():
    for item in (
        "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md", "docs/LAN.md", "docs/RULES_2027_IMPLEMENTATION.md",
        "docs/LAN_NETLAB.md", "docs/LAN_NETLAB_RESULTS.json", "docs/LAN_PACKAGE_CHECK.json",
        "docs/WORKLOG.md", "docs/ARTINX_VIS.md", "docs/menu.png", "docs/ready.png",
        "pyproject.toml", "uv.lock", "bun.lock", "simulation/Cargo.toml", "simulation/Cargo.lock",
        "scripts/play_lan.py", "scripts/serve_lan.sh", "scripts/play_local.py",
        "tests/test_player_intel.py", "tests/test_lan_discovery.py", "tests/test_local_hosting.py", "tests/test_referee_training.py",
        "tests/__init__.py", "tests/test_driving.py", "tests/test_lan.py", "tests/test_lan_host.py",
    ):
        yield root / item
    for pattern in (
        "rmuc_arena/*.py", "simulation/src/**/*.rs", "config/*.json", "examples/*/manifest.json",
        "examples/*/strategy.py", "examples/*/profile.json", "examples/*/showcase.json",
    ):
        for path in sorted(root.glob(pattern)):
            if path.is_file() and "-custom." not in path.name:
                yield path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=root / "frontend/dist")
    parser.add_argument("--windows-exe", type=Path, help="Also build a Windows host zip with this rmuc-sim.exe")
    args = parser.parse_args()
    dist = args.dist.resolve()
    if not all((dist / f).is_file() for f in ("index.html", "host.html")) or not any(
            b"/api/lan/" in p.read_bytes() for p in dist.rglob("*.js")):
        raise SystemExit("Run bun run build with the LAN client first")
    entries = {p.relative_to(root).as_posix(): p for p in files()}
    for path in sorted(dist.rglob("*")):
        if path.is_file() and "-custom." not in path.name:
            entries["frontend/dist/" + path.relative_to(dist).as_posix()] = path
    for path in entries.values():
        if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(root):
            raise ValueError(f"Missing or external file: {path}")
    output = root / "build/ARTINX-Soul-LAN.tar.gz"
    output.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        pending = Path(temp) / output.name
        with tarfile.open(pending, "w:gz", compresslevel=2) as archive:
            for name, path in entries.items():
                archive.add(path, arcname="ARTINX-Soul-LAN/" + name, recursive=False)
        pending.replace(output)
        print(output, flush=True)
        if args.windows_exe:
            output = root / "build/ARTINX-Soul-Host-Windows.zip"
            pending = Path(temp) / output.name
            entries["Play-ARTINX-Soul.cmd"] = root / "Play-ARTINX-Soul.cmd"
            entries["Host-ARTINX-Soul.cmd"] = root / "Host-ARTINX-Soul.cmd"
            entries["simulation/target/release/rmuc-sim.exe"] = args.windows_exe
            with zipfile.ZipFile(pending, "w", zipfile.ZIP_DEFLATED, compresslevel=2) as archive:
                for name, path in entries.items():
                    archive.write(path, arcname="ARTINX-Soul-Host/" + name)
            pending.replace(output)
            print(output)


if __name__ == "__main__":
    main()
