#!/usr/bin/env python3
"""Native messaging host for Livestream Call Processor.

Chrome launches this process through native messaging. It intentionally writes
only native-message frames to stdout; diagnostics should go to stderr.
"""

from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
from pathlib import Path


VIDEO_FORMAT = "299/bestvideo[ext=mp4][vcodec^=avc1][height<=1080][fps<=60]"
AUDIO_FORMAT = "140/bestaudio[ext=m4a][acodec^=mp4a]"


def read_message() -> dict | None:
    raw_length = sys.stdin.buffer.read(4)
    if not raw_length:
        return None
    length = struct.unpack("=I", raw_length)[0]
    data = sys.stdin.buffer.read(length)
    return json.loads(data.decode("utf-8"))


def send_message(obj: dict) -> None:
    data = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("=I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def default_download_dir() -> Path:
    path = Path.home() / "Downloads" / "YouTube" / "livestream_processor"
    path.mkdir(parents=True, exist_ok=True)
    return path


def clean_download_dir(value: str | None) -> Path:
    path = Path(value).expanduser() if value else default_download_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path


def choose_directory(initial_dir: str | None) -> None:
    start = clean_download_dir(initial_dir)
    selected_path = str(start).replace("'", "''")
    script = rf"""
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = "Choose livestream download folder"
$dialog.SelectedPath = '{selected_path}'
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{
  [Console]::Out.Write($dialog.SelectedPath)
}}
"""
    process = subprocess.run(
        ["powershell", "-NoProfile", "-STA", "-Command", script],
        capture_output=True,
        text=True,
        timeout=300,
    )
    if process.returncode != 0:
        raise RuntimeError(process.stderr.strip() or "Folder picker failed.")
    selected = process.stdout.strip()
    if selected:
        send_message({"status": "complete", "directory": selected})
    else:
        send_message({"status": "cancelled"})


def yt_dlp_command(url: str, download_dir: Path, video_id: str, kind: str) -> list[str]:
    if kind == "video":
        fmt = VIDEO_FORMAT
        template = download_dir / "%(id)s_video.%(ext)s"
    elif kind == "audio":
        fmt = AUDIO_FORMAT
        template = download_dir / "%(id)s_audio.%(ext)s"
    else:
        raise ValueError(f"Unknown download kind: {kind}")

    return [
        "yt-dlp",
        "--newline",
        "--no-playlist",
        "--no-warnings",
        "--restrict-filenames",
        "-f",
        fmt,
        "-o",
        str(template),
        url,
    ]


def find_downloaded_file(download_dir: Path, video_id: str, suffix: str) -> str:
    matches = sorted(download_dir.glob(f"{video_id}_{suffix}.*"), key=lambda path: path.stat().st_mtime, reverse=True)
    return str(matches[0]) if matches else ""


def run_download_command(command: list[str], phase: str) -> None:
    send_message({"status": "progress", "phase": phase, "message": " ".join(command)})
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    assert process.stdout is not None
    for line in process.stdout:
        text = line.strip()
        if text:
            send_message({"status": "progress", "phase": phase, "message": text[-900:]})
    return_code = process.wait()
    if return_code != 0:
        raise subprocess.CalledProcessError(return_code, command)


def download_livestream(message: dict) -> None:
    if shutil.which("yt-dlp") is None:
        raise FileNotFoundError("yt-dlp was not found on PATH. Install it with: pip install yt-dlp")

    url = str(message.get("url") or "")
    video_id = str(message.get("videoId") or "").strip()
    if not url:
        raise ValueError("No YouTube URL was provided.")
    if not video_id:
        raise ValueError("No YouTube video ID was provided.")

    download_dir = clean_download_dir(message.get("downloadDir"))
    send_message(
        {
            "status": "progress",
            "phase": "start",
            "message": f"Downloading 1080p H.264 video and AAC audio to {download_dir}",
            "downloadDir": str(download_dir),
            "formats": {"video": VIDEO_FORMAT, "audio": AUDIO_FORMAT},
        }
    )

    run_download_command(yt_dlp_command(url, download_dir, video_id, "video"), "video")
    video_path = find_downloaded_file(download_dir, video_id, "video")
    send_message({"status": "progress", "phase": "video", "message": f"Video complete: {video_path}"})

    run_download_command(yt_dlp_command(url, download_dir, video_id, "audio"), "audio")
    audio_path = find_downloaded_file(download_dir, video_id, "audio")
    send_message({"status": "progress", "phase": "audio", "message": f"Audio complete: {audio_path}"})

    send_message(
        {
            "status": "complete",
            "message": "Download complete.",
            "downloadDir": str(download_dir),
            "videoPath": video_path,
            "audioPath": audio_path,
            "formats": {"video": VIDEO_FORMAT, "audio": AUDIO_FORMAT},
        }
    )


def main() -> None:
    message = read_message()
    if not message:
        return

    try:
        action = message.get("action")
        if action == "chooseDownloadDir":
            choose_directory(message.get("initialDir"))
        elif action == "downloadLivestream1080pSplit":
            download_livestream(message)
        elif action == "ping":
            send_message({"status": "complete", "message": "Native host is installed.", "defaultDir": str(default_download_dir())})
        else:
            raise ValueError(f"Unknown native host action: {action}")
    except subprocess.CalledProcessError as error:
        send_message({"status": "error", "message": f"Command failed with exit code {error.returncode}: {' '.join(error.cmd)}"})
    except Exception as error:
        send_message({"status": "error", "message": str(error)})


if __name__ == "__main__":
    main()
