#!/usr/bin/env python3
"""Process selected livestream calls exported by the browser extension.

For each selected call this script:
1. cuts a call-range work clip from the full livestream with ffmpeg,
2. writes the call transcript excerpt,
3. creates Resolve-friendly video-only MP4 and separate audio,
4. runs auto-editor to produce FCPXML,
5. converts that FCPXML to simple FCP7/xmeml via convert_autoeditor_fcpxml.py,
6. maps exported search hits into the edited auto-editor timeline.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shlex
import shutil
import subprocess
import time
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any
import xml.etree.ElementTree as ET

from convert_autoeditor_fcpxml import (
    build_xmeml,
    collect_autoeditor_clips as collect_autoeditor_clips_for_xml,
    convert as convert_fcpxml,
    fps_rate,
    local_name,
    parse_fcpx_time,
    parse_fps,
    path_to_url,
    seconds_to_frames,
    write_pretty_xml,
)


@dataclass
class CallPaths:
    directory: Path
    analysis_media: Path
    work_video: Path
    resolve_video: Path
    resolve_audio: Path
    transcript: Path
    fcpxml: Path
    xmeml: Path
    metadata: Path
    hits_json: Path
    hits_csv: Path
    hits_txt: Path


def safe_slug(value: object, fallback: str) -> str:
    text = str(value or fallback).strip()
    text = re.sub(r"[^A-Za-z0-9._-]+", "_", text)
    text = re.sub(r"_+", "_", text).strip("._-")
    return (text or fallback)[:80]


def seconds_value(value: object, default: float = 0.0) -> float:
    try:
      return float(value)
    except (TypeError, ValueError):
      return default


def fraction_seconds(value: object) -> Fraction:
    return Fraction(str(seconds_value(value)))


def quote_command(args: list[str]) -> str:
    return subprocess.list2cmdline([str(arg) for arg in args])


def log(message: str = "") -> None:
    print(message, flush=True)


def format_elapsed(seconds: float) -> str:
    seconds = max(0, int(seconds))
    hours, remainder = divmod(seconds, 3600)
    minutes, seconds = divmod(remainder, 60)
    if hours:
        return f"{hours:d}:{minutes:02d}:{seconds:02d}"
    return f"{minutes:d}:{seconds:02d}"


def format_size(size: int) -> str:
    value = float(size)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if value < 1024 or unit == "TB":
            if unit == "B":
                return f"{int(value)} {unit}"
            return f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} TB"


def command_output_path(args: list[str]) -> Path | None:
    if not args:
        return None
    candidate = str(args[-1])
    if not candidate or candidate.startswith("-") or candidate.startswith("pipe:"):
        return None
    return Path(candidate)


def done_marker_path(path: Path) -> Path:
    return path.with_name(f"{path.name}.done")


def mark_generated(path: Path | None) -> None:
    if not path:
        return
    marker = done_marker_path(path)
    marker.write_text("ok\n", encoding="utf-8")


def is_ffmpeg_command(args: list[str]) -> bool:
    if not args:
        return False
    return Path(str(args[0])).name.lower() in {"ffmpeg", "ffmpeg.exe"}


def with_ffmpeg_progress(args: list[str]) -> list[str]:
    if any(arg == "-progress" for arg in args):
        return args
    insert_at = 1
    if len(args) > 1 and args[1] == "-y":
        insert_at = 2
    return [*args[:insert_at], "-progress", "pipe:1", "-nostats", *args[insert_at:]]


def arg_value(args: list[str], name: str) -> str | None:
    try:
        index = args.index(name)
    except ValueError:
        return None
    if index + 1 >= len(args):
        return None
    return str(args[index + 1])


def parse_duration_text(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return float(value)
    except ValueError:
        parts = value.split(":")
        if len(parts) != 3:
            return None
        try:
            hours = float(parts[0])
            minutes = float(parts[1])
            seconds = float(parts[2])
        except ValueError:
            return None
        return hours * 3600 + minutes * 60 + seconds


def parse_ffmpeg_time(progress: dict[str, str]) -> float | None:
    for key in ("out_time_us", "out_time_ms"):
        value = progress.get(key)
        if value and value != "N/A":
            try:
                return int(value) / 1_000_000
            except ValueError:
                pass
    return parse_duration_text(progress.get("out_time"))


FFMPEG_PROGRESS_KEYS = {
    "bitrate",
    "continue",
    "drop_frames",
    "dup_frames",
    "fps",
    "frame",
    "out_time",
    "out_time_ms",
    "out_time_us",
    "progress",
    "speed",
    "stream_0_0_q",
    "total_size",
}


def ffmpeg_progress_message(
    progress: dict[str, str],
    started_at: float,
    output_path: Path | None,
    expected_duration: float | None,
) -> str:
    processed = parse_ffmpeg_time(progress)
    parts = ["ffmpeg progress"]
    if processed is not None and expected_duration and expected_duration > 0:
        percent = min(999.9, max(0.0, processed / expected_duration * 100))
        parts.append(f"encoded {format_elapsed(processed)} / {format_elapsed(expected_duration)} ({percent:.1f}%)")
    elif processed is not None:
        parts.append(f"processed {format_elapsed(processed)}")
    if progress.get("frame"):
        parts.append(f"frame {progress['frame']}")
    if progress.get("speed"):
        parts.append(f"speed {progress['speed']}")
    parts.append(f"elapsed {format_elapsed(time.monotonic() - started_at)}")
    if output_path and output_path.exists():
        parts.append(f"output {format_size(output_path.stat().st_size)}")
    return " | ".join(parts)


def progress_line(args: list[str], started_at: float, output_path: Path | None) -> str:
    label = Path(str(args[0])).name if args else "process"
    parts = [f"still running: {label}", f"elapsed {format_elapsed(time.monotonic() - started_at)}"]
    if output_path:
        if output_path.exists():
            parts.append(f"output {format_size(output_path.stat().st_size)}")
        else:
            parts.append("output not created yet")
    return " | ".join(parts)


def run_ffmpeg_command(
    args: list[str],
    *,
    progress_interval: float,
    output_path: Path | None,
    expected_duration: float | None,
) -> None:
    started_at = time.monotonic()
    progress_args = with_ffmpeg_progress(args)
    expected_duration = expected_duration or parse_duration_text(arg_value(args, "-t"))
    process = subprocess.Popen(
        progress_args,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    progress: dict[str, str] = {}
    last_progress_at = started_at
    assert process.stdout is not None
    for line in process.stdout:
        text = line.strip()
        if not text:
            continue
        if "=" in text:
            key, value = text.split("=", 1)
            if key in FFMPEG_PROGRESS_KEYS:
                progress[key] = value
                now = time.monotonic()
                if progress_interval > 0 and now - last_progress_at >= progress_interval:
                    log(ffmpeg_progress_message(progress, started_at, output_path, expected_duration))
                    last_progress_at = now
                continue
        log(text)
    return_code = process.wait()
    if return_code != 0:
        raise subprocess.CalledProcessError(return_code, args)
    if progress:
        log(ffmpeg_progress_message(progress, started_at, output_path, expected_duration))
    mark_generated(output_path)
    log(f"done: {args[0]} ({format_elapsed(time.monotonic() - started_at)})")


def run_command(
    args: list[str],
    *,
    dry_run: bool = False,
    progress_interval: float = 15.0,
    expected_duration: float | None = None,
) -> None:
    printable = quote_command(args)
    log(printable)
    if dry_run:
        return
    output_path = command_output_path(args)
    if is_ffmpeg_command(args):
        run_ffmpeg_command(
            args,
            progress_interval=progress_interval,
            output_path=output_path,
            expected_duration=expected_duration,
        )
        return
    started_at = time.monotonic()
    process = subprocess.Popen(args)
    last_progress_at = started_at
    while True:
        return_code = process.poll()
        now = time.monotonic()
        if return_code is not None:
            break
        if progress_interval > 0 and now - last_progress_at >= progress_interval:
            log(progress_line(args, started_at, output_path))
            last_progress_at = now
        time.sleep(0.5)
    if return_code != 0:
        raise subprocess.CalledProcessError(return_code, args)
    mark_generated(output_path)
    log(f"done: {args[0]} ({format_elapsed(time.monotonic() - started_at)})")


def require_tool(name: str) -> None:
    if shutil.which(name) is None:
        raise FileNotFoundError(f"Required command not found on PATH: {name}")


def media_mode(args: argparse.Namespace) -> str:
    configured = getattr(args, "media_mode", "auto")
    if configured != "auto":
        return configured
    if getattr(args, "source_audio", None):
        return "full-source"
    return "transcode"


def full_source_mode(args: argparse.Namespace) -> bool:
    return media_mode(args) == "full-source"


def split_source_mode(args: argparse.Namespace) -> bool:
    return media_mode(args) == "split-copy"


def transcode_mode(args: argparse.Namespace) -> bool:
    return media_mode(args) == "transcode"


def media_mode_label(args: argparse.Namespace) -> str:
    return {
        "full-source": "auto-editor cuts, XML references full source media",
        "split-copy": "split source stream-copy clips",
        "transcode": "single source transcode clips",
    }.get(media_mode(args), media_mode(args))


def run_ffprobe_value(ffprobe_bin: str, path: Path, stream: str, entries: str) -> str:
    result = subprocess.run(
        [
            ffprobe_bin,
            "-v",
            "error",
            "-select_streams",
            stream,
            "-show_entries",
            entries,
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip().splitlines()[0].strip()


def probe_audio_sample_rate(path: Path, ffprobe_bin: str) -> str:
    try:
        value = run_ffprobe_value(ffprobe_bin, path, "a:0", "stream=sample_rate")
        if value.isdigit() and int(value) > 0:
            return value
    except Exception as error:
        log(f"warning: could not probe audio sample rate for {path}: {error}")
    return "48000"


def probe_audio_channels(path: Path, ffprobe_bin: str) -> str:
    try:
        value = run_ffprobe_value(ffprobe_bin, path, "a:0", "stream=channels")
        if value.isdigit() and int(value) > 0:
            return value
    except Exception as error:
        log(f"warning: could not probe audio channels for {path}: {error}")
    return "2"


def probe_video_dimensions(path: Path, ffprobe_bin: str) -> tuple[str, str]:
    try:
        result = subprocess.run(
            [
                ffprobe_bin,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        data = json.loads(result.stdout)
        stream = (data.get("streams") or [{}])[0]
        width = str(stream.get("width") or "")
        height = str(stream.get("height") or "")
        return width, height
    except Exception as error:
        log(f"warning: could not probe video dimensions for {path}: {error}")
    return "", ""


def probe_duration_frames(path: Path, ffprobe_bin: str, fps: Fraction) -> str:
    try:
        value = run_ffprobe_value(ffprobe_bin, path, "v:0", "format=duration")
    except Exception:
        try:
            value = run_ffprobe_value(ffprobe_bin, path, "a:0", "format=duration")
        except Exception as error:
            log(f"warning: could not probe duration for {path}: {error}")
            return ""
    try:
        return str(seconds_to_frames(Fraction(value), fps))
    except Exception as error:
        log(f"warning: could not convert duration for {path}: {error}")
    return ""


def windows_short_path(path: Path) -> Path:
    if os.name != "nt":
        return path

    try:
        import ctypes
        from ctypes import wintypes
    except ImportError:
        return path

    resolved = str(path.resolve(strict=False))
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    get_short = kernel32.GetShortPathNameW
    get_short.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD]
    get_short.restype = wintypes.DWORD

    needed = get_short(resolved, None, 0)
    if needed == 0:
        return path

    buffer = ctypes.create_unicode_buffer(needed)
    written = get_short(resolved, buffer, needed)
    if written == 0:
        return path
    return Path(buffer.value)


def local_path_url_preserve(path: Path) -> str:
    text = str(path).replace("\\", "/")
    if re.match(r"^[A-Za-z]:", text):
        text = f"/{text}"
    return f"file://localhost{text}"


def resolve_reference_url(path: Path, mode: str) -> str:
    if mode == "normal":
        return path_to_url(str(path))
    if mode == "short" or (mode == "auto" and os.name == "nt"):
        return local_path_url_preserve(windows_short_path(path))
    return path_to_url(str(path))


def frame_rate_filter_value(fps: Fraction) -> str:
    return str(fps.numerator) if fps.denominator == 1 else f"{fps.numerator}/{fps.denominator}"


def frames_to_timecode(frame: int, fps: Fraction) -> str:
    timebase_text, _ntsc = fps_rate(fps)
    timebase = max(1, int(timebase_text))
    hours = frame // (timebase * 3600)
    frame %= timebase * 3600
    minutes = frame // (timebase * 60)
    frame %= timebase * 60
    seconds = frame // timebase
    frames = frame % timebase
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}:{frames:02d}"


def load_export(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    calls = data.get("selectedCalls")
    if not isinstance(calls, list) or not calls:
        raise ValueError("Export JSON does not contain any selectedCalls.")
    return data


def call_paths(out_dir: Path, index: int, call: dict[str, Any], audio_ext: str = "mp3") -> CallPaths:
    label = safe_slug(call.get("label") or call.get("id"), f"call_{index:03d}")
    directory = out_dir / f"{index:03d}_{label}"
    clean_audio_ext = safe_slug(audio_ext.lstrip("."), "mp3")
    return CallPaths(
        directory=directory,
        analysis_media=directory / f"{index:03d}_{label}_autoeditor_source.{clean_audio_ext}",
        work_video=directory / f"{index:03d}_{label}_work.mp4",
        resolve_video=directory / f"{index:03d}_{label}_resolve_source.mp4",
        resolve_audio=directory / f"{index:03d}_{label}_resolve_source.{clean_audio_ext}",
        transcript=directory / f"{index:03d}_{label}_transcript.txt",
        fcpxml=directory / f"{index:03d}_{label}_ALTERED.fcpxml",
        xmeml=directory / f"{index:03d}_{label}_resolve.xml",
        metadata=directory / f"{index:03d}_{label}_metadata.json",
        hits_json=directory / f"{index:03d}_{label}_search_hits_mapped.json",
        hits_csv=directory / f"{index:03d}_{label}_search_hits_mapped.csv",
        hits_txt=directory / f"{index:03d}_{label}_search_hits_mapped.txt",
    )


def transcript_text(call: dict[str, Any]) -> str:
    if call.get("transcriptExcerpt"):
        return str(call["transcriptExcerpt"])
    segments = call.get("segments") or []
    return "\n".join(str(segment.get("raw") or segment.get("text") or "") for segment in segments)


def write_text(path: Path, text: str, *, dry_run: bool) -> None:
    log(f"write {path}")
    if not dry_run:
        path.write_text(text, encoding="utf-8", newline="\n")


def generated_file_ready(path: Path) -> bool:
    if not path.exists() or path.stat().st_size <= 0:
        return False
    marker = done_marker_path(path)
    return marker.exists() and marker.stat().st_mtime >= path.stat().st_mtime


def remove_generated_file(path: Path) -> None:
    path.unlink(missing_ok=True)
    done_marker_path(path).unlink(missing_ok=True)


def source_audio_ext(args: argparse.Namespace) -> str:
    if getattr(args, "source_audio", None):
        suffix = Path(args.source_audio).suffix.lower().lstrip(".")
        return suffix or "m4a"
    if full_source_mode(args):
        return "m4a"
    return "mp3"


def cut_work_video(args: argparse.Namespace, source_video: Path, call: dict[str, Any], paths: CallPaths, fps: Fraction) -> None:
    duration = seconds_value(call.get("end")) - seconds_value(call.get("start"))
    if duration <= 0:
        raise ValueError(f"Call {call.get('id')} has non-positive duration.")

    fps_expr = frame_rate_filter_value(fps)
    command = [
        args.ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        args.ffmpeg_loglevel,
        "-ss",
        f"{seconds_value(call.get('start')):.3f}",
        "-i",
        str(source_video),
        "-t",
        f"{duration:.3f}",
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        f"fps={fps_expr},format=yuv420p",
        "-c:v",
        "libx264",
        "-preset",
        args.x264_preset,
        "-crf",
        str(args.crf),
        "-c:a",
        "aac",
        "-b:a",
        args.aac_bitrate,
        "-ar",
        "48000",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        str(paths.work_video),
    ]
    run_command(
        command,
        dry_run=args.dry_run,
        progress_interval=args.progress_interval,
        expected_duration=duration,
    )


def call_duration(call: dict[str, Any]) -> float:
    duration = seconds_value(call.get("end")) - seconds_value(call.get("start"))
    if duration <= 0:
        raise ValueError(f"Call {call.get('id')} has non-positive duration.")
    return duration


def cut_stream_copy(
    args: argparse.Namespace,
    source: Path,
    output: Path,
    call: dict[str, Any],
    *,
    stream_type: str,
    expected_duration: float,
) -> None:
    if stream_type == "video":
        map_args = ["-map", "0:v:0", "-an", "-c:v", "copy"]
    elif stream_type == "audio":
        map_args = ["-map", "0:a:0", "-vn", "-c:a", "copy"]
    else:
        raise ValueError(f"Unknown stream type: {stream_type}")

    command = [
        args.ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        args.ffmpeg_loglevel,
        "-ss",
        f"{seconds_value(call.get('start')):.3f}",
        "-i",
        str(source),
        "-t",
        f"{expected_duration:.3f}",
        *map_args,
        "-movflags",
        "+faststart",
        str(output),
    ]
    run_command(
        command,
        dry_run=args.dry_run,
        progress_interval=args.progress_interval,
        expected_duration=expected_duration,
    )


def mux_work_video(args: argparse.Namespace, paths: CallPaths, expected_duration: float) -> None:
    command = [
        args.ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        args.ffmpeg_loglevel,
        "-i",
        str(paths.resolve_video),
        "-i",
        str(paths.resolve_audio),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(paths.work_video),
    ]
    run_command(
        command,
        dry_run=args.dry_run,
        progress_interval=args.progress_interval,
        expected_duration=expected_duration,
    )


def create_split_source_media(args: argparse.Namespace, source_video: Path, call: dict[str, Any], paths: CallPaths) -> None:
    duration = call_duration(call)
    if not args.skip_existing or not generated_file_ready(paths.resolve_video):
        cut_stream_copy(args, source_video, paths.resolve_video, call, stream_type="video", expected_duration=duration)
    if not args.skip_existing or not generated_file_ready(paths.resolve_audio):
        cut_stream_copy(args, args.source_audio, paths.resolve_audio, call, stream_type="audio", expected_duration=duration)
    if not args.skip_existing or not generated_file_ready(paths.work_video):
        mux_work_video(args, paths, duration)


def create_autoeditor_analysis_audio(args: argparse.Namespace, source_audio: Path, call: dict[str, Any], paths: CallPaths) -> None:
    duration = call_duration(call)
    movflags = ["-movflags", "+faststart"] if paths.analysis_media.suffix.lower() in {".m4a", ".mp4", ".mov"} else []
    command = [
        args.ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        args.ffmpeg_loglevel,
        "-ss",
        f"{seconds_value(call.get('start')):.3f}",
        "-i",
        str(source_audio),
        "-t",
        f"{duration:.3f}",
        "-map",
        "0:a:0",
        "-vn",
        "-c:a",
        "copy",
        *movflags,
        str(paths.analysis_media),
    ]
    run_command(
        command,
        dry_run=args.dry_run,
        progress_interval=args.progress_interval,
        expected_duration=duration,
    )


def source_audio_for_xml(args: argparse.Namespace, source_video: Path) -> Path:
    return args.source_audio if getattr(args, "source_audio", None) else source_video


def direct_call_clip(call: dict[str, Any], fps: Fraction) -> dict[str, int]:
    start = fraction_seconds(call.get("start"))
    end = fraction_seconds(call.get("end"))
    if end <= start:
        raise ValueError(f"Call {call.get('id')} has non-positive duration.")

    timeline_start = 0
    timeline_end = seconds_to_frames(end - start, fps)
    source_start = seconds_to_frames(start, fps)
    source_end = seconds_to_frames(end, fps)
    return {
        "timeline_start": timeline_start,
        "timeline_end": timeline_end,
        "source_start": source_start,
        "source_end": source_end,
        "duration": timeline_end - timeline_start,
    }


def write_direct_full_source_xml(
    args: argparse.Namespace,
    source_video: Path,
    source_audio: Path,
    call: dict[str, Any],
    paths: CallPaths,
    fps: Fraction,
) -> None:
    log(f"write {paths.xmeml}")
    if args.dry_run:
        return

    width, height = probe_video_dimensions(source_video, args.ffprobe_bin)
    audio_sample_rate = probe_audio_sample_rate(source_audio, args.ffprobe_bin)
    audio_channels = probe_audio_channels(source_audio, args.ffprobe_bin)
    asset_duration = probe_duration_frames(source_video, args.ffprobe_bin, fps)
    metadata = {
        "sequence_name": safe_slug(call.get("label") or call.get("id"), paths.xmeml.stem),
        "width": width,
        "height": height,
        "audio_channels": audio_channels,
        "asset_duration": asset_duration,
    }

    video_url = args.path_url or resolve_reference_url(source_video, args.path_url_mode)
    audio_url = args.audio_path_url or resolve_reference_url(source_audio, args.path_url_mode)
    root = build_xmeml(
        clips=[direct_call_clip(call, fps)],
        metadata=metadata,
        source_path=str(source_video),
        fps=fps,
        path_url_override=video_url,
        audio_source_path=str(source_audio),
        audio_path_url_override=audio_url,
        audio_sample_rate=audio_sample_rate,
    )
    write_pretty_xml(root, paths.xmeml)


def full_source_metadata(args: argparse.Namespace, source_video: Path, source_audio: Path, fps: Fraction, sequence_name: str) -> tuple[dict[str, str], str]:
    width, height = probe_video_dimensions(source_video, args.ffprobe_bin)
    audio_sample_rate = probe_audio_sample_rate(source_audio, args.ffprobe_bin)
    audio_channels = probe_audio_channels(source_audio, args.ffprobe_bin)
    asset_duration = probe_duration_frames(source_video, args.ffprobe_bin, fps)
    return (
        {
            "sequence_name": sequence_name,
            "width": width,
            "height": height,
            "audio_channels": audio_channels,
            "asset_duration": asset_duration,
        },
        audio_sample_rate,
    )


def add_source_offset_to_clips(clips: list[dict[str, int]], call: dict[str, Any], fps: Fraction) -> list[dict[str, int]]:
    source_offset = seconds_to_frames(fraction_seconds(call.get("start")), fps)
    shifted = []
    for clip in clips:
        shifted.append(
            {
                **clip,
                "source_start": clip["source_start"] + source_offset,
                "source_end": clip["source_end"] + source_offset,
            }
        )
    return shifted


def write_autoeditor_full_source_xml(
    args: argparse.Namespace,
    source_video: Path,
    source_audio: Path,
    call: dict[str, Any],
    paths: CallPaths,
    fps: Fraction,
) -> list[dict[str, Fraction]]:
    log(f"write {paths.xmeml}")
    clips, _fcpxml_metadata = collect_autoeditor_clips_for_xml(paths.fcpxml, fps)
    shifted_clips = add_source_offset_to_clips(clips, call, fps)
    metadata, audio_sample_rate = full_source_metadata(
        args,
        source_video,
        source_audio,
        fps,
        safe_slug(call.get("label") or call.get("id"), paths.xmeml.stem),
    )
    video_url = args.path_url or resolve_reference_url(source_video, args.path_url_mode)
    audio_url = args.audio_path_url or resolve_reference_url(source_audio, args.path_url_mode)
    root = build_xmeml(
        clips=shifted_clips,
        metadata=metadata,
        source_path=str(source_video),
        fps=fps,
        path_url_override=video_url,
        audio_source_path=str(source_audio),
        audio_path_url_override=audio_url,
        audio_sample_rate=audio_sample_rate,
    )
    write_pretty_xml(root, paths.xmeml)
    return collect_fcpxml_segments(paths.fcpxml)


def create_resolve_media(args: argparse.Namespace, paths: CallPaths) -> None:
    run_command(
        [
            args.ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            args.ffmpeg_loglevel,
            "-i",
            str(paths.work_video),
            "-map",
            "0:v:0",
            "-an",
            "-c:v",
            "copy",
            str(paths.resolve_video),
        ],
        dry_run=args.dry_run,
        progress_interval=args.progress_interval,
    )
    run_command(
        [
            args.ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            args.ffmpeg_loglevel,
            "-i",
            str(paths.work_video),
            "-map",
            "0:a:0",
            "-vn",
            "-c:a",
            "libmp3lame",
            "-q:a",
            str(args.mp3_quality),
            "-ar",
            "48000",
            "-ac",
            "2",
            str(paths.resolve_audio),
        ],
        dry_run=args.dry_run,
        progress_interval=args.progress_interval,
    )


def run_auto_editor(args: argparse.Namespace, input_path: Path, output_path: Path) -> None:
    command = [
        args.auto_editor_bin,
        str(input_path),
        *shlex.split(args.auto_editor_args),
        "--export",
        args.auto_editor_export,
        "-o",
        str(output_path),
    ]
    run_command(command, dry_run=args.dry_run, progress_interval=args.progress_interval)


def collect_fcpxml_segments(fcpxml_path: Path) -> list[dict[str, Fraction]]:
    root = ET.parse(fcpxml_path).getroot()
    segments: list[dict[str, Fraction]] = []
    for element in root.iter():
        if local_name(element.tag) != "asset-clip":
            continue
        for attr in ("offset", "start", "duration"):
            if attr not in element.attrib:
                raise ValueError(f"asset-clip is missing required {attr!r} attribute")
        offset = parse_fcpx_time(element.attrib["offset"])
        start = parse_fcpx_time(element.attrib["start"])
        duration = parse_fcpx_time(element.attrib["duration"])
        segments.append(
            {
                "edited_start": offset,
                "edited_end": offset + duration,
                "source_start": start,
                "source_end": start + duration,
                "duration": duration,
            }
        )
    if not segments:
        raise ValueError(f"No asset-clip segments found in {fcpxml_path}")
    return segments


def map_hit(hit: dict[str, Any], edit_segments: list[dict[str, Fraction]], fps: Fraction) -> dict[str, Any]:
    call_relative = fraction_seconds(hit.get("callRelativeTime", 0))
    mapped = {
        **hit,
        "originalCallRelativeTime": float(call_relative),
        "removedByAutoEditor": True,
        "editedTimelineTime": None,
        "editedFrame": None,
        "editedTimecode": None,
    }

    for segment in edit_segments:
        if segment["source_start"] <= call_relative < segment["source_end"]:
            edited = segment["edited_start"] + (call_relative - segment["source_start"])
            frame = seconds_to_frames(edited, fps)
            mapped.update(
                {
                    "removedByAutoEditor": False,
                    "editedTimelineTime": float(edited),
                    "editedFrame": frame,
                    "editedTimecode": frames_to_timecode(frame, fps),
                }
            )
            break

    return mapped


def write_hit_reports(paths: CallPaths, mapped_hits: list[dict[str, Any]], *, dry_run: bool) -> None:
    log(f"write {paths.hits_json}")
    log(f"write {paths.hits_csv}")
    log(f"write {paths.hits_txt}")
    if dry_run:
        return

    paths.hits_json.write_text(json.dumps(mapped_hits, indent=2), encoding="utf-8", newline="\n")

    fieldnames = [
        "term",
        "timestamp",
        "text",
        "originalTime",
        "originalCallRelativeTime",
        "removedByAutoEditor",
        "editedTimelineTime",
        "editedFrame",
        "editedTimecode",
    ]
    with paths.hits_csv.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(mapped_hits)

    lines = []
    for hit in mapped_hits:
        edited = "removed" if hit["removedByAutoEditor"] else f"{hit['editedTimecode']} ({hit['editedTimelineTime']:.3f}s)"
        lines.append(
            f"{hit.get('term', '')} | original {hit.get('timestamp', '')} "
            f"call+{hit['originalCallRelativeTime']:.3f}s | edited {edited}\n"
            f"{hit.get('text', '')}"
        )
    paths.hits_txt.write_text("\n\n".join(lines) + ("\n" if lines else ""), encoding="utf-8", newline="\n")


def process_call(
    args: argparse.Namespace,
    export_data: dict[str, Any],
    source_video: Path,
    call: dict[str, Any],
    index: int,
    fps: Fraction,
) -> dict[str, Any]:
    paths = call_paths(args.out_dir, index, call, source_audio_ext(args))
    if not args.dry_run:
        paths.directory.mkdir(parents=True, exist_ok=True)

    write_text(paths.transcript, transcript_text(call), dry_run=args.dry_run)

    source_audio = source_audio_for_xml(args, source_video)
    needs_auto_editor = not args.skip_auto_editor and (
        not args.skip_existing or not generated_file_ready(paths.fcpxml)
    )

    if full_source_mode(args):
        if needs_auto_editor and (not args.skip_existing or not generated_file_ready(paths.analysis_media)):
            create_autoeditor_analysis_audio(args, source_audio, call, paths)
    elif split_source_mode(args):
        create_split_source_media(args, source_video, call, paths)
    elif transcode_mode(args):
        if not args.skip_existing or not generated_file_ready(paths.work_video):
            cut_work_video(args, source_video, call, paths, fps)
        if not args.skip_existing or not (generated_file_ready(paths.resolve_video) and generated_file_ready(paths.resolve_audio)):
            create_resolve_media(args, paths)
    else:
        raise ValueError(f"Unsupported media mode: {media_mode(args)}")

    if not args.skip_auto_editor:
        if needs_auto_editor:
            autoeditor_input = paths.analysis_media if full_source_mode(args) else paths.work_video
            run_auto_editor(args, autoeditor_input, paths.fcpxml)
    elif not paths.fcpxml.exists():
        raise FileNotFoundError(f"--skip-auto-editor was used, but {paths.fcpxml} does not exist.")

    if not args.dry_run:
        if full_source_mode(args):
            edit_segments = write_autoeditor_full_source_xml(args, source_video, source_audio, call, paths, fps)
        else:
            video_url = args.path_url or resolve_reference_url(paths.resolve_video, args.path_url_mode)
            audio_url = args.audio_path_url or resolve_reference_url(paths.resolve_audio, args.path_url_mode)
            convert_fcpxml(
                paths.fcpxml,
                str(paths.resolve_video),
                args.fps,
                paths.xmeml,
                path_url_override=video_url,
                audio_source_path=str(paths.resolve_audio),
                audio_path_url_override=audio_url,
                audio_sample_rate=probe_audio_sample_rate(paths.resolve_audio, args.ffprobe_bin),
            )
            edit_segments = collect_fcpxml_segments(paths.fcpxml)

        mapped_hits = [map_hit(hit, edit_segments, fps) for hit in call.get("searchHits", [])]
        write_hit_reports(paths, mapped_hits, dry_run=False)

        metadata = {
            "video": export_data.get("video"),
            "mediaMode": media_mode(args),
            "call": {
                "id": call.get("id"),
                "label": call.get("label"),
                "durationRank": call.get("durationRank"),
                "start": call.get("start"),
                "end": call.get("end"),
                "duration": call.get("duration"),
                "startTimestamp": call.get("startTimestamp"),
                "endTimestamp": call.get("endTimestamp"),
            },
            "files": {
                "sourceVideo": str(source_video),
                "sourceAudio": str(source_audio),
                "analysisMedia": str(paths.analysis_media) if full_source_mode(args) and args.keep_analysis_media else "",
                "workVideo": "" if full_source_mode(args) else str(paths.work_video),
                "resolveVideo": str(source_video) if full_source_mode(args) else str(paths.resolve_video),
                "resolveAudio": str(source_audio) if full_source_mode(args) else str(paths.resolve_audio),
                "transcript": str(paths.transcript),
                "fcpxml": str(paths.fcpxml),
                "resolveXml": str(paths.xmeml),
                "searchHitsJson": str(paths.hits_json),
                "searchHitsCsv": str(paths.hits_csv),
                "searchHitsText": str(paths.hits_txt),
            },
            "autoEditorSegments": [
                {key: float(value) for key, value in segment.items()} for segment in edit_segments
            ],
            "searchHitCount": len(mapped_hits),
        }
        paths.metadata.write_text(json.dumps(metadata, indent=2), encoding="utf-8", newline="\n")
        if full_source_mode(args) and not args.keep_analysis_media:
            remove_generated_file(paths.analysis_media)
    else:
        log(f"dry-run skip hit mapping for {paths.directory}")

    return {
        "callId": call.get("id"),
        "label": call.get("label"),
        "directory": str(paths.directory),
        "resolveXml": str(paths.xmeml),
        "resolveVideo": str(source_video) if full_source_mode(args) else str(paths.resolve_video),
        "resolveAudio": str(source_audio) if full_source_mode(args) else str(paths.resolve_audio),
        "mediaMode": media_mode(args),
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Cut and edit selected calls from exported livestream transcript JSON.")
    parser.add_argument("export_json", type=Path, help="JSON exported from the extension options page")
    parser.add_argument("source_video", type=Path, help="downloaded livestream video file")
    parser.add_argument("--source-audio", type=Path, help="separate downloaded livestream audio file; default auto mode references it directly from XML")
    parser.add_argument(
        "--media-mode",
        choices=["auto", "full-source", "split-copy", "transcode"],
        default="auto",
        help="auto uses full-source when --source-audio is set, otherwise transcode; full-source runs auto-editor on analysis audio and writes XMLs referencing full media",
    )
    parser.add_argument("--out-dir", type=Path, default=Path("processed_calls"), help="output directory")
    parser.add_argument("--fps", default="60000/1001", help="timeline/export fps, e.g. 60000/1001 or 60")
    parser.add_argument("--ffmpeg-bin", default="ffmpeg")
    parser.add_argument("--ffprobe-bin", default="ffprobe")
    parser.add_argument("--auto-editor-bin", default="auto-editor")
    parser.add_argument("--auto-editor-export", default="final-cut-pro", help="auto-editor export target for FCPXML")
    parser.add_argument("--auto-editor-args", default="", help="extra auto-editor args inserted before --export")
    parser.add_argument("--skip-auto-editor", action="store_true", help="reuse existing per-call FCPXML files")
    parser.add_argument("--skip-existing", action="store_true", help="reuse existing generated media/FCPXML where present")
    parser.add_argument("--keep-analysis-media", action="store_true", help="keep temporary full-source auto-editor audio excerpts")
    parser.add_argument("--dry-run", action="store_true", help="print commands without writing media outputs")
    parser.add_argument("--ffmpeg-loglevel", default="error")
    parser.add_argument("--progress-interval", type=float, default=10.0, help="seconds between long-running command progress messages; 0 disables")
    parser.add_argument("--x264-preset", default="veryfast")
    parser.add_argument("--crf", type=int, default=18)
    parser.add_argument("--aac-bitrate", default="192k")
    parser.add_argument("--mp3-quality", type=int, default=2)
    parser.add_argument("--path-url-mode", choices=["auto", "normal", "short"], default="auto")
    parser.add_argument("--path-url", help="override video <pathurl> for every generated XML")
    parser.add_argument("--audio-path-url", help="override audio <pathurl> for every generated XML")
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    args.out_dir = args.out_dir.resolve(strict=False)
    source_video = args.source_video.resolve(strict=False)
    if args.source_audio:
        args.source_audio = args.source_audio.resolve(strict=False)

    log(f"Export JSON: {args.export_json.resolve(strict=False)}")
    log(f"Source video: {source_video}")
    if args.source_audio:
        log(f"Source audio: {args.source_audio}")
    log(f"Media mode: {media_mode_label(args)}")
    log(f"Output directory: {args.out_dir}")

    if not args.dry_run:
        if not source_video.exists():
            raise FileNotFoundError(source_video)
        if args.source_audio and not args.source_audio.exists():
            raise FileNotFoundError(args.source_audio)
        args.out_dir.mkdir(parents=True, exist_ok=True)
        log("Output directory ready.")
        log(f"Checking ffmpeg: {args.ffmpeg_bin}")
        require_tool(args.ffmpeg_bin)
        if args.source_audio or full_source_mode(args):
            log(f"Checking ffprobe: {args.ffprobe_bin}")
            require_tool(args.ffprobe_bin)
        if not args.skip_auto_editor:
            log(f"Checking auto-editor: {args.auto_editor_bin}")
            require_tool(args.auto_editor_bin)
        elif args.skip_auto_editor:
            log("Skipping auto-editor prerequisite check.")

    fps = parse_fps(args.fps)
    export_data = load_export(args.export_json)
    log(f"Selected calls: {len(export_data['selectedCalls'])}")
    manifest = {
        "sourceVideo": str(source_video),
        "sourceAudio": str(args.source_audio) if args.source_audio else None,
        "mediaMode": media_mode(args),
        "exportJson": str(args.export_json.resolve(strict=False)),
        "fps": args.fps,
        "video": export_data.get("video"),
        "calls": [],
    }

    for index, call in enumerate(export_data["selectedCalls"], start=1):
        log(f"\nProcessing call {index}/{len(export_data['selectedCalls'])}: {call.get('label') or call.get('id')}")
        manifest["calls"].append(process_call(args, export_data, source_video, call, index, fps))

    manifest_path = args.out_dir / "processed_calls_manifest.json"
    log(f"\nwrite {manifest_path}")
    if not args.dry_run:
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8", newline="\n")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
