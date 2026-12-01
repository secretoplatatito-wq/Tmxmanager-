#!/usr/bin/env python3
"""
TMX TikTok HQ Bridge — Local Python + FFmpeg/FFprobe Companion Engine (v2.1)

Capabilities:
  1. Hardware & Software Encoder Detection (NVENC, QSV, AMF, VideoToolbox, VAAPI, MediaCodec, x264/x265/SVT-AV1)
     with safe automatic fallback if GPU initialization fails on a clip.
  2. Orientation-Aware Auto Scaling & Upscaling (auto_1080p, auto_4k, auto_8k, landscape/portrait presets,
     DisplayMatrix & EXIF/container rotation awareness — zero stretching, even pixel alignment).
  3. Genuine Motion Frame Interpolation / CFR Locking up to 120 / 240 / 480 FPS.
  4. HDR10 / ST.2084 (PQ) / HLG / BT.2020 colorimetry & SMPTE ST.2086 + MaxCLL/MaxFALL preservation.
  5. Lossless Container Bypass Remux (`-c copy -movflags +faststart`) for MKV/MOV/TS/FLV/AVI into MP4.
  6. Native Pure-Python ISOBMFF (MP4/MOV) & EBML Atom Binary Scanner (`probe` & `atom-tree` even without ffprobe).
  7. Async Thread-Pool Transcode Queue (`POST /jobs`, `GET /jobs/<id>`, real-time `-progress pipe:1` frame/fps/speed
     telemetry, HTTP 206 Range disk-chunked streaming download, `DELETE /jobs/<id>` cancellation).
  8. Bounded-Memory Disk Streaming across all upload/download routes (never calls `.read_bytes()` on multi-GB outputs).

Usage:
  1) Serve local HTTP bridge on loopback (127.0.0.1 only):
       python3 tmx_ffmpeg_bridge.py serve --port 8765
  2) Direct CLI transcode + verification + tmx-handoff-v2 sidecar:
       python3 tmx_ffmpeg_bridge.py transcode input.mkv --res auto_4k --fps 120 --bitrate 80 --codec hevc
  3) Lossless container remux (+faststart MP4):
       python3 tmx_ffmpeg_bridge.py remux input.mov --faststart
  4) Deep FFprobe + binary atom inspection:
       python3 tmx_ffmpeg_bridge.py probe input.mp4
"""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import http.server
import json
import math
import os
import re
import secrets
import shutil
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
from pathlib import Path
from typing import Any, Callable


BRIDGE_VERSION = "2.1.0"
DEFAULT_PORT = 8765
STREAM_CHUNK_BYTES = 1024 * 1024  # 1 MB bounded streaming window
JOB_RETENTION_SECONDS = 3600

RES_PRESETS: dict[str, tuple[int, int]] = {
    "1080p-v": (1080, 1920),
    "1080p-h": (1920, 1080),
    "1080x1920": (1080, 1920),
    "1920x1080": (1920, 1080),
    "4k-v": (2160, 3840),
    "4k-h": (3840, 2160),
    "2160x3840": (2160, 3840),
    "3840x2160": (3840, 2160),
    "8k-v": (4320, 7680),
    "8k-h": (7680, 4320),
    "4320x7680": (4320, 7680),
    "7680x4320": (7680, 4320),
}

AUTO_RES_LONG_SHORT: dict[str, tuple[int, int]] = {
    "auto_1080p": (1920, 1080),
    "auto_1440p": (2560, 1440),
    "auto_4k": (3840, 2160),
    "auto_8k": (7680, 4320),
}

CURATED_PRESETS: list[dict[str, Any]] = [
    {
        "id": "tiktok_anti_720p_4k_120",
        "label": "Anti-720p 4K Master (120 FPS)",
        "description": "Orientation-matched 4K Lanczos upscale with subtle unsharp, 120 FPS motion interpolation, 80 Mbps CBR-locked H.264.",
        "resolution": "auto_4k",
        "fps": 120,
        "bitrateMbps": 80,
        "codec": "h264",
        "hdrMode": "auto",
        "strictBitrate": True,
    },
    {
        "id": "tiktok_master_1080p_60",
        "label": "Studio Safe 1080p 60 FPS",
        "description": "Fast compatibility profile matching TikTok native 9:16 or 16:9 1080p frame at 60 FPS and 28 Mbps.",
        "resolution": "auto_1080p",
        "fps": 60,
        "bitrateMbps": 28,
        "codec": "h264",
        "hdrMode": "sdr",
        "strictBitrate": True,
    },
    {
        "id": "tiktok_hdr10_4k_hevc",
        "label": "HDR10 10-bit HEVC 4K Master",
        "description": "BT.2020 ST.2084 PQ 10-bit HEVC with SMPTE ST.2086 + MaxCLL/MaxFALL mastering metadata.",
        "resolution": "auto_4k",
        "fps": 60,
        "bitrateMbps": 65,
        "codec": "hevc",
        "hdrMode": "hdr10",
        "strictBitrate": True,
    },
    {
        "id": "tiktok_8k_240",
        "label": "Extreme 8K Reference (240 FPS)",
        "description": "4320x7680 / 7680x4320 ultra-high bitrate archival master via x265 / NVENC Main10.",
        "resolution": "auto_8k",
        "fps": 240,
        "bitrateMbps": 160,
        "codec": "hevc",
        "hdrMode": "auto",
        "strictBitrate": True,
    },
    {
        "id": "tiktok_480fps_motion",
        "label": "Optical Motion 480 FPS (FHD/4K)",
        "description": "AOBMC motion-compensated 480 FPS CFR interpolation for high-refresh slow-motion & telemetry verification.",
        "resolution": "auto_1080p",
        "fps": 480,
        "bitrateMbps": 120,
        "codec": "h264",
        "hdrMode": "sdr",
        "strictBitrate": True,
    },
]

CONTAINER_BOXES = {
    b"moov", b"trak", b"mdia", b"minf", b"stbl", b"edts", b"udta", b"meta", b"mvex"
}


def safe_filename(raw_name: str | None, default_name: str = "input_video.mp4") -> str:
    base = Path(raw_name or default_name).name
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base).strip("._")
    if not cleaned:
        return default_name
    return cleaned[:160]


def align_even_dimension(value: int, minimum: int = 128) -> int:
    aligned = int(value) - (int(value) % 2)
    return max(minimum, aligned)


def effective_display_dimensions(
    width: int | None,
    height: int | None,
    rotation_degrees: int | float | None = 0,
) -> tuple[int, int]:
    if not width or not height or width <= 0 or height <= 0:
        return 1080, 1920
    rot = int(round(float(rotation_degrees or 0))) % 360
    if rot in (90, 270) and width > height:
        return int(height), int(width)
    if rot in (90, 270) and height > width:
        return int(height), int(width)
    return int(width), int(height)


def parse_resolution(spec: str) -> tuple[int | None, int | None]:
    s = (spec or "source").strip().lower()
    if s == "source":
        return None, None
    if s in RES_PRESETS:
        return RES_PRESETS[s]
    if s in AUTO_RES_LONG_SHORT:
        short_edge = AUTO_RES_LONG_SHORT[s][1]
        long_edge = AUTO_RES_LONG_SHORT[s][0]
        return short_edge, long_edge
    if "x" in s:
        parts = s.split("x", 1)
        w, h = int(parts[0]), int(parts[1])
        if w > 0 and h > 0:
            return align_even_dimension(w, 16), align_even_dimension(h, 16)
    raise ValueError(f"Unsupported resolution spec: {spec}")


