#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if command -v powershell.exe >/dev/null 2>&1; then
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "./process_calls_launcher_gui.ps1"
elif command -v powershell >/dev/null 2>&1; then
  powershell -NoProfile -ExecutionPolicy Bypass -File "./process_calls_launcher_gui.ps1"
else
  echo "PowerShell was not found. Run process_calls.py directly:"
  echo "python process_calls.py exported_calls.json livestream.mp4 --out-dir processed_calls"
  read -r -p "Press Enter to close." _
fi
