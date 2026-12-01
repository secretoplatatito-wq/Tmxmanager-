#!/usr/bin/env node
/**
 * TMX TikTok HQ Bridge — Unified MV3 Multi-Target Builder
 * Builds:
 *   - dist/lemur-chromium/ + dist/tmx-tiktok-hq-bridge-lemur.zip + dist/tmx-tiktok-hq-bridge-lemur.crx
 *   - dist/chrome/ + dist/tmx-tiktok-hq-bridge-chrome.zip
 *   - dist/firefox/ + dist/tmx-tiktok-hq-bridge.xpi
 *   - dist/source/
 * And syncs runtime/docs/icons into firefox-extension/ and packaged archives into app/src/main/assets/.
 * Zero external npm dependencies; deterministic PKZIP & self-signed CRX3 generation.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(__dirname, 'src');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const FIREFOX_SYNC_DIR = path.join(ROOT_DIR, 'firefox-extension');
const ASSETS_DIR = path.join(ROOT_DIR, 'app', 'src', 'main', 'assets');

const VERSION = '2.0.0';

function ensureIconsCopied() {
  const srcIcons = path.join(SRC_DIR, 'icons');
  const existingIcons = path.join(FIREFOX_SYNC_DIR, 'icons');
  if (!existsSync(srcIcons) && existsSync(existingIcons)) {
    mkdirSync(srcIcons, { recursive: true });
    cpSync(existingIcons, srcIcons, { recursive: true });
  }
}

export function createChromiumManifest(targetLabel = 'lemur-chromium') {
  return {
    manifest_version: 3,
    name: 'TMX TikTok HQ Bridge',
    short_name: 'TMX Bridge',
    version: VERSION,
    description:
      `Preserves original video bytes, inspects codec/HDR10/rotation atoms, verifies streaming SHA-256 up to 20 GB target, and bridges TikTok Studio uploads (${targetLabel}).`,
    icons: {
      48: 'icons/icon-48.png',
      96: 'icons/icon-96.png',
      128: 'icons/icon-128.png'
    },
    permissions: ['storage', 'activeTab'],
    host_permissions: ['https://www.tiktok.com/*', 'https://tiktok.com/*', 'http://127.0.0.1/*', 'http://localhost/*'],
    optional_host_permissions: [],
    action: {
      default_title: 'TMX TikTok HQ Bridge',
      default_popup: 'popup.html',
      default_icon: {
        48: 'icons/icon-48.png',
        96: 'icons/icon-96.png',
        128: 'icons/icon-128.png'
      }
    },
    background: {
      service_worker: 'background.js',
      type: 'module'
    },
    content_scripts: [
      {
        matches: ['https://www.tiktok.com/*', 'https://tiktok.com/*'],
        js: ['content-tiktok.js'],
        css: ['tiktok-upload-theme.css'],
        all_frames: true,
        run_at: 'document_start'
      }
    ],
    web_accessible_resources: [
      {
        resources: [
          'main-world-hook.js',
          'bridge-engine.js',
          'android-bridge-client.js',
          'diagnostics-engine.js',
          'ffmpeg-bridge.js',
          'mp4-muxer.js',
          'webcodecs-engine.js',
          'python-bridge.js',
          'companion/tmx_ffmpeg_bridge.py',
          'tiktok-upload-theme.css'
        ],
        matches: ['https://www.tiktok.com/*', 'https://tiktok.com/*']
      }
    ],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
    }
  };
}

export function createFirefoxManifest() {
  return {
    manifest_version: 3,
    name: 'TMX TikTok HQ Bridge',
    short_name: 'TMX Bridge',
    version: VERSION,
    description:
      'Preserves original video bytes, inspects codec/HDR10/rotation atoms, verifies streaming SHA-256, and bridges TikTok Studio uploads with TMXManager.',
    icons: {
      48: 'icons/icon-48.png',
      96: 'icons/icon-96.png',
      128: 'icons/icon-128.png'
    },
    permissions: ['storage', 'activeTab'],
    host_permissions: ['https://www.tiktok.com/*', 'https://tiktok.com/*', 'http://127.0.0.1/*', 'http://localhost/*'],
    optional_host_permissions: [],
    action: {
      default_title: 'TMX TikTok HQ Bridge',
      default_popup: 'popup.html',
      default_icon: {
        48: 'icons/icon-48.png',
        96: 'icons/icon-96.png',
        128: 'icons/icon-128.png'
      }
    },
    background: {
      scripts: ['background.js'],
      type: 'module'
    },
    content_scripts: [
      {
        matches: ['https://www.tiktok.com/*', 'https://tiktok.com/*'],
        js: ['content-tiktok.js'],
        css: ['tiktok-upload-theme.css'],
        all_frames: true,
        run_at: 'document_start'
      }
    ],
    web_accessible_resources: [
      {
        resources: [
          'main-world-hook.js',
          'bridge-engine.js',
          'android-bridge-client.js',
          'diagnostics-engine.js',
          'ffmpeg-bridge.js',
          'mp4-muxer.js',
          'webcodecs-engine.js',
          'python-bridge.js',
          'companion/tmx_ffmpeg_bridge.py',
          'tiktok-upload-theme.css'
        ],
        matches: ['https://www.tiktok.com/*', 'https://tiktok.com/*']
      }
    ],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
    },
    browser_specific_settings: {
      gecko: {
        id: 'tmx-tiktok-hq-bridge@tmxmanager.local',
        strict_min_version: '140.0',
        data_collection_permissions: {
          required: ['none']
        }
      },
      gecko_android: {
        strict_min_version: '142.0'
      }
    }
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectFilesRecursive(dir, baseDir = dir) {
  const entries = [];
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      entries.push(...collectFilesRecursive(full, baseDir));
    } else {
      entries.push({
        fullPath: full,
        relPath: path.relative(baseDir, full).replace(/\\/g, '/')
      });
    }
  }
  return entries;
}

export function buildZipBufferFromDir(dir) {
  const files = collectFilesRecursive(dir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = readFileSync(file.fullPath);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(file.relPath, 'utf8');

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, payload);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function encodeVarint(num) {
  const bytes = [];
  let n = num >>> 0;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function encodeLenDelimited(fieldNumber, payload) {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

/**
 * Generates a Chromium CRX3 container (self-signed local RSA-2048 dev key).
 * Format: 'Cr24' + uint32le(3) + uint32le(header.length) + CrxFileHeader + ZIP
 */
