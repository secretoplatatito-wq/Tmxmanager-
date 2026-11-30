#!/usr/bin/env python3
"""
TMX TikTok HQ Bridge — Local Python + FFmpeg/FFprobe Companion Engine
Handles unsupported containers (MKV/AVI/FLV/TS/WMV/ProRes), genuine Lanczos/zscale
4K & 8K upscaling, genuine 120 / 240 / 480 FPS motion interpolation (CFR), locked target
bitrate/byte-rate encoding, post-encode ffprobe binary verification, and tmx-handoff-v2 export.

Usage:
  1) Serve local HTTP bridge for the TMX Browser Extension (loopback 127.0.0.1 only):
       python3 tmx_ffmpeg_bridge.py serve --port 8765
  2) Direct CLI transcode + verification:
       python3 tmx_ffmpeg_bridge.py transcode input.mkv --res 2160x3840 --fps 240 --bitrate 80 --codec hevc
"""

from __future__ import annotations

import argparse
import hashlib
import http.server
import json
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import urllib.parse
from pathlib import Path
from typing import Any


RES_PRESETS: dict[str, tuple[int, int]] = {
    "1080p-v": (1080, 1920),
    "1080p-h": (1920, 1080),
    "4k-v": (2160, 3840),
    "4k-h": (3840, 2160),
    "8k-v": (4320, 7680),
    "8k-h": (7680, 4320),
}


def parse_resolution(spec: str) -> tuple[int | None, int | None]:
    s = (spec or "source").strip().lower()
    if s == "source":
        return None, None
    if s in RES_PRESETS:
        return RES_PRESETS[s]
    if "x" in s:
        parts = s.split("x", 1)
        w, h = int(parts[0]), int(parts[1])
        if w > 0 and h > 0:
            return w - (w % 2), h - (h % 2)
    raise ValueError(f"Unsupported resolution spec: {spec}")


