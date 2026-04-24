#!/usr/bin/env python3
"""Convert auto-editor FCPXML asset clips to simple FCP7 XML.

This intentionally supports only the narrow auto-editor shape:
<asset-clip offset="..." start="..." duration="..." />.
"""

from __future__ import annotations

import argparse
from fractions import Fraction
from pathlib import Path
from urllib.parse import urlparse, unquote
import xml.dom.minidom
import xml.etree.ElementTree as ET


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_fcpx_time(value: str) -> Fraction:
    """Parse FCPXML seconds strings such as 762762/2500s or 12.5s."""
    text = value.strip()
    if not text.endswith("s"):
        raise ValueError(f"Unsupported FCPXML time value {value!r}; expected seconds ending in 's'")

    body = text[:-1]
    if not body:
        raise ValueError(f"Unsupported empty FCPXML time value {value!r}")

    if "/" in body:
        numerator, denominator = body.split("/", 1)
        return Fraction(numerator) / Fraction(denominator)
    return Fraction(body)


def parse_fps(value: str) -> Fraction:
    fps = Fraction(value)
    if fps <= 0:
        raise ValueError("fps must be greater than zero")
    return fps


def seconds_to_frames(seconds: Fraction, fps: Fraction) -> int:
    frames = seconds * fps
    if frames.denominator == 1:
        return frames.numerator
    return int(frames + Fraction(1, 2))


def fps_rate(fps: Fraction) -> tuple[str, str]:
    """Return FCP7 XML rate fields: (timebase, ntsc)."""
    ntsc_rates = {
        Fraction(24000, 1001): "24",
        Fraction(30000, 1001): "30",
        Fraction(60000, 1001): "60",
    }
    for exact_fps, timebase in ntsc_rates.items():
        if abs(float(fps) - float(exact_fps)) < 0.001:
            return timebase, "TRUE"

    if fps.denominator == 1:
        return str(fps.numerator), "FALSE"

    # FCP7 XML prefers integer timebase values. For uncommon fractional rates,
    # keep the timeline length math exact and write the closest whole timebase.
    return str(round(float(fps))), "FALSE"


def add_text(parent: ET.Element, tag: str, text: object) -> ET.Element:
    child = ET.SubElement(parent, tag)
    child.text = str(text)
    return child


def add_rate(parent: ET.Element, fps: Fraction) -> ET.Element:
    timebase, ntsc = fps_rate(fps)
    rate = ET.SubElement(parent, "rate")
    add_text(rate, "timebase", timebase)
    add_text(rate, "ntsc", ntsc)
    return rate


def path_to_url(source_path: str) -> str:
    if source_path.startswith("file://"):
        parsed = urlparse(source_path)
        path = unquote(parsed.path).replace("\\", "/")
        netloc = parsed.netloc or "localhost"
        return f"file://{netloc}{path}"

    path = Path(source_path).expanduser().resolve(strict=False).as_posix()
    return f"file://localhost/{path}"


def source_name(source_path: str) -> str:
    if source_path.startswith("file://"):
        parsed = urlparse(source_path)
        return Path(unquote(parsed.path)).name
    return Path(source_path).name


