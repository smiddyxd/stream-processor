"""
Native messaging host for YouTube Downloader Chrome extension.
Chrome launches this script automatically when the extension needs it.
It receives a JSON message, runs yt-dlp, and sends back status.
"""

import json
import struct
import subprocess
import sys
import os


def read_message():
    """Read a native messaging message from stdin."""
    raw_length = sys.stdin.buffer.read(4)
    if not raw_length:
        return None
    length = struct.unpack("=I", raw_length)[0]
    data = sys.stdin.buffer.read(length)
    return json.loads(data.decode("utf-8"))


def send_message(obj):
    """Send a native messaging message to stdout."""
    data = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("=I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def get_download_dir():
    """Get or create the download directory."""
    download_dir = os.path.join(os.path.expanduser("~"), "Downloads", "YouTube")
    os.makedirs(download_dir, exist_ok=True)
    return download_dir


def get_cookies_path():
    """Return cookies.txt path if it exists next to the extension root."""
    host_dir = os.path.dirname(os.path.abspath(__file__))
    path = os.path.join(host_dir, "..", "cookies.txt")
    return path if os.path.isfile(path) else None


def build_command(url, quality, playlist):
    """Build the yt-dlp command based on quality selection."""
    download_dir = get_download_dir()
    output_template = os.path.join(download_dir, "%(title)s.%(ext)s")

    cmd = ["yt-dlp"]

    cookies = get_cookies_path()
    if cookies:
        cmd += ["--cookies", cookies]

    if quality == "audio":
        cmd += [
            "--extractor-args", "youtube:player_client=android",
            "--extract-audio", "--audio-format", "mp3",
        ]
    elif quality == "1080p":
        cmd += [
            "-f", "bestvideo[height<=1080]+bestaudio/best[height<=1080]",
            "--merge-output-format", "mp4",
        ]
    elif quality == "360p":
        cmd += [
            "-f", "bestvideo[height<=360]+bestaudio/best[height<=360]",
            "--merge-output-format", "mp4",
        ]

    if not playlist:
        cmd += ["--no-playlist"]

    if playlist:
        output_template = os.path.join(
            download_dir, "%(playlist_title)s", "%(title)s.%(ext)s"
        )

    cmd += ["-o", output_template, url]
    return cmd


def main():
    message = read_message()
    if not message:
        return

    url = message.get("url", "")
    quality = message.get("quality", "audio")
    playlist = message.get("playlist", False)

    try:
        cmd = build_command(url, quality, playlist)

        process = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=1800,  # 30 min timeout
        )

        if process.returncode == 0:
            # Try to extract filename from yt-dlp output
            filename = ""
            for line in process.stdout.splitlines():
                if "[download] Destination:" in line:
                    filename = line.split("Destination:")[-1].strip()
                    filename = os.path.basename(filename)
                elif "has already been downloaded" in line:
                    filename = "already downloaded"

            send_message({"status": "complete", "filename": filename or "done"})
        else:
            error = process.stderr.strip().split("\n")[-1] if process.stderr else "unknown error"
            send_message({"status": "error", "message": error})

    except subprocess.TimeoutExpired:
        send_message({"status": "error", "message": "Download timed out (30 min)"})
    except FileNotFoundError:
        send_message({
            "status": "error",
            "message": "yt-dlp not found. Install it: pip install yt-dlp",
        })
    except Exception as e:
        send_message({"status": "error", "message": str(e)})


if __name__ == "__main__":
    main()