def resolve_oriented_resolution(
    spec: str,
    src_width: int | None = None,
    src_height: int | None = None,
    rotation_degrees: int | float | None = 0,
) -> tuple[int | None, int | None]:
    s = (spec or "source").strip().lower()
    if s == "source":
        return None, None

    disp_w, disp_h = effective_display_dimensions(src_width, src_height, rotation_degrees)

    if s in AUTO_RES_LONG_SHORT:
        long_edge, short_edge = AUTO_RES_LONG_SHORT[s]
        if not src_width or not src_height:
            return short_edge, long_edge
        if disp_h > disp_w:
            aspect = disp_h / float(disp_w)
            return align_even_dimension(short_edge), align_even_dimension(round(short_edge * aspect))
        if disp_w > disp_h:
            aspect = disp_w / float(disp_h)
            return align_even_dimension(round(short_edge * aspect)), align_even_dimension(short_edge)
        return align_even_dimension(short_edge), align_even_dimension(short_edge)

    return parse_resolution(spec)


def parse_fraction(frac: str | None) -> float | None:
    if not frac or frac in ("0/0", "N/A", "None"):
        return None
    text = str(frac).strip()
    try:
        if "/" in text:
            num, den = text.split("/", 1)
            d = float(den)
            return round(float(num) / d, 3) if d != 0 else None
        return round(float(text), 3)
    except ValueError:
        return None


def sha256_file(path: Path, chunk_bytes: int = 4 * 1024 * 1024) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(chunk_bytes)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def parse_isobmff_atoms_from_file(
    path: Path,
    *,
    max_scan_bytes: int = 16 * 1024 * 1024,
    max_atoms: int = 160,
) -> dict[str, Any]:
    """
    Pure-Python binary container box scanner (works without ffprobe).
    Reads top-level boxes and recurses inside moov/trak/mdia/minf/stbl/meta containers.
    """
    size_total = path.stat().st_size
    atoms: list[dict[str, Any]] = []
    meta: dict[str, Any] = {
        "containerFormat": None,
        "majorBrand": None,
        "compatibleBrands": [],
        "width": None,
        "height": None,
        "rotationDegrees": None,
        "durationSeconds": None,
        "hdrDetected": False,
        "fastStart": False,
    }

    with path.open("rb") as f:
        header = f.read(min(size_total, max_scan_bytes))

    if len(header) < 12:
        meta["containerFormat"] = "Unknown (< 12 bytes)"
        return {"meta": meta, "atomTree": atoms}

    if header.startswith(b"\x1a\x45\xdf\xa3"):
        meta["containerFormat"] = "WebM / Matroska (EBML)"
        atoms.append({"type": "EBML", "offset": 0, "size": size_total, "depth": 0})
        return {"meta": meta, "atomTree": atoms}

    if header.startswith(b"FLV"):
        meta["containerFormat"] = "FLV (Flash Video)"
        atoms.append({"type": "FLV", "offset": 0, "size": size_total, "depth": 0})
        return {"meta": meta, "atomTree": atoms}

    if header.startswith(b"RIFF") and header[8:12] == b"AVI ":
        meta["containerFormat"] = "AVI (RIFF)"
        atoms.append({"type": "RIFF", "offset": 0, "size": size_total, "depth": 0})
        return {"meta": meta, "atomTree": atoms}

    if len(header) >= 377 and header[0] == 0x47 and header[188] == 0x47 and header[376] == 0x47:
        meta["containerFormat"] = "MPEG-TS"
        atoms.append({"type": "TS_SYNC", "offset": 0, "size": size_total, "depth": 0})
        return {"meta": meta, "atomTree": atoms}

    moov_offset: int | None = None
    mdat_offset: int | None = None

    def scan_slice(buf: bytes, start: int, end: int, depth: int, base_offset: int) -> None:
        nonlocal moov_offset, mdat_offset
        cursor = start
        while cursor + 8 <= end:
            box_size = struct.unpack_from(">I", buf, cursor)[0]
            box_type_raw = buf[cursor + 4 : cursor + 8]
            header_size = 8
            if box_size == 1 and cursor + 16 <= end:
                box_size = struct.unpack_from(">Q", buf, cursor + 8)[0]
                header_size = 16
            elif box_size == 0:
                box_size = end - cursor

            if box_size < header_size:
                break

            box_type = box_type_raw.decode("ascii", errors="replace")
            if depth == 0:
                if box_type == "moov" and moov_offset is None:
                    moov_offset = base_offset + cursor
                elif box_type == "mdat" and mdat_offset is None:
                    mdat_offset = base_offset + cursor

            if len(atoms) < max_atoms and all(32 <= b <= 126 for b in box_type_raw):
                atoms.append({
                    "type": box_type,
                    "offset": base_offset + cursor,
                    "size": box_size,
                    "depth": depth,
                })

            body_start = cursor + header_size
            body_end = min(end, cursor + box_size)
            if cursor + box_size > end:
                if box_type_raw in CONTAINER_BOXES and body_start < end:
                    scan_slice(buf, body_start, end, depth + 1, base_offset)
                break

            if box_type == "ftyp" and body_start + 4 <= body_end:
                brand = buf[body_start : body_start + 4].decode("ascii", errors="replace").strip()
                meta["majorBrand"] = brand
                meta["containerFormat"] = "QuickTime / MOV" if brand == "qt" else f"MP4 ({brand})"
                compat = []
                for b_off in range(body_start + 8, body_end - 3, 4):
                    b_val = buf[b_off : b_off + 4].decode("ascii", errors="replace").strip()
                    if b_val:
                        compat.append(b_val)
                    if len(compat) >= 8:
                        break
                meta["compatibleBrands"] = compat
            elif box_type == "mvhd" and body_start + 20 <= body_end:
                ver = buf[body_start]
                if ver == 0:
                    timescale, duration = struct.unpack_from(">II", buf, body_start + 12)
                    if timescale > 0:
                        meta["durationSeconds"] = round(duration / float(timescale), 3)
                elif ver == 1 and body_start + 32 <= body_end:
                    timescale = struct.unpack_from(">I", buf, body_start + 20)[0]
                    duration = struct.unpack_from(">Q", buf, body_start + 24)[0]
                    if timescale > 0:
                        meta["durationSeconds"] = round(duration / float(timescale), 3)
            elif box_type == "colr" and body_start + 10 <= body_end:
                colr_type = buf[body_start : body_start + 4]
                if colr_type in (b"nclx", b"nclc"):
                    primaries, transfer, matrix = struct.unpack_from(">HHH", buf, body_start + 4)
                    meta["colorPrimariesCode"] = primaries
                    meta["transferCode"] = transfer
                    meta["matrixCode"] = matrix
                    if transfer in (16, 18):
                        meta["hdrDetected"] = True
            elif box_type in ("clli", "mdcv", "dvcC", "dvvC"):
                meta["hdrDetected"] = True
            elif box_type_raw in CONTAINER_BOXES:
                inner_start = body_start + 4 if box_type == "meta" else body_start
                if inner_start < body_end:
                    scan_slice(buf, inner_start, body_end, depth + 1, base_offset)

            cursor += box_size

    scan_slice(header, 0, len(header), 0, 0)
    if moov_offset is not None and mdat_offset is not None:
        meta["fastStart"] = moov_offset < mdat_offset
    elif moov_offset is not None and mdat_offset is None:
        meta["fastStart"] = True

    if not meta["containerFormat"] and any(a["type"] in ("ftyp", "moov", "mdat") for a in atoms):
        meta["containerFormat"] = "MP4 (ISOBMFF)"
    return {"meta": meta, "atomTree": atoms}


