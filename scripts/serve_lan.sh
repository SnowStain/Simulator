#!/bin/sh
# Run from a complete checkout or the Linux bundle with frontend/dist included.
set -eu
cd "$(dirname "$0")/.."
if [ "$#" -eq 0 ]; then
    if command -v ip >/dev/null 2>&1; then
        ip -brief -4 address show
    fi
    printf '请输入本机局域网 IPv4 地址（不含掩码）: '
    IFS= read -r address
    set -- --host "$address"
fi
if [ ! -f frontend/dist/index.html ]; then
    echo '缺少前端构建。请在完整项目运行 bun run build 或使用包含前端的联机部署包。' >&2
    exit 1
fi
cargo build --locked --release --jobs 1 --manifest-path simulation/Cargo.toml
exec uv run --locked python scripts/play_lan.py "$@"
