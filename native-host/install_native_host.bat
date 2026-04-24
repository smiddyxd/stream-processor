@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_native_host.ps1" %*
pause