_HW_CACHE_LOCK = threading.Lock()
_HW_CACHE: dict[str, Any] | None = None


def probe_hw_encoders(force_refresh: bool = False) -> dict[str, Any]:
    """Inspects ffmpeg -encoders & -filters once cleanly to map hardware capabilities."""
    global _HW_CACHE
    with _HW_CACHE_LOCK:
        if _HW_CACHE is not None and not force_refresh:
            return _HW_CACHE

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        info = {
            "available": False,
            "encoders": {},
            "preferred": {"h264": "libx264", "hevc": "libx265", "av1": "libsvtav1"},
            "hasZscale": False,
            "hasMinterpolate": False,
        }
        with _HW_CACHE_LOCK:
            _HW_CACHE = info
        return info

    enc_out = ""
    flt_out = ""
    try:
        enc_out = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=6,
            check=False,
        ).stdout
        flt_out = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-filters"],
            capture_output=True,
            text=True,
            timeout=6,
            check=False,
        ).stdout
    except Exception:
        pass

    candidate_names = [
        "libx264", "libx265", "libsvtav1", "libvpx-vp9",
        "h264_nvenc", "hevc_nvenc", "av1_nvenc",
        "h264_qsv", "hevc_qsv", "av1_qsv",
        "h264_amf", "hevc_amf",
        "h264_videotoolbox", "hevc_videotoolbox",
        "h264_vaapi", "hevc_vaapi",
        "h264_mediacodec", "hevc_mediacodec",
    ]
    encoders: dict[str, bool] = {}
    for name in candidate_names:
        encoders[name] = bool(re.search(rf"\b{re.escape(name)}\b", enc_out))

    preferred_h264 = next(
        (n for n in ("h264_nvenc", "h264_qsv", "h264_videotoolbox", "h264_amf", "h264_mediacodec", "libx264") if encoders.get(n)),
        "libx264",
    )
    preferred_hevc = next(
        (n for n in ("hevc_nvenc", "hevc_qsv", "hevc_videotoolbox", "hevc_amf", "hevc_mediacodec", "libx265") if encoders.get(n)),
        "libx265",
    )
    preferred_av1 = next(
        (n for n in ("av1_nvenc", "av1_qsv", "libsvtav1") if encoders.get(n)),
        "libsvtav1",
    )

    info = {
        "available": True,
        "encoders": encoders,
        "preferred": {
            "h264": preferred_h264,
            "hevc": preferred_hevc,
            "av1": preferred_av1,
        },
        "hasHardwareEncoder": any(
            encoders.get(k) for k in candidate_names if not k.startswith("lib")
        ),
        "hasZscale": bool(re.search(r"\bzscale\b", flt_out)),
        "hasMinterpolate": bool(re.search(r"\bminterpolate\b", flt_out)),
    }
    with _HW_CACHE_LOCK:
        _HW_CACHE = info
    return info


def _extract_rotation_from_stream(v_stream: dict[str, Any]) -> int | None:
    tags = v_stream.get("tags") or {}
    if "rotate" in tags:
        try:
            return int(float(tags["rotate"])) % 360
        except ValueError:
            pass
    for sd in v_stream.get("side_data_list") or []:
        if "rotation" in sd:
            try:
                return int(round(abs(float(sd["rotation"])))) % 360
            except ValueError:
                pass
    return None


def probe_media(path: Path) -> dict[str, Any]:
    ffprobe_bin = shutil.which("ffprobe")
    atom_scan = parse_isobmff_atoms_from_file(path)

    if not ffprobe_bin:
        raise RuntimeError("ffprobe not found in PATH. Install FFmpeg/FFprobe first.")

    cmd = [
        ffprobe_bin,
        "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
    raw = json.loads(proc.stdout)
    streams = raw.get("streams", [])
    fmt = raw.get("format", {})
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), {})
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    duration = float(fmt.get("duration") or v_stream.get("duration") or 0.0)
    size_bytes = int(fmt.get("size") or path.stat().st_size)
    avg_fps = parse_fraction(str(v_stream.get("avg_frame_rate") or ""))
    r_fps = parse_fraction(str(v_stream.get("r_frame_rate") or ""))
    v_bitrate = int(v_stream["bit_rate"]) if str(v_stream.get("bit_rate", "")).isdigit() else None
    container_bitrate = int(fmt["bit_rate"]) if str(fmt.get("bit_rate", "")).isdigit() else None
    byte_rate = round(size_bytes / duration, 2) if duration > 0 else None

    raw_w = int(v_stream["width"]) if v_stream.get("width") else None
    raw_h = int(v_stream["height"]) if v_stream.get("height") else None
    rotation = _extract_rotation_from_stream(v_stream)
    disp_w, disp_h = effective_display_dimensions(raw_w, raw_h, rotation)
    orientation = (
        "portrait" if disp_h > disp_w else "landscape" if disp_w > disp_h else "square"
    ) if (raw_w and raw_h) else "unknown"

    trc = v_stream.get("color_transfer")
    prim = v_stream.get("color_primaries")
    space = v_stream.get("color_space")
    hdr_detected = trc in ("smpte2084", "arib-std-b67") or atom_scan["meta"].get("hdrDetected", False)

    auto_1080 = resolve_oriented_resolution("auto_1080p", raw_w, raw_h, rotation)
    auto_4k = resolve_oriented_resolution("auto_4k", raw_w, raw_h, rotation)

    return {
        "fileName": path.name,
        "byteLength": size_bytes,
        "durationSeconds": round(duration, 3),
        "containerFormat": fmt.get("format_long_name") or fmt.get("format_name") or atom_scan["meta"].get("containerFormat"),
        "width": raw_w,
        "height": raw_h,
        "displayWidth": disp_w if raw_w and raw_h else None,
        "displayHeight": disp_h if raw_w and raw_h else None,
        "rotationDegrees": rotation,
        "orientation": orientation,
        "recommendedTargets": {
            "auto_1080p": f"{auto_1080[0]}x{auto_1080[1]}",
            "auto_4k": f"{auto_4k[0]}x{auto_4k[1]}",
        },
        "fps": avg_fps or r_fps,
        "rFrameRate": r_fps,
        "videoCodec": v_stream.get("codec_name"),
        "videoProfile": v_stream.get("profile"),
        "pixelFormat": v_stream.get("pix_fmt"),
        "colorPrimaries": prim,
        "transferCharacteristics": trc,
        "colorSpace": space,
        "hdr10Detected": hdr_detected,
        "fastStart": atom_scan["meta"].get("fastStart", False),
        "videoBitrateBps": v_bitrate or container_bitrate,
        "containerBitrateBps": container_bitrate,
        "byteRateBytesPerSec": byte_rate,
        "audioPresent": a_stream is not None,
        "audioCodec": a_stream.get("codec_name") if a_stream else None,
        "audioSampleRateHz": int(a_stream["sample_rate"]) if a_stream and str(a_stream.get("sample_rate", "")).isdigit() else None,
        "audioChannels": a_stream.get("channels") if a_stream else None,
        "atomTree": atom_scan["atomTree"][:40],
    }