export function buildSelfSignedCrx3Buffer(zipBuffer) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048
  });
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const crxId = crypto.createHash('sha256').update(pubDer).digest().subarray(0, 16);
  const signedHeaderData = encodeLenDelimited(1, crxId);

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(signedHeaderData.length, 0);

  const signedPayload = Buffer.concat([
    Buffer.from('CRX3 SignedData\x00', 'utf8'),
    lenBuf,
    signedHeaderData,
    zipBuffer
  ]);

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signedPayload);
  const signature = signer.sign(privateKey);

  const proof = Buffer.concat([
    encodeLenDelimited(1, pubDer),
    encodeLenDelimited(2, signature)
  ]);

  const crxFileHeader = Buffer.concat([
    encodeLenDelimited(2, proof),
    encodeLenDelimited(10000, signedHeaderData)
  ]);

  const headerSizeBuf = Buffer.alloc(4);
  headerSizeBuf.writeUInt32LE(crxFileHeader.length, 0);
  const versionBuf = Buffer.alloc(4);
  versionBuf.writeUInt32LE(3, 0);

  return Buffer.concat([
    Buffer.from('Cr24', 'utf8'),
    versionBuf,
    headerSizeBuf,
    crxFileHeader,
    zipBuffer
  ]);
}

function copySrcTree(destDir) {
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  cpSync(SRC_DIR, destDir, { recursive: true });
}

