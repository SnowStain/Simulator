@echo off
setlocal
cd /d "%~dp0"
title ARTINX-Soul (A-SOUL)
echo Keep this window open while playing. Press Ctrl+C to stop.
if not exist "package.json" goto packaged
if not exist "frontend\dist\index.html" goto setup
if not exist "simulation\target\release\rmuc-sim.exe" if not exist "build\lan-engine\release\rmuc-sim.exe" if not exist "build\lan-engine\current.txt" goto setup
if exist ".venv\Scripts\python.exe" goto launch
:setup
call bun run setup
if errorlevel 1 goto failed
:launch
".venv\Scripts\python.exe" -X utf8 scripts\play_local.py --open
if not errorlevel 1 exit /b 0
goto failed
:packaged
uv run --locked python -X utf8 scripts\play_local.py --open
if not errorlevel 1 exit /b 0
:failed
pause
exit /b 1