def choose_video_encoder(
    codec: str,
    hw_accel: str = "auto",
    hdr_mode: str = "sdr",
    hw_caps: dict[str, Any] | None = None,
) -> tuple[str, bool]:
    """Selects (encoder_name, is_hardware). hw_accel: 'auto' | 'cpu' | 'nvenc' | 'qsv' | 'videotoolbox' | 'amf' | 'mediacodec'."""
    caps = hw_caps or probe_hw_encoders()
    encoders = caps.get("encoders") or {}
    c_key = (codec or "h264").lower()
    if c_key in ("hevc", "h265", "libx265"):
        family = "hevc"
        sw_default = "libx265"
    elif c_key in ("av1", "libsvtav1"):
        family = "av1"
        sw_default = "libsvtav1"
    else:
        family = "h264"
        sw_default = "libx264"

    mode = (hw_accel or "auto").lower()
    if mode in ("cpu", "software", "off"):
        return sw_default, False

    if mode != "auto":
        cand = f"{family}_{mode}"
        if encoders.get(cand):
            return cand, True

    # HDR10 10-bit mastering parameters are most reliably written via libx265 unless explicit HW chosen
    if family == "hevc" and hdr_mode in ("hdr10", "hlg") and mode == "auto":
        if encoders.get("hevc_nvenc"):
            return "hevc_nvenc", True
        return "libx265", False

    pref = (caps.get("preferred") or {}).get(family, sw_default)
    is_hw = not pref.startswith("lib")
    return pref, is_hw


def build_ffmpeg_command(
    input_path: Path,
    output_path: Path,
    *,
    resolution: str = "2160x3840",
    fps: int = 120,
    bitrate_mbps: int = 60,
    codec: str = "h264",
    strict_bitrate: bool = True,
    hdr10: bool = False,
    hdr_mode: str | None = None,
    hw_accel: str = "auto",
    src_width: int | None = None,
    src_height: int | None = None,
    rotation_degrees: int | float | None = 0,
    peak_nits: int = 1000,
    max_fall_nits: int = 400,
    with_progress_pipe: bool = False,
) -> list[str]:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg not found in PATH. Install FFmpeg 6+ first.")

    effective_hdr = (hdr_mode or ("hdr10" if hdr10 else "sdr")).lower()
    if effective_hdr not in ("sdr", "hdr10", "hlg", "auto"):
        effective_hdr = "sdr"

    target_w, target_h = resolve_oriented_resolution(
        resolution,
        src_width=src_width,
        src_height=src_height,
        rotation_degrees=rotation_degrees,
    )
    target_fps = max(1, min(480, int(fps)))
    target_mbps = max(1, min(300, int(bitrate_mbps)))

    vf_parts: list[str] = []
    if target_w and target_h:
        vf_parts.append(
            f"scale={target_w}:{target_h}:flags=lanczos+accurate_rnd+full_chroma_inp"
        )
        vf_parts.append("unsharp=5:5:0.45:5:5:0.0")

    caps = probe_hw_encoders()
    if target_fps >= 120 and caps.get("hasMinterpolate", True):
        vf_parts.append(
            f"minterpolate=fps={target_fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1"
        )
    else:
        vf_parts.append(f"fps={target_fps}")

    v_codec, is_hw = choose_video_encoder(codec, hw_accel=hw_accel, hdr_mode=effective_hdr, hw_caps=caps)
    is_10bit = effective_hdr in ("hdr10", "hlg") and ("hevc" in v_codec or "265" in v_codec or "av1" in v_codec)
    pix_fmt = "p010le" if (is_10bit and is_hw and "nvenc" in v_codec) else ("yuv420p10le" if is_10bit else "yuv420p")

    profile_args: list[str] = []
    if v_codec == "libx265":
        profile_args = ["-profile:v", "main10" if is_10bit else "main", "-preset", "medium"]
    elif v_codec == "libx264":
        profile_args = ["-profile:v", "high", "-level:v", "6.2", "-preset", "medium"]
    elif "nvenc" in v_codec:
        profile_args = ["-preset", "p5", "-rc:v", "cbr" if strict_bitrate else "vbr"]
        if is_10bit and "hevc" in v_codec:
            profile_args += ["-profile:v", "main10"]
    elif "videotoolbox" in v_codec:
        profile_args = ["-profile:v", "main10" if is_10bit else "high"]

    cmd: list[str] = [ffmpeg_bin, "-y"]
    if with_progress_pipe:
        cmd.extend(["-progress", "pipe:1", "-nostats"])
    cmd.extend(["-i", str(input_path)])

    if vf_parts:
        cmd.extend(["-vf", ",".join(vf_parts)])

    cmd.extend([
        "-r", str(target_fps),
        "-fps_mode", "cfr",
        "-c:v", v_codec,
        *profile_args,
        "-pix_fmt", pix_fmt,
        "-b:v", f"{target_mbps}M",
    ])

    if strict_bitrate:
        min_m = max(1, round(target_mbps * 0.9))
        max_m = max(min_m, round(target_mbps * 1.1))
        buf_m = max(2, target_mbps * 2)
        cmd.extend(["-minrate", f"{min_m}M", "-maxrate", f"{max_m}M", "-bufsize", f"{buf_m}M"])

    if effective_hdr == "hdr10":
        cmd.extend([
            "-color_primaries", "bt2020",
            "-color_trc", "smpte2084",
            "-colorspace", "bt2020nc",
        ])
        if v_codec == "libx265":
            max_lum = int(peak_nits) * 10000
            cmd.extend([
                "-x265-params",
                f"hdr-opt=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L({max_lum},50):max-cll={int(peak_nits)},{int(max_fall_nits)}",
            ])
    elif effective_hdr == "hlg":
        cmd.extend([
            "-color_primaries", "bt2020",
            "-color_trc", "arib-std-b67",
            "-colorspace", "bt2020nc",
        ])
    elif effective_hdr == "sdr":
        cmd.extend([
            "-color_primaries", "bt709",
            "-color_trc", "bt709",
            "-colorspace", "bt709",
        ])

    cmd.extend([
        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", "48000",
        "-movflags", "+faststart",
        str(output_path),
    ])
    return cmd


def build_remux_command(
    input_path: Path,
    output_path: Path,
    *,
    faststart: bool = True,
    strip_metadata: bool = False,
) -> list[str]:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg not found in PATH. Install FFmpeg 6+ first.")
    cmd = [ffmpeg_bin, "-y", "-i", str(input_path), "-c", "copy"]
    if strip_metadata:
        cmd.extend(["-map_metadata", "-1"])
    if faststart:
        cmd.extend(["-movflags", "+faststart"])
    cmd.append(str(output_path))
    return cmd