def collect_autoeditor_clips(fcpxml_path: Path, fps: Fraction) -> tuple[list[dict[str, int]], dict[str, str]]:
    root = ET.parse(fcpxml_path).getroot()

    asset_clips = [elem for elem in root.iter() if local_name(elem.tag) == "asset-clip"]
    if not asset_clips:
        raise ValueError("No <asset-clip> elements found")

    clips: list[dict[str, int]] = []
    for index, elem in enumerate(asset_clips, start=1):
        missing = [name for name in ("offset", "start", "duration") if name not in elem.attrib]
        if missing:
            raise ValueError(f"asset-clip #{index} is missing required attribute(s): {', '.join(missing)}")

        offset_seconds = parse_fcpx_time(elem.attrib["offset"])
        start_seconds = parse_fcpx_time(elem.attrib["start"])
        duration_seconds = parse_fcpx_time(elem.attrib["duration"])

        timeline_start = seconds_to_frames(offset_seconds, fps)
        timeline_end = seconds_to_frames(offset_seconds + duration_seconds, fps)
        source_start = seconds_to_frames(start_seconds, fps)
        duration = timeline_end - timeline_start
        if duration <= 0:
            raise ValueError(f"asset-clip #{index} has non-positive duration")

        clips.append(
            {
                "timeline_start": timeline_start,
                "timeline_end": timeline_end,
                "source_start": source_start,
                "source_end": source_start + duration,
                "duration": duration,
            }
        )

    metadata = {
        "sequence_name": fcpxml_path.stem,
        "width": "",
        "height": "",
        "audio_channels": "2",
        "asset_duration": "",
    }

    for elem in root.iter():
        if local_name(elem.tag) == "project" and elem.attrib.get("name"):
            metadata["sequence_name"] = elem.attrib["name"]
            break

    assets = {elem.attrib.get("id"): elem for elem in root.iter() if local_name(elem.tag) == "asset"}
    formats = {elem.attrib.get("id"): elem for elem in root.iter() if local_name(elem.tag) == "format"}

    first_ref = asset_clips[0].attrib.get("ref")
    asset = assets.get(first_ref) if first_ref else next((elem for elem in assets.values() if elem is not None), None)
    if asset is not None:
        metadata["audio_channels"] = asset.attrib.get("audioChannels", metadata["audio_channels"])
        if asset.attrib.get("duration"):
            metadata["asset_duration"] = str(seconds_to_frames(parse_fcpx_time(asset.attrib["duration"]), fps))
        fmt = formats.get(asset.attrib.get("format"))
        if fmt is not None:
            metadata["width"] = fmt.attrib.get("width", "")
            metadata["height"] = fmt.attrib.get("height", "")

    return clips, metadata


def add_file_reference(
    clipitem: ET.Element,
    *,
    file_id: str,
    file_name: str,
    path_url: str,
    file_duration: int,
    fps: Fraction,
    width: str,
    height: str,
    audio_channels: str,
    audio_sample_rate: str,
    full: bool,
    include_video_media: bool,
    include_audio_media: bool,
) -> None:
    file_elem = ET.SubElement(clipitem, "file", {"id": file_id})
    if not full:
        return

    add_text(file_elem, "name", file_name)
    add_text(file_elem, "pathurl", path_url)
    add_rate(file_elem, fps)
    add_text(file_elem, "duration", file_duration)

    media = ET.SubElement(file_elem, "media")
    if include_video_media:
        video = ET.SubElement(media, "video")
        sample = ET.SubElement(video, "samplecharacteristics")
        add_rate(sample, fps)
        if width:
            add_text(sample, "width", width)
        if height:
            add_text(sample, "height", height)
        add_text(sample, "anamorphic", "FALSE")
        add_text(sample, "pixelaspectratio", "square")
        add_text(sample, "fielddominance", "none")

    if include_audio_media:
        audio = ET.SubElement(media, "audio")
        audio_sample = ET.SubElement(audio, "samplecharacteristics")
        add_text(audio_sample, "depth", "16")
        add_text(audio_sample, "samplerate", audio_sample_rate)
        add_text(audio, "channelcount", audio_channels)


def add_link(
    clipitem: ET.Element,
    *,
    video_clip_id: str,
    audio_clip_id: str,
    clip_index: int,
) -> None:
    video_link = ET.SubElement(clipitem, "link")
    add_text(video_link, "linkclipref", video_clip_id)
    add_text(video_link, "mediatype", "video")
    add_text(video_link, "trackindex", "1")
    add_text(video_link, "clipindex", clip_index)

    audio_link = ET.SubElement(clipitem, "link")
    add_text(audio_link, "linkclipref", audio_clip_id)
    add_text(audio_link, "mediatype", "audio")
    add_text(audio_link, "trackindex", "1")
    add_text(audio_link, "clipindex", clip_index)
    add_text(audio_link, "groupindex", "1")