export function buildAllTargets() {
  ensureIconsCopied();
  mkdirSync(DIST_DIR, { recursive: true });
  mkdirSync(ASSETS_DIR, { recursive: true });

  // 1. Lemur Android Chromium MV3
  const lemurDir = path.join(DIST_DIR, 'lemur-chromium');
  copySrcTree(lemurDir);
  writeFileSync(path.join(lemurDir, 'manifest.json'), JSON.stringify(createChromiumManifest('Lemur Mobile MV3'), null, 2) + '\n');
  const lemurZip = buildZipBufferFromDir(lemurDir);
  const lemurCrx = buildSelfSignedCrx3Buffer(lemurZip);
  writeFileSync(path.join(DIST_DIR, 'tmx-tiktok-hq-bridge-lemur.zip'), lemurZip);
  writeFileSync(path.join(DIST_DIR, 'tmx-tiktok-hq-bridge-lemur.crx'), lemurCrx);

  // 2. Chrome / Desktop Chromium MV3
  const chromeDir = path.join(DIST_DIR, 'chrome');
  copySrcTree(chromeDir);
  writeFileSync(path.join(chromeDir, 'manifest.json'), JSON.stringify(createChromiumManifest('Chrome MV3'), null, 2) + '\n');
  const chromeZip = buildZipBufferFromDir(chromeDir);
  writeFileSync(path.join(DIST_DIR, 'tmx-tiktok-hq-bridge-chrome.zip'), chromeZip);

  // 3. Firefox MV3 + sync firefox-extension/ (preserving firefox-extension/tests/)
  const firefoxDir = path.join(DIST_DIR, 'firefox');
  copySrcTree(firefoxDir);
  const ffManifest = JSON.stringify(createFirefoxManifest(), null, 2) + '\n';
  writeFileSync(path.join(firefoxDir, 'manifest.json'), ffManifest);
  const firefoxXpi = buildZipBufferFromDir(firefoxDir);
  writeFileSync(path.join(DIST_DIR, 'tmx-tiktok-hq-bridge.xpi'), firefoxXpi);

  // Sync shared runtime + Firefox manifest into firefox-extension/ without clobbering tests/
  mkdirSync(FIREFOX_SYNC_DIR, { recursive: true });
  for (const item of readdirSync(SRC_DIR)) {
    cpSync(path.join(SRC_DIR, item), path.join(FIREFOX_SYNC_DIR, item), { recursive: true });
  }
  writeFileSync(path.join(FIREFOX_SYNC_DIR, 'manifest.json'), ffManifest);

  // 4. Clean Source Snapshot
  const sourceOut = path.join(DIST_DIR, 'source');
  rmSync(sourceOut, { recursive: true, force: true });
  mkdirSync(sourceOut, { recursive: true });
  cpSync(SRC_DIR, path.join(sourceOut, 'src'), { recursive: true });
  cpSync(path.join(__dirname, 'build.mjs'), path.join(sourceOut, 'build.mjs'));
  if (existsSync(path.join(__dirname, 'tests'))) {
    cpSync(path.join(__dirname, 'tests'), path.join(sourceOut, 'tests'), { recursive: true });
  }

  // 5. Sync packaged extension artifacts into Android app assets
  writeFileSync(path.join(ASSETS_DIR, 'tmx-tiktok-hq-bridge.xpi'), firefoxXpi);
  writeFileSync(path.join(ASSETS_DIR, 'tmx-tiktok-hq-bridge.zip'), firefoxXpi);
  writeFileSync(path.join(ASSETS_DIR, 'tmx-tiktok-hq-bridge-lemur.zip'), lemurZip);
  writeFileSync(path.join(ASSETS_DIR, 'tmx-tiktok-hq-bridge-lemur.crx'), lemurCrx);

  return {
    lemurZipBytes: lemurZip.length,
    lemurCrxBytes: lemurCrx.length,
    chromeZipBytes: chromeZip.length,
    firefoxXpiBytes: firefoxXpi.length
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const summary = buildAllTargets();
  console.log('Built TMX TikTok HQ Bridge targets:', JSON.stringify(summary));
}