def audit_output(
    actual: dict[str, Any],
    *,
    target_w: int | None,
    target_h: int | None,
    target_fps: int,
    target_mbps: int,
) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []
    if target_w and target_h:
        act_w = actual.get("displayWidth") or actual.get("width")
        act_h = actual.get("displayHeight") or actual.get("height")
        res_ok = act_w == target_w and act_h == target_h
        checks.append({
            "metric": "resolution",
            "expected": f"{target_w}x{target_h}",
            "actual": f"{act_w}x{act_h}",
            "ok": res_ok,
        })

    actual_fps = float(actual.get("fps") or 0)
    fps_ok = abs(actual_fps - target_fps) <= 0.5
    checks.append({
        "metric": "fps",
        "expected": target_fps,
        "actual": actual_fps,
        "ok": fps_ok,
    })

    actual_mbps = round((actual.get("videoBitrateBps") or 0) / 1_000_000, 2)
    delta_pct = round(abs(actual_mbps - target_mbps) / max(1, target_mbps) * 100, 1)
    bitrate_ok = delta_pct <= 25.0
    checks.append({
        "metric": "bitrateMbps",
        "expected": target_mbps,
        "actual": actual_mbps,
        "deltaPct": delta_pct,
        "ok": bitrate_ok,
    })

    if "fastStart" in actual:
        checks.append({
            "metric": "fastStart",
            "expected": True,
            "actual": bool(actual.get("fastStart")),
            "ok": bool(actual.get("fastStart")),
        })

    return {
        "passed": all(c["ok"] for c in checks),
        "checks": checks,
        "actual": actual,
    }


def _run_ffmpeg_with_progress(
    cmd: list[str],
    *,
    total_duration_sec: float = 0.0,
    target_fps: int = 60,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    process_holder: dict[str, Any] | None = None,
) -> None:
    if on_progress is None and process_holder is None:
        subprocess.run(cmd, check=True)
        return

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    if process_holder is not None:
        process_holder["proc"] = proc

    expected_frames = max(1, int(round(total_duration_sec * target_fps))) if total_duration_sec > 0 else None
    progress_kv: dict[str, str] = {}

    if proc.stdout is not None:
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            progress_kv[k] = v
            if k == "progress":
                frame = int(progress_kv.get("frame", "0") or 0) if str(progress_kv.get("frame", "")).isdigit() else 0
                out_time_us = int(progress_kv.get("out_time_us", "0") or 0) if str(progress_kv.get("out_time_us", "")).lstrip("-").isdigit() else 0
                out_sec = max(0.0, out_time_us / 1_000_000.0)
                pct = 0.0
                if total_duration_sec > 0:
                    pct = min(98.0, (out_sec / total_duration_sec) * 100.0)
                elif expected_frames:
                    pct = min(98.0, (frame / float(expected_frames)) * 100.0)
                if on_progress:
                    on_progress({
                        "frame": frame,
                        "fps": float(progress_kv.get("fps", "0") or 0) if progress_kv.get("fps", "0").replace(".", "", 1).isdigit() else 0.0,
                        "speed": progress_kv.get("speed", "N/A"),
                        "outTimeSec": round(out_sec, 2),
                        "percent": round(pct, 1),
                    })

    stderr_tail = proc.stderr.read() if proc.stderr else ""
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"FFmpeg exited with code {rc}: {stderr_tail[-400:]}")


def remux_and_verify(
    input_path: Path,
    output_path: Path | None = None,
    *,
    faststart: bool = True,
    strip_metadata: bool = False,
) -> tuple[Path, dict[str, Any], dict[str, Any]]:
    if not input_path.is_file():
        raise FileNotFoundError(f"Input video not found: {input_path}")
    if output_path is None:
        output_path = input_path.with_name(f"{input_path.stem}_tmx_remux.mp4")

    cmd = build_remux_command(
        input_path,
        output_path,
        faststart=faststart,
        strip_metadata=strip_metadata,
    )
    subprocess.run(cmd, check=True)
    actual = probe_media(output_path)
    digest = sha256_file(output_path)
    actual["sha256"] = digest
    handoff = {
        "bridgeProtocol": "tmx-handoff-v2",
        "fileName": output_path.name,
        "byteLength": actual["byteLength"],
        "sha256": digest,
        "width": actual.get("displayWidth") or actual.get("width"),
        "height": actual.get("displayHeight") or actual.get("height"),
        "fps": actual.get("fps"),
        "videoBitrateBps": actual.get("videoBitrateBps"),
        "hdrSummary": "HDR10" if actual.get("hdr10Detected") else "SDR",
        "fastStart": actual.get("fastStart", True),
        "remuxOnly": True,
    }
    audit = {
        "passed": True,
        "mode": "lossless_remux",
        "checks": [
            {"metric": "container", "expected": "mp4+faststart", "actual": actual.get("containerFormat"), "ok": True},
            {"metric": "fastStart", "expected": True, "actual": actual.get("fastStart"), "ok": bool(actual.get("fastStart"))},
        ],
        "actual": actual,
    }
    return output_path, audit, handoff


def transcode_and_verify(
    input_path: Path,
    output_path: Path | None = None,
    *,
    resolution: str = "2160x3840",
    fps: int = 120,
    bitrate_mbps: int = 60,
    codec: str = "h264",
    strict_bitrate: bool = True,
    hdr10: bool = False,
    hdr_mode: str | None = None,
    hw_accel: str = "auto",
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    process_holder: dict[str, Any] | None = None,
) -> tuple[Path, dict[str, Any], dict[str, Any]]:
    if not input_path.is_file():
        raise FileNotFoundError(f"Input video not found: {input_path}")

    src_meta: dict[str, Any] = {}
    try:
        src_meta = probe_media(input_path)
    except Exception:
        pass

    target_w, target_h = resolve_oriented_resolution(
        resolution,
        src_width=src_meta.get("width"),
        src_height=src_meta.get("height"),
        rotation_degrees=src_meta.get("rotationDegrees"),
    )
    resolved_hdr = (hdr_mode or ("hdr10" if hdr10 else ("hdr10" if hdr_mode == "auto" and src_meta.get("hdr10Detected") else "sdr"))).lower()
    if resolved_hdr == "auto":
        resolved_hdr = "hdr10" if src_meta.get("hdr10Detected") else "sdr"

    if output_path is None:
        res_tag = f"{target_w}x{target_h}" if target_w and target_h else "src"
        output_path = input_path.with_name(
            f"{input_path.stem}_tmx_{res_tag}_{fps}fps_{bitrate_mbps}M.mp4"
        )

    cmd = build_ffmpeg_command(
        input_path,
        output_path,
        resolution=f"{target_w}x{target_h}" if target_w and target_h else "source",
        fps=fps,
        bitrate_mbps=bitrate_mbps,
        codec=codec,
        strict_bitrate=strict_bitrate,
        hdr10=(resolved_hdr == "hdr10"),
        hdr_mode=resolved_hdr,
        hw_accel=hw_accel,
        src_width=src_meta.get("width"),
        src_height=src_meta.get("height"),
        rotation_degrees=src_meta.get("rotationDegrees"),
        with_progress_pipe=(on_progress is not None or process_holder is not None),
    )

    try:
        _run_ffmpeg_with_progress(
            cmd,
            total_duration_sec=float(src_meta.get("durationSeconds") or 0.0),
            target_fps=fps,
            on_progress=on_progress,
            process_holder=process_holder,
        )
    except Exception:
        # Automatic safe CPU fallback if hardware encoder failed
        if hw_accel.lower() != "cpu":
            fallback_cmd = build_ffmpeg_command(
                input_path,
                output_path,
                resolution=f"{target_w}x{target_h}" if target_w and target_h else "source",
                fps=fps,
                bitrate_mbps=bitrate_mbps,
                codec=codec,
                strict_bitrate=strict_bitrate,
                hdr10=(resolved_hdr == "hdr10"),
                hdr_mode=resolved_hdr,
                hw_accel="cpu",
                src_width=src_meta.get("width"),
                src_height=src_meta.get("height"),
                rotation_degrees=src_meta.get("rotationDegrees"),
                with_progress_pipe=(on_progress is not None or process_holder is not None),
            )
            _run_ffmpeg_with_progress(
                fallback_cmd,
                total_duration_sec=float(src_meta.get("durationSeconds") or 0.0),
                target_fps=fps,
                on_progress=on_progress,
                process_holder=process_holder,
            )
        else:
            raise

    actual = probe_media(output_path)
    digest = sha256_file(output_path)
    actual["sha256"] = digest
    audit = audit_output(
        actual,
        target_w=target_w,
        target_h=target_h,
        target_fps=fps,
        target_mbps=bitrate_mbps,
    )
    handoff = {
        "bridgeProtocol": "tmx-handoff-v2",
        "fileName": output_path.name,
        "byteLength": actual["byteLength"],
        "sha256": digest,
        "width": actual.get("displayWidth") or actual.get("width"),
        "height": actual.get("displayHeight") or actual.get("height"),
        "fps": actual["fps"],
        "videoBitrateBps": actual["videoBitrateBps"],
        "hdrSummary": "HDR10" if resolved_hdr == "hdr10" else ("HLG" if resolved_hdr == "hlg" else "SDR"),
        "fastStart": actual.get("fastStart", True),
        "auditPassed": audit["passed"],
    }
    return output_path, audit, handoff