def add_clipitem(
    track: ET.Element,
    *,
    clip: dict[str, int],
    clip_id: str,
    clip_name: str,
    media_type: str,
    clip_index: int,
    file_id: str,
    file_name: str,
    path_url: str,
    file_duration: int,
    fps: Fraction,
    width: str,
    height: str,
    audio_channels: str,
    audio_sample_rate: str,
    include_full_file: bool,
    add_clip_links: bool,
    file_include_video_media: bool,
    file_include_audio_media: bool,
) -> ET.Element:
    clipitem = ET.SubElement(track, "clipitem", {"id": clip_id})
    add_text(clipitem, "name", clip_name)
    add_text(clipitem, "enabled", "TRUE")
    add_text(clipitem, "duration", clip["duration"])
    add_rate(clipitem, fps)
    add_text(clipitem, "start", clip["timeline_start"])
    add_text(clipitem, "end", clip["timeline_end"])
    add_text(clipitem, "in", clip["source_start"])
    add_text(clipitem, "out", clip["source_end"])

    add_file_reference(
        clipitem,
        file_id=file_id,
        file_name=file_name,
        path_url=path_url,
        file_duration=file_duration,
        fps=fps,
        width=width,
        height=height,
        audio_channels=audio_channels,
        audio_sample_rate=audio_sample_rate,
        full=include_full_file,
        include_video_media=file_include_video_media,
        include_audio_media=file_include_audio_media,
    )

    sourcetrack = ET.SubElement(clipitem, "sourcetrack")
    add_text(sourcetrack, "mediatype", media_type)
    if media_type == "audio":
        add_text(sourcetrack, "trackindex", "1")

    add_text(clipitem, "logginginfo", "")
    if add_clip_links:
        add_link(
            clipitem,
            video_clip_id=f"clipitem-{clip_index}-video",
            audio_clip_id=f"clipitem-{clip_index}-audio",
            clip_index=clip_index,
        )
    return clipitem


def build_xmeml(
    *,
    clips: list[dict[str, int]],
    metadata: dict[str, str],
    source_path: str,
    fps: Fraction,
    path_url_override: str | None = None,
    audio_source_path: str | None = None,
    audio_path_url_override: str | None = None,
    audio_sample_rate: str = "48000",
) -> ET.Element:
    path_url = path_url_override or path_to_url(source_path)
    file_name = source_name(source_path)
    audio_path_url = audio_path_url_override or path_to_url(audio_source_path or source_path)
    audio_file_name = source_name(audio_source_path or source_path)
    sequence_duration = max(clip["timeline_end"] for clip in clips)
    file_duration = int(metadata["asset_duration"] or max(clip["source_end"] for clip in clips))

    xmeml = ET.Element("xmeml", {"version": "5"})
    sequence = ET.SubElement(xmeml, "sequence", {"id": "sequence-1"})
    add_text(sequence, "name", metadata["sequence_name"])
    add_text(sequence, "duration", sequence_duration)
    add_rate(sequence, fps)

    timecode = ET.SubElement(sequence, "timecode")
    add_rate(timecode, fps)
    add_text(timecode, "string", "00:00:00:00")
    add_text(timecode, "frame", "0")
    add_text(timecode, "displayformat", "NDF")

    media = ET.SubElement(sequence, "media")
    video = ET.SubElement(media, "video")
    video_format = ET.SubElement(video, "format")
    video_sample = ET.SubElement(video_format, "samplecharacteristics")
    add_rate(video_sample, fps)
    if metadata["width"]:
        add_text(video_sample, "width", metadata["width"])
    if metadata["height"]:
        add_text(video_sample, "height", metadata["height"])
    add_text(video_sample, "anamorphic", "FALSE")
    add_text(video_sample, "pixelaspectratio", "square")
    add_text(video_sample, "fielddominance", "none")

    video_track = ET.SubElement(video, "track")

    audio = ET.SubElement(media, "audio")
    audio_format = ET.SubElement(audio, "format")
    audio_sample = ET.SubElement(audio_format, "samplecharacteristics")
    add_text(audio_sample, "depth", "16")
    add_text(audio_sample, "samplerate", audio_sample_rate)
    audio_track = ET.SubElement(audio, "track")

    for index, clip in enumerate(clips, start=1):
        add_clipitem(
            video_track,
            clip=clip,
            clip_id=f"clipitem-{index}-video",
            clip_name=file_name,
            media_type="video",
            clip_index=index,
            file_id="file-video-1",
            file_name=file_name,
            path_url=path_url,
            file_duration=file_duration,
            fps=fps,
            width=metadata["width"],
            height=metadata["height"],
            audio_channels=metadata["audio_channels"],
            audio_sample_rate=audio_sample_rate,
            include_full_file=index == 1,
            add_clip_links=False,
            file_include_video_media=True,
            file_include_audio_media=False,
        )
        add_clipitem(
            audio_track,
            clip=clip,
            clip_id=f"clipitem-{index}-audio",
            clip_name=audio_file_name,
            media_type="audio",
            clip_index=index,
            file_id="file-audio-1",
            file_name=audio_file_name,
            path_url=audio_path_url,
            file_duration=file_duration,
            fps=fps,
            width=metadata["width"],
            height=metadata["height"],
            audio_channels=metadata["audio_channels"],
            audio_sample_rate=audio_sample_rate,
            include_full_file=index == 1,
            add_clip_links=False,
            file_include_video_media=False,
            file_include_audio_media=True,
        )

    add_text(video_track, "enabled", "TRUE")
    add_text(video_track, "locked", "FALSE")
    add_text(audio_track, "enabled", "TRUE")
    add_text(audio_track, "locked", "FALSE")

    return xmeml


