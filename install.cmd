@echo off
setlocal
cd /d "%~dp0"
where py.exe >nul 2>nul
if errorlevel 1 (
    python -I -X utf8 install_windows.py %*
) else (
    py -3 -I -X utf8 install_windows.py %*
)
if errorlevel 1 (
    echo Setup failed. See the error above. / Installation fehlgeschlagen.
    if not defined CI pause
    exit /b 1
)
echo Setup complete. Run start.cmd / Fertig. Starte start.cmd
if not defined CI pause