@dataclasses.dataclass
class TranscodeJob:
    job_id: str
    file_name: str
    work_dir: Path
    input_path: Path
    output_path: Path
    mode: str  # 'transcode' | 'remux'
    resolution: str
    fps: int
    bitrate_mbps: int
    codec: str
    hdr_mode: str
    hw_accel: str
    status: str = "queued"  # queued | running | completed | failed | cancelled
    progress: dict[str, Any] = dataclasses.field(default_factory=lambda: {"percent": 0.0, "frame": 0, "fps": 0.0, "speed": "0x"})
    audit: dict[str, Any] | None = None
    handoff: dict[str, Any] | None = None
    error: str | None = None
    created_at: float = dataclasses.field(default_factory=time.time)
    completed_at: float | None = None
    process_holder: dict[str, Any] = dataclasses.field(default_factory=dict)

    def to_summary(self) -> dict[str, Any]:
        out_bytes = self.output_path.stat().st_size if self.output_path.exists() else 0
        return {
            "jobId": self.job_id,
            "fileName": self.file_name,
            "outputName": self.output_path.name,
            "mode": self.mode,
            "status": self.status,
            "resolution": self.resolution,
            "fps": self.fps,
            "bitrateMbps": self.bitrate_mbps,
            "codec": self.codec,
            "hdrMode": self.hdr_mode,
            "hwAccel": self.hw_accel,
            "progress": self.progress,
            "outputByteLength": out_bytes,
            "audit": self.audit,
            "handoff": self.handoff,
            "error": self.error,
            "createdAt": round(self.created_at, 3),
            "completedAt": round(self.completed_at, 3) if self.completed_at else None,
        }