def write_pretty_xml(root: ET.Element, output_path: Path) -> None:
    rough = ET.tostring(root, encoding="utf-8")
    pretty = xml.dom.minidom.parseString(rough).toprettyxml(indent="  ", encoding="UTF-8")
    text = pretty.decode("utf-8").replace(
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>',
        1,
    )
    output_path.write_text(text, encoding="utf-8", newline="\n")


def convert(
    fcpxml_path: Path,
    source_path: str,
    fps_value: str,
    output_path: Path,
    path_url_override: str | None = None,
    audio_source_path: str | None = None,
    audio_path_url_override: str | None = None,
    audio_sample_rate: str = "48000",
) -> None:
    fps = parse_fps(fps_value)
    clips, metadata = collect_autoeditor_clips(fcpxml_path, fps)
    root = build_xmeml(
        clips=clips,
        metadata=metadata,
        source_path=source_path,
        fps=fps,
        path_url_override=path_url_override,
        audio_source_path=audio_source_path,
        audio_path_url_override=audio_path_url_override,
        audio_sample_rate=audio_sample_rate,
    )
    write_pretty_xml(root, output_path)
    print(f"Wrote {output_path} with {len(clips)} video clipitems and {len(clips)} audio clipitems.")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Convert auto-editor FCPXML asset-clip edits to simple Resolve/Premiere FCP7 XML."
    )
    parser.add_argument("input_fcpxml", type=Path, help="auto-editor .fcpxml file")
    parser.add_argument("source_video", help="real source video path used by all clipitems")
    parser.add_argument("fps", help="constant frame rate, e.g. 60, 29.97, or 30000/1001")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        help="output .xml path; defaults to input filename with .xml extension",
    )
    parser.add_argument(
        "--path-url",
        help="override the XML <pathurl> value, useful for Resolve-friendly Windows short paths",
    )
    parser.add_argument(
        "--audio-source",
        help="optional separate source audio path for audio clipitems",
    )
    parser.add_argument(
        "--audio-path-url",
        help="override the XML <pathurl> value for --audio-source",
    )
    parser.add_argument(
        "--audio-sample-rate",
        default="48000",
        help="audio sample rate to write in XML, default 48000",
    )
    args = parser.parse_args()

    output = args.output or args.input_fcpxml.with_suffix(".xml")
    convert(
        args.input_fcpxml,
        args.source_video,
        args.fps,
        output,
        path_url_override=args.path_url,
        audio_source_path=args.audio_source,
        audio_path_url_override=args.audio_path_url,
        audio_sample_rate=args.audio_sample_rate,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
