import http.client
import json
import struct
import tempfile
import threading
import unittest
from pathlib import Path
import sys

COMPANION_DIR = Path(__file__).resolve().parent.parent / "src" / "companion"
sys.path.insert(0, str(COMPANION_DIR))

import tmx_ffmpeg_bridge as bridge  # noqa: E402


def _make_box(box_type: bytes, payload: bytes) -> bytes:
    return struct.pack(">I4s", 8 + len(payload), box_type) + payload


class PythonBridgeTests(unittest.TestCase):
    def test_resolve_oriented_resolution_preserves_portrait_and_landscape(self):
        # Portrait 720x1280 -> auto_4k becomes 2160x3840 (never stretched to landscape)
        self.assertEqual(bridge.resolve_oriented_resolution("auto_4k", 720, 1280, 0), (2160, 3840))
        # Landscape 1920x1080 -> auto_4k becomes 3840x2160
        self.assertEqual(bridge.resolve_oriented_resolution("auto_4k", 1920, 1080, 0), (3840, 2160))
        # Landscape coded 1920x1080 rotated 90 deg -> portrait 2160x3840
        self.assertEqual(bridge.resolve_oriented_resolution("auto_4k", 1920, 1080, 90), (2160, 3840))
        # Auto 1080p matches orientation
        self.assertEqual(bridge.resolve_oriented_resolution("auto_1080p", 720, 1280, 0), (1080, 1920))
        self.assertEqual(bridge.resolve_oriented_resolution("auto_8k", 1920, 1080, 0), (7680, 4320))
        self.assertEqual(bridge.resolve_oriented_resolution("source", 1280, 720, 0), (None, None))

    def test_pure_python_isobmff_atom_scanner_detects_faststart_and_colr(self):
        ftyp = _make_box(b"ftyp", b"isom\x00\x00\x02\x00isommp41")
        mvhd_payload = struct.pack(">IIIIII", 0, 0, 0, 1000, 5000, 0) + b"\x00" * 76
        mvhd = _make_box(b"mvhd", mvhd_payload)
        colr = _make_box(b"colr", b"nclx" + struct.pack(">HHHB", 9, 16, 9, 0))
        moov = _make_box(b"moov", mvhd + colr)
        mdat = _make_box(b"mdat", b"\x00" * 64)

        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "sample_hdr.mp4"
            p.write_bytes(ftyp + moov + mdat)
            parsed = bridge.parse_isobmff_atoms_from_file(p)
            self.assertEqual(parsed["meta"]["majorBrand"], "isom")
            self.assertEqual(parsed["meta"]["durationSeconds"], 5.0)
            self.assertTrue(parsed["meta"]["fastStart"])
            self.assertTrue(parsed["meta"]["hdrDetected"])
            box_types = [a["type"] for a in parsed["atomTree"]]
            self.assertEqual(box_types[:4], ["ftyp", "moov", "mvhd", "colr"])

    def test_http_server_health_presets_atom_tree_and_auth(self):
        bridge.BridgeHandler.required_token = "secret123"
        server = bridge.ReusableThreadingServer(("127.0.0.1", 0), bridge.BridgeHandler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request("GET", "/health")
            r = conn.getresponse()
            self.assertEqual(r.status, 200)
            health = json.loads(r.read().decode("utf-8"))
            self.assertEqual(health["version"], bridge.BRIDGE_VERSION)
            self.assertTrue(health["authRequired"])

            # /presets requires token when token is enabled
            conn.request("GET", "/presets")
            r401 = conn.getresponse()
            r401.read()
            self.assertEqual(r401.status, 401)

            conn.request("GET", "/presets", headers={"Authorization": "Bearer secret123"})
            r_pre = conn.getresponse()
            self.assertEqual(r_pre.status, 200)
            presets = json.loads(r_pre.read().decode("utf-8"))
            self.assertGreaterEqual(len(presets["presets"]), 4)

            # /atom-tree parses uploaded MP4 bytes without needing ffprobe
            ftyp = _make_box(b"ftyp", b"mp42\x00\x00\x00\x00mp42isom")
            mdat = _make_box(b"mdat", b"\x11\x22\x33\x44")
            payload = ftyp + mdat
            conn.request(
                "POST",
                "/atom-tree",
                body=payload,
                headers={
                    "X-TMX-Token": "secret123",
                    "X-TMX-FileName": "probe_me.mp4",
                    "Content-Length": str(len(payload)),
                },
            )
            r_tree = conn.getresponse()
            self.assertEqual(r_tree.status, 200)
            tree_json = json.loads(r_tree.read().decode("utf-8"))
            self.assertTrue(tree_json["ok"])
            self.assertEqual(tree_json["meta"]["majorBrand"], "mp42")
        finally:
            bridge.BridgeHandler.required_token = None
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
