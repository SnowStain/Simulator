@echo off
setlocal
cd /d "%~dp0"
title ARTINX-Soul LAN Host
echo Keep this window open while hosting. Press Ctrl+C to stop.
set "RMUC_SIM_BINARY=%CD%\simulation\target\release\rmuc-sim.exe"
set "CLIENT=frontend\dist"
if not exist "package.json" goto launch
set "RMUC_SIM_BINARY="
if exist "build\lan-engine\current.txt" goto client
if exist "build\lan-engine\release\rmuc-sim.exe" goto client
cargo build --locked --release --jobs 1 --manifest-path simulation\Cargo.toml --target-dir build\lan-engine
if errorlevel 1 goto failed
:client
if exist "frontend\dist\host.html" goto launch
call bun install --frozen-lockfile
if errorlevel 1 goto failed
call bun run build --outDir ../build/lan-client
if errorlevel 1 goto failed
set "CLIENT=build\lan-client"
:launch
uv run --locked python -X utf8 scripts\play_lan.py --dedicated --open --frontend-dir "%CLIENT%" %*
if not errorlevel 1 exit /b 0
:failed
pause
exit /b 1
