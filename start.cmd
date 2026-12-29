@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" goto missing
if not exist "build\s2.exe" goto missing
if not exist "models\s2-pro-q4_k_m.gguf" goto missing
echo Keep this window open. Press Ctrl+C to stop.
echo Dieses Fenster offen lassen. Zum Beenden Strg+C druecken.
".venv\Scripts\python.exe" -I -X utf8 server.py --open
if errorlevel 1 pause
exit /b
:missing
echo Please run install.cmd first. / Bitte zuerst install.cmd ausfuehren.
pause
exit /b 1