def parse_fraction(frac: str) -> float | None:
    if not frac or frac in ("0/0", "N/A"):
        return None
    if "/" in frac:
        num, den = frac.split("/", 1)
        d = float(den)
        return round(float(num) / d, 3) if d != 0 else None
    return round(float(frac), 3)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(4 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def probe_media(path: Path) -> dict[str, Any]:
    ffprobe_bin = shutil.which("ffprobe")
    if not ffprobe_bin:
        raise RuntimeError("ffprobe not found in PATH. Install FFmpeg/FFprobe first.")

    cmd = [
        ffprobe_bin,
        "-v",
        "quiet",
        "-print_format",
        "json",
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

    return {
        "fileName": path.name,
        "byteLength": size_bytes,
        "durationSeconds": round(duration, 3),
        "width": int(v_stream["width"]) if v_stream.get("width") else None,
        "height": int(v_stream["height"]) if v_stream.get("height") else None,
        "fps": avg_fps or r_fps,
        "rFrameRate": r_fps,
        "videoCodec": v_stream.get("codec_name"),
        "pixelFormat": v_stream.get("pix_fmt"),
        "videoBitrateBps": v_bitrate or container_bitrate,
        "containerBitrateBps": container_bitrate,
        "byteRateBytesPerSec": byte_rate,
        "audioPresent": a_stream is not None,
        "audioCodec": a_stream.get("codec_name") if a_stream else None,
    }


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
) -> list[str]:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg not found in PATH. Install FFmpeg 6+ first.")

    target_w, target_h = parse_resolution(resolution)
    target_fps = max(1, min(480, int(fps)))
    target_mbps = max(1, min(300, int(bitrate_mbps)))

    vf_parts: list[str] = []
    if target_w and target_h:
        vf_parts.append(
            f"scale={target_w}:{target_h}:flags=lanczos+accurate_rnd+full_chroma_inp"
        )
        vf_parts.append("unsharp=5:5:0.45:5:5:0.0")

    if target_fps >= 120:
        vf_parts.append(
            f"minterpolate=fps={target_fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1"
        )
    else:
        vf_parts.append(f"fps={target_fps}")

    codec_key = codec.lower()
    if codec_key in ("hevc", "h265", "libx265"):
        v_codec = "libx265"
        profile_args = ["-profile:v", "main10" if hdr10 else "main", "-level:v", "6.2"]
    elif codec_key in ("av1", "libsvtav1"):
        v_codec = "libsvtav1"
        profile_args = []
    else:
        v_codec = "libx264"
        profile_args = ["-profile:v", "high", "-level:v", "6.2"]

    pix_fmt = "yuv420p10le" if hdr10 and v_codec == "libx265" else "yuv420p"

    cmd = [
        ffmpeg_bin,
        "-y",
        "-i",
        str(input_path),
        "-vf",
        ",".join(vf_parts),
        "-r",
        str(target_fps),
        "-fps_mode",
        "cfr",
        "-c:v",
        v_codec,
        *profile_args,
        "-pix_fmt",
        pix_fmt,
        "-b:v",
        f"{target_mbps}M",
    ]

    if strict_bitrate:
        min_m = max(1, round(target_mbps * 0.9))
        max_m = max(min_m, round(target_mbps * 1.1))
        buf_m = max(2, target_mbps * 2)
        cmd.extend(["-minrate", f"{min_m}M", "-maxrate", f"{max_m}M", "-bufsize", f"{buf_m}M"])

    if hdr10:
        cmd.extend([
            "-color_primaries", "bt2020",
            "-color_trc", "smpte2084",
            "-colorspace", "bt2020nc",
        ])

    cmd.extend([
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(output_path),
    ])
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
    res_ok = True
    if target_w and target_h:
        res_ok = actual.get("width") == target_w and actual.get("height") == target_h
        checks.append({
            "metric": "resolution",
            "expected": f"{target_w}x{target_h}",
            "actual": f"{actual.get('width')}x{actual.get('height')}",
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

    return {
        "passed": all(c["ok"] for c in checks),
        "checks": checks,
        "actual": actual,
    }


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
) -> tuple[Path, dict[str, Any], dict[str, Any]]:
    if not input_path.is_file():
        raise FileNotFoundError(f"Input video not found: {input_path}")

    target_w, target_h = parse_resolution(resolution)
    if output_path is None:
        res_tag = f"{target_w}x{target_h}" if target_w and target_h else "src"
        output_path = input_path.with_name(
            f"{input_path.stem}_tmx_{res_tag}_{fps}fps_{bitrate_mbps}M.mp4"
        )

    cmd = build_ffmpeg_command(
        input_path,
        output_path,
        resolution=resolution,
        fps=fps,
        bitrate_mbps=bitrate_mbps,
        codec=codec,
        strict_bitrate=strict_bitrate,
        hdr10=hdr10,
    )
    subprocess.run(cmd, check=True)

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
        "width": actual["width"],
        "height": actual["height"],
        "fps": actual["fps"],
        "videoBitrateBps": actual["videoBitrateBps"],
        "hdrSummary": "HDR10" if hdr10 else "SDR",
        "auditPassed": audit["passed"],
    }
    return output_path, audit, handoff


class BridgeHandler(http.server.BaseHTTPRequestHandler):
    server_version = "TMXFFmpegBridge/2.0"

    def _send_cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            "Content-Type, X-TMX-Resolution, X-TMX-FPS, X-TMX-Bitrate, X-TMX-Codec, X-TMX-FileName",
        )
        self.send_header("Access-Control-Expose-Headers", "X-TMX-Audit, X-TMX-Handoff")

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors()
        self.end_headers()

    def do_GET(self) -> None:
        if self.path.startswith("/health"):
            ffmpeg_bin = shutil.which("ffmpeg")
            ffprobe_bin = shutil.which("ffprobe")
            payload = {
                "ok": bool(ffmpeg_bin and ffprobe_bin),
                "ffmpeg": ffmpeg_bin,
                "ffprobe": ffprobe_bin,
                "cpuCount": os.cpu_count(),
                "supportedResolutions": list(RES_PRESETS.keys()) + ["2160x3840", "3840x2160", "4320x7680", "7680x4320"],
                "supportedFps": [24, 30, 60, 120, 240, 480],
            }
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self._send_cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self.send_error(404, "Not found")

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/transcode":
            self.send_error(404, "Use POST /transcode")
            return

        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            self.send_error(400, "Empty request body")
            return

        qs = urllib.parse.parse_qs(parsed.query)
        resolution = self.headers.get("X-TMX-Resolution") or qs.get("resolution", ["2160x3840"])[0]
        fps = int(self.headers.get("X-TMX-FPS") or qs.get("fps", ["120"])[0])
        bitrate_mbps = int(self.headers.get("X-TMX-Bitrate") or qs.get("bitrate", ["60"])[0])
        codec = self.headers.get("X-TMX-Codec") or qs.get("codec", ["h264"])[0]
        orig_name = Path(self.headers.get("X-TMX-FileName") or "input_video.mp4").name

        with tempfile.TemporaryDirectory(prefix="tmx_bridge_") as tmpdir:
            in_path = Path(tmpdir) / orig_name
            out_path = Path(tmpdir) / "tmx_output.mp4"
            remaining = length
            with in_path.open("wb") as f:
                while remaining > 0:
                    chunk = self.rfile.read(min(4 * 1024 * 1024, remaining))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)

            try:
                produced, audit, handoff = transcode_and_verify(
                    in_path,
                    out_path,
                    resolution=resolution,
                    fps=fps,
                    bitrate_mbps=bitrate_mbps,
                    codec=codec,
                )
                out_bytes = produced.read_bytes()
            except Exception as exc:
                err_raw = json.dumps({"ok": False, "error": str(exc)}).encode("utf-8")
                self.send_response(500)
                self._send_cors()
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(err_raw)))
                self.end_headers()
                self.wfile.write(err_raw)
                return

            self.send_response(200)
            self._send_cors()
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(len(out_bytes)))
            self.send_header("X-TMX-Audit", json.dumps(audit))
            self.send_header("X-TMX-Handoff", json.dumps(handoff))
            self.end_headers()
            self.wfile.write(out_bytes)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="TMX TikTok HQ Bridge Python + FFmpeg Companion")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_serve = sub.add_parser("serve", help="Run loopback HTTP bridge on 127.0.0.1")
    p_serve.add_argument("--port", type=int, default=8765)

    p_tr = sub.add_parser("transcode", help="Transcode and audit a video file")
    p_tr.add_argument("input", type=Path)
    p_tr.add_argument("--output", type=Path, default=None)
    p_tr.add_argument("--res", default="2160x3840", help="source | 1080p-v | 4k-v | 8k-v | WxH")
    p_tr.add_argument("--fps", type=int, default=120, help="24 | 30 | 60 | 120 | 240 | 480")
    p_tr.add_argument("--bitrate", type=int, default=60, help="Target video bitrate in Mbps")
    p_tr.add_argument("--codec", default="h264", help="h264 | hevc | av1")
    p_tr.add_argument("--hdr10", action="store_true")

    args = parser.parse_args(argv)
    if args.cmd == "serve":
        with socketserver.ThreadingTCPServer(("127.0.0.1", args.port), BridgeHandler) as httpd:
            print(f"TMX Python FFmpeg Bridge listening on http://127.0.0.1:{args.port}", flush=True)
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
    )
    sidecar = out_path.with_suffix(".tmx-handoff.json")
    sidecar.write_text(json.dumps(handoff, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(out_path), "sidecar": str(sidecar), "audit": audit}, indent=2))
    return 0 if audit["passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