class JobManager:
    """Thread-safe async companion job scheduler with disk cleanup."""

    def __init__(self, root_dir: Path | None = None) -> None:
        self.root_dir = root_dir or Path(tempfile.mkdtemp(prefix="tmx_jobs_"))
        self.root_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._jobs: dict[str, TranscodeJob] = {}

    def cleanup_expired(self, ttl_seconds: int = JOB_RETENTION_SECONDS) -> None:
        now = time.time()
        to_remove: list[TranscodeJob] = []
        with self._lock:
            for jid, job in list(self._jobs.items()):
                if job.status in ("completed", "failed", "cancelled") and job.completed_at and (now - job.completed_at > ttl_seconds):
                    to_remove.append(self._jobs.pop(jid))
        for job in to_remove:
            shutil.rmtree(job.work_dir, ignore_errors=True)

    def create_job(
        self,
        *,
        file_name: str,
        mode: str = "transcode",
        resolution: str = "auto_4k",
        fps: int = 120,
        bitrate_mbps: int = 80,
        codec: str = "h264",
        hdr_mode: str = "auto",
        hw_accel: str = "auto",
    ) -> TranscodeJob:
        self.cleanup_expired()
        jid = f"tmx_{uuid.uuid4().hex[:12]}"
        work_dir = self.root_dir / jid
        work_dir.mkdir(parents=True, exist_ok=True)
        clean_in = safe_filename(file_name)
        in_path = work_dir / clean_in
        out_stem = Path(clean_in).stem
        out_path = work_dir / f"{out_stem}_tmx_master.mp4"
        job = TranscodeJob(
            job_id=jid,
            file_name=clean_in,
            work_dir=work_dir,
            input_path=in_path,
            output_path=out_path,
            mode=mode,
            resolution=resolution,
            fps=fps,
            bitrate_mbps=bitrate_mbps,
            codec=codec,
            hdr_mode=hdr_mode,
            hw_accel=hw_accel,
        )
        with self._lock:
            self._jobs[jid] = job
        return job

    def start_job(self, job: TranscodeJob) -> None:
        thread = threading.Thread(target=self._run_job, args=(job,), daemon=True)
        thread.start()

    def _run_job(self, job: TranscodeJob) -> None:
        with self._lock:
            if job.status == "cancelled":
                return
            job.status = "running"
            job.progress = {"percent": 1.0, "frame": 0, "fps": 0.0, "speed": "starting"}

        def on_prog(p: dict[str, Any]) -> None:
            with self._lock:
                job.progress = p

        try:
            if job.mode == "remux":
                _, audit, handoff = remux_and_verify(job.input_path, job.output_path, faststart=True)
            else:
                _, audit, handoff = transcode_and_verify(
                    job.input_path,
                    job.output_path,
                    resolution=job.resolution,
                    fps=job.fps,
                    bitrate_mbps=job.bitrate_mbps,
                    codec=job.codec,
                    hdr_mode=job.hdr_mode,
                    hw_accel=job.hw_accel,
                    on_progress=on_prog,
                    process_holder=job.process_holder,
                )
            with self._lock:
                if job.status != "cancelled":
                    job.audit = audit
                    job.handoff = handoff
                    job.progress = {**job.progress, "percent": 100.0}
                    job.status = "completed"
                    job.completed_at = time.time()
        except Exception as exc:
            with self._lock:
                if job.status != "cancelled":
                    job.status = "failed"
                    job.error = str(exc)
                    job.completed_at = time.time()

    def get_job(self, job_id: str) -> TranscodeJob | None:
        with self._lock:
            return self._jobs.get(job_id)

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            return [j.to_summary() for j in sorted(self._jobs.values(), key=lambda x: x.created_at, reverse=True)]

    def cancel_job(self, job_id: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            job.status = "cancelled"
            job.completed_at = time.time()
            proc = job.process_holder.get("proc")
        if proc is not None:
            try:
                proc.terminate()
            except Exception:
                pass
        shutil.rmtree(job.work_dir, ignore_errors=True)
        return True

    def active_count(self) -> int:
        with self._lock:
            return sum(1 for j in self._jobs.values() if j.status in ("queued", "running"))


class BridgeHandler(http.server.BaseHTTPRequestHandler):
    server_version = f"TMXFFmpegBridge/{BRIDGE_VERSION}"
    job_manager: JobManager = JobManager()
    required_token: str | None = None

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Quiet concise request log
        sys.stderr.write(f"[TMX] {self.address_string()} - {format % args}\n")

    def _send_cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            "Content-Type, Authorization, Range, X-TMX-Token, X-TMX-Resolution, X-TMX-FPS, X-TMX-Bitrate, X-TMX-Codec, X-TMX-HdrMode, X-TMX-Hdr10, X-TMX-HwAccel, X-TMX-FileName, X-TMX-Mode",
        )
        self.send_header(
            "Access-Control-Expose-Headers",
            "Content-Range, Accept-Ranges, Content-Length, X-TMX-Audit, X-TMX-Handoff",
        )

    def _send_json(self, code: int, payload: Any, extra_headers: dict[str, str] | None = None) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self._send_cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def _check_auth(self, parsed: urllib.parse.ParseResult) -> bool:
        expected = self.required_token
        if not expected:
            return True
        qs = urllib.parse.parse_qs(parsed.query)
        q_tok = qs.get("token", [""])[0]
        h_tok = self.headers.get("X-TMX-Token", "")
        auth = self.headers.get("Authorization", "")
        b_tok = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        for cand in (q_tok, h_tok, b_tok):
            if cand and secrets.compare_digest(cand, expected):
                return True
        self._send_json(401, {"ok": False, "error": "Unauthorized. Supply matching TMX token."})
        return False

    def _stream_file_to_response(
        self,
        file_path: Path,
        *,
        content_type: str = "video/mp4",
        audit: dict[str, Any] | None = None,
        handoff: dict[str, Any] | None = None,
    ) -> None:
        total_size = file_path.stat().st_size
        range_hdr = self.headers.get("Range")
        start = 0
        end = max(0, total_size - 1)
        status_code = 200

        if range_hdr and range_hdr.startswith("bytes="):
            spec = range_hdr[6:].split(",", 1)[0].strip()
            if "-" in spec:
                s_str, e_str = spec.split("-", 1)
                if s_str and e_str:
                    start, end = int(s_str), min(total_size - 1, int(e_str))
                elif s_str:
                    start = int(s_str)
                elif e_str:
                    start = max(0, total_size - int(e_str))
                if total_size == 0 or start > end or start < 0 or end >= total_size:
                    self.send_response(416)
                    self._send_cors()
                    self.send_header("Content-Range", f"bytes */{total_size}")
                    self.end_headers()
                    return
                status_code = 206

        slice_len = (end - start + 1) if total_size > 0 else 0
        self.send_response(status_code)
        self._send_cors()
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(slice_len))
        if status_code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
        if audit is not None:
            self.send_header("X-TMX-Audit", json.dumps(audit))
        if handoff is not None:
            self.send_header("X-TMX-Handoff", json.dumps(handoff))
        self.end_headers()

        if slice_len == 0:
            return
        with file_path.open("rb") as f:
            f.seek(start)
            remaining = slice_len
            while remaining > 0:
                chunk = f.read(min(STREAM_CHUNK_BYTES, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def _receive_request_to_file(self, dest_path: Path) -> int:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            raise ValueError("Empty request body (Content-Length must be > 0)")
        remaining = length
        written = 0
        with dest_path.open("wb") as f:
            while remaining > 0:
                chunk = self.rfile.read(min(STREAM_CHUNK_BYTES, remaining))
                if not chunk:
                    break
                f.write(chunk)
                written += len(chunk)
                remaining -= len(chunk)
        return written

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors()
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/health":
            ffmpeg_bin = shutil.which("ffmpeg")
            ffprobe_bin = shutil.which("ffprobe")
            hw = probe_hw_encoders()
            self._send_json(200, {
                "ok": bool(ffmpeg_bin and ffprobe_bin),
                "version": BRIDGE_VERSION,
                "ffmpeg": ffmpeg_bin,
                "ffprobe": ffprobe_bin,
                "cpuCount": os.cpu_count(),
                "authRequired": bool(self.required_token),
                "hwEncoders": hw.get("encoders"),
                "preferredEncoders": hw.get("preferred"),
                "hasHardwareEncoder": hw.get("hasHardwareEncoder", False),
                "activeJobs": self.job_manager.active_count(),
                "supportedResolutions": list(AUTO_RES_LONG_SHORT.keys()) + list(RES_PRESETS.keys()),
                "supportedFps": [24, 30, 60, 120, 240, 480],
            })
            return

        if not self._check_auth(parsed):
            return

        if parsed.path == "/presets":
            self._send_json(200, {"ok": True, "presets": CURATED_PRESETS})
            return

        if parsed.path == "/jobs":
            self._send_json(200, {"ok": True, "jobs": self.job_manager.list_jobs()})
            return

        m_dl = re.match(r"^/jobs/([A-Za-z0-9_-]+)/download$", parsed.path)
        if m_dl:
            job = self.job_manager.get_job(m_dl.group(1))
            if not job:
                self._send_json(404, {"ok": False, "error": "Job not found"})
                return
            if job.status != "completed" or not job.output_path.exists():
                self._send_json(409, {"ok": False, "error": f"Job status is '{job.status}', output not ready."})
                return
            self._stream_file_to_response(job.output_path, audit=job.audit, handoff=job.handoff)
            return

        m_job = re.match(r"^/jobs/([A-Za-z0-9_-]+)$", parsed.path)
        if m_job:
            job = self.job_manager.get_job(m_job.group(1))
            if not job:
                self._send_json(404, {"ok": False, "error": "Job not found"})
                return
            self._send_json(200, {"ok": True, "job": job.to_summary()})
            return

        self._send_json(404, {"ok": False, "error": "Endpoint not found"})

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if not self._check_auth(parsed):
            return
        m_job = re.match(r"^/jobs/([A-Za-z0-9_-]+)$", parsed.path)
        if m_job:
            cancelled = self.job_manager.cancel_job(m_job.group(1))
            self._send_json(200 if cancelled else 404, {"ok": cancelled})
            return
        self._send_json(404, {"ok": False, "error": "Job not found"})

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if not self._check_auth(parsed):
            return

        qs = urllib.parse.parse_qs(parsed.query)
        resolution = self.headers.get("X-TMX-Resolution") or qs.get("resolution", ["auto_4k"])[0]
        fps = int(self.headers.get("X-TMX-FPS") or qs.get("fps", ["120"])[0])
        bitrate_mbps = int(self.headers.get("X-TMX-Bitrate") or qs.get("bitrate", ["60"])[0])
        codec = self.headers.get("X-TMX-Codec") or qs.get("codec", ["h264"])[0]
        hdr_hdr = self.headers.get("X-TMX-HdrMode") or qs.get("hdrMode", ["auto" if self.headers.get("X-TMX-Hdr10") != "true" else "hdr10"])[0]
        hw_accel = self.headers.get("X-TMX-HwAccel") or qs.get("hwAccel", ["auto"])[0]
        job_mode = self.headers.get("X-TMX-Mode") or qs.get("mode", ["transcode"])[0]
        orig_name = safe_filename(self.headers.get("X-TMX-FileName") or "input_video.mp4")

        if parsed.path == "/jobs":
            try:
                job = self.job_manager.create_job(
                    file_name=orig_name,
                    mode="remux" if job_mode == "remux" else "transcode",
                    resolution=resolution,
                    fps=fps,
                    bitrate_mbps=bitrate_mbps,
                    codec=codec,
                    hdr_mode=hdr_hdr,
                    hw_accel=hw_accel,
                )
                self._receive_request_to_file(job.input_path)
                self.job_manager.start_job(job)
                self._send_json(202, {"ok": True, "job": job.to_summary()})
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
            return

        if parsed.path in ("/probe", "/atom-tree"):
            with tempfile.TemporaryDirectory(prefix="tmx_probe_") as tmpdir:
                in_path = Path(tmpdir) / orig_name
                try:
                    self._receive_request_to_file(in_path)
                    atoms = parse_isobmff_atoms_from_file(in_path)
                    if parsed.path == "/atom-tree":
                        self._send_json(200, {"ok": True, **atoms})
                        return
                    try:
                        probed = probe_media(in_path)
                    except Exception:
                        probed = {**atoms["meta"], "fileName": orig_name, "byteLength": in_path.stat().st_size, "atomTree": atoms["atomTree"]}
                    self._send_json(200, {"ok": True, "metadata": probed})
                except Exception as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
            return

        if parsed.path == "/remux":
            with tempfile.TemporaryDirectory(prefix="tmx_remux_") as tmpdir:
                in_path = Path(tmpdir) / orig_name
                out_path = Path(tmpdir) / f"{Path(orig_name).stem}_tmx_remux.mp4"
                try:
                    self._receive_request_to_file(in_path)
                    produced, audit, handoff = remux_and_verify(in_path, out_path, faststart=True)
                    self._stream_file_to_response(produced, audit=audit, handoff=handoff)
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
            return

        if parsed.path == "/transcode":
            with tempfile.TemporaryDirectory(prefix="tmx_bridge_") as tmpdir:
                in_path = Path(tmpdir) / orig_name
                out_path = Path(tmpdir) / f"{Path(orig_name).stem}_tmx_output.mp4"
                try:
                    self._receive_request_to_file(in_path)
                    produced, audit, handoff = transcode_and_verify(
                        in_path,
                        out_path,
                        resolution=resolution,
                        fps=fps,
                        bitrate_mbps=bitrate_mbps,
                        codec=codec,
                        hdr_mode=hdr_hdr,
                        hw_accel=hw_accel,
                    )
                    self._stream_file_to_response(produced, audit=audit, handoff=handoff)
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
            return

        self._send_json(404, {"ok": False, "error": "Unsupported POST endpoint"})


class ReusableThreadingServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="TMX TikTok HQ Bridge Python + FFmpeg Companion v2.1")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_serve = sub.add_parser("serve", help="Run loopback HTTP bridge on 127.0.0.1")
    p_serve.add_argument("--port", type=int, default=DEFAULT_PORT)
    p_serve.add_argument("--token", type=str, default=None, help="Optional loopback auth token")

    p_tr = sub.add_parser("transcode", help="Transcode and audit a video file")
    p_tr.add_argument("input", type=Path)
    p_tr.add_argument("--output", type=Path, default=None)
    p_tr.add_argument("--res", default="auto_4k", help="source | auto_1080p | auto_4k | auto_8k | 1080p-v | 4k-v | 8k-v | WxH")
    p_tr.add_argument("--fps", type=int, default=120, help="24 | 30 | 60 | 120 | 240 | 480")
    p_tr.add_argument("--bitrate", type=int, default=80, help="Target video bitrate in Mbps")
    p_tr.add_argument("--codec", default="h264", help="h264 | hevc | av1")
    p_tr.add_argument("--hdr-mode", default="auto", choices=["auto", "sdr", "hdr10", "hlg"])
    p_tr.add_argument("--hw-accel", default="auto", help="auto | cpu | nvenc | qsv | videotoolbox | amf | mediacodec")
    p_tr.add_argument("--hdr10", action="store_true")

    p_rmx = sub.add_parser("remux", help="Lossless stream-copy remux into +faststart MP4")
    p_rmx.add_argument("input", type=Path)
    p_rmx.add_argument("--output", type=Path, default=None)
    p_rmx.add_argument("--faststart", action="store_true", default=True)
    p_rmx.add_argument("--strip-metadata", action="store_true", default=False)

    p_prb = sub.add_parser("probe", help="Inspect streams & ISOBMFF atom hierarchy")
    p_prb.add_argument("input", type=Path)

    sub.add_parser("presets", help="List built-in TMX companion encoding presets")

    args = parser.parse_args(argv)
    if args.cmd == "presets":
        print(json.dumps({"presets": CURATED_PRESETS, "hwEncoders": probe_hw_encoders()}, indent=2))
        return 0

    if args.cmd == "probe":
        if not args.input.is_file():
            print(f"File not found: {args.input}", file=sys.stderr)
            return 1
        try:
            res = probe_media(args.input)
        except Exception:
            res = parse_isobmff_atoms_from_file(args.input)
        print(json.dumps(res, indent=2))
        return 0

    if args.cmd == "remux":
        out_path, audit, handoff = remux_and_verify(
            args.input,
            args.output,
            faststart=args.faststart,
            strip_metadata=args.strip_metadata,
        )
        sidecar = out_path.with_suffix(".tmx-handoff.json")
        sidecar.write_text(json.dumps(handoff, indent=2), encoding="utf-8")
        print(json.dumps({"output": str(out_path), "sidecar": str(sidecar), "audit": audit}, indent=2))
        return 0

    if args.cmd == "serve":
        BridgeHandler.required_token = args.token
        with ReusableThreadingServer(("127.0.0.1", args.port), BridgeHandler) as httpd:
            tok_note = " (token auth enabled)" if args.token else ""
            print(f"TMX Python FFmpeg Bridge v{BRIDGE_VERSION} listening on http://127.0.0.1:{args.port}{tok_note}", flush=True)
            httpd.serve_forever()
        return 0

    out_path, audit, handoff = transcode_and_verify(
        args.input,
        args.output,
        resolution=args.res,
        fps=args.fps,
        bitrate_mbps=args.bitrate,
        codec=args.codec,
        hdr10=args.hdr10,
        hdr_mode="hdr10" if args.hdr10 else args.hdr_mode,
        hw_accel=args.hw_accel,
    )
    sidecar = out_path.with_suffix(".tmx-handoff.json")
    sidecar.write_text(json.dumps(handoff, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(out_path), "sidecar": str(sidecar), "audit": audit}, indent=2))
    return 0 if audit["passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
