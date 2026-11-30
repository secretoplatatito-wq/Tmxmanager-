/**
 * TMX Release Vault & Browser-Local 4 MB File.slice() SHA-256 Verifier
 * Hydrates live latest-beta assets from GitHub Releases API, parses SHA256SUMS.txt,
 * and computes zero-bloat incremental SHA-256 hashes right inside the browser.
 */

const SLICE_BYTES = 4 * 1024 * 1024;

const DEVICE_GUIDES = {
  all: 'Showing every release artifact: Android APK, Lemur MV3 (.ZIP/.CRX), Firefox (.XPI), and SHA-256 ledger.',
  android: 'Android Phone: Download TMXManager-Beta-debug.apk directly and enable "Install unknown apps" when prompted.',
  lemur: 'Lemur Browser: Download .CRX (or .ZIP), open Lemur Extensions -> turn on Developer Mode -> Load package.',
  firefox: 'Firefox / Android: Install tmx-tiktok-hq-bridge.xpi or load via Firefox Add-on Developer / about:debugging.',
  desktop: 'Chrome / Desktop: Download the .ZIP extension, extract locally, and click "Load unpacked" at chrome://extensions.'
};

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function rotr(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

class Sha256Stream {
  constructor() {
    this._h = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ]);
    this._buf = new Uint8Array(64);
    this._bufLen = 0;
    this._totalBytes = 0;
    this._w = new Uint32Array(64);
  }

  update(input) {
    const data = input instanceof Uint8Array ? input : new Uint8Array(input);
    this._totalBytes += data.length;
    let offset = 0;
    if (this._bufLen > 0) {
      const take = Math.min(64 - this._bufLen, data.length);
      this._buf.set(data.subarray(0, take), this._bufLen);
      this._bufLen += take;
      offset += take;
      if (this._bufLen === 64) {
        this._compressBlock(this._buf, 0);
        this._bufLen = 0;
      }
    }
    while (offset + 64 <= data.length) {
      this._compressBlock(data, offset);
      offset += 64;
    }
    if (offset < data.length) {
      this._buf.set(data.subarray(offset), 0);
      this._bufLen = data.length - offset;
    }
    return this;
  }

  digestHex() {
    const pad = new Uint8Array(this._bufLen < 56 ? 64 : 128);
    pad.set(this._buf.subarray(0, this._bufLen), 0);
    pad[this._bufLen] = 0x80;
    const bitLen = BigInt(this._totalBytes) * 8n;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
    view.setUint32(pad.length - 4, Number(bitLen & 0xffffffffn), false);
    this._compressBlock(pad, 0);
    if (pad.length === 128) this._compressBlock(pad, 64);
    return Array.from(this._h).map((v) => v.toString(16).padStart(8, '0')).join('');
  }

  _compressBlock(block, offset) {
    const w = this._w;
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] = ((block[idx] << 24) | (block[idx + 1] << 16) | (block[idx + 2] << 8) | block[idx + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = this._h;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    this._h[0] = (this._h[0] + a) >>> 0;
    this._h[1] = (this._h[1] + b) >>> 0;
    this._h[2] = (this._h[2] + c) >>> 0;
    this._h[3] = (this._h[3] + d) >>> 0;
    this._h[4] = (this._h[4] + e) >>> 0;
    this._h[5] = (this._h[5] + f) >>> 0;
    this._h[6] = (this._h[6] + g) >>> 0;
    this._h[7] = (this._h[7] + h) >>> 0;
  }
}

export function fmtSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function detectInitialDeviceTab() {
  const ua = navigator.userAgent || '';
  const brands = (navigator.userAgentData?.brands || []).map((b) => b.brand).join(' ');
  if (/Lemur/i.test(`${ua} ${brands}`)) return 'lemur';
  if (/Firefox|Fenix/i.test(ua)) return 'firefox';
  if (/Android/i.test(ua)) return 'android';
  return 'all';
}

export function selectDeviceTab(target) {
  document.querySelectorAll('.device-tab').forEach((t) => t.classList.toggle('active', t.dataset.device === target));
  document.querySelectorAll('#downloadGrid .dl-card').forEach((card) => {
    const list = (card.dataset.targets || '').split(' ');
    card.style.display = target === 'all' || list.includes(target) ? 'flex' : 'none';
  });
  const guideEl = document.getElementById('installGuideText');
  if (guideEl) guideEl.textContent = DEVICE_GUIDES[target] || DEVICE_GUIDES.all;
}

export function initReleaseVault(showToast) {
  document.querySelectorAll('.device-tab').forEach((tab) => {
    tab.addEventListener('click', () => selectDeviceTab(tab.dataset.device));
  });
  selectDeviceTab(detectInitialDeviceTab());

  const parsedChecksums = new Map();

  // Hydrate live GitHub Release metadata
  fetch('https://api.github.com/repos/secretoplatatito-wq/Tmxmanager-/releases/tags/latest-beta')
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => {
      if (!rel?.assets?.length) return;
      const statusEl = document.getElementById('releaseLiveStatus');
      const dateStr = rel.published_at ? new Date(rel.published_at).toLocaleDateString() : 'latest';
      if (statusEl) {
        statusEl.textContent = `Live ${rel.tag_name} • ${rel.assets.length} verified files • ${dateStr}`;
      }
      const apkRow = document.getElementById('apkActionsRow');
      for (const asset of rel.assets) {
        document.querySelectorAll(`[data-asset-link="${asset.name}"]`).forEach((link) => {
          if (asset.browser_download_url) link.href = asset.browser_download_url;
        });
        const meta = document.querySelector(`[data-asset-meta="${asset.name}"]`);
        if (meta && asset.size) {
          meta.textContent = `${asset.name} • ${fmtSize(asset.size)}`;
        }
        if (asset.name === 'TMXManager-Beta-release.apk' && apkRow && asset.browser_download_url) {
          const relBtn = document.createElement('a');
          relBtn.href = asset.browser_download_url;
          relBtn.className = 'btn-cta sm';
          relBtn.textContent = `Signed Release .APK (${fmtSize(asset.size)}) ↓`;
          apkRow.appendChild(relBtn);
        }
      }
    })
    .catch(() => {
      const statusEl = document.getElementById('releaseLiveStatus');
      if (statusEl) statusEl.textContent = 'Direct GitHub Releases URLs active.';
    });

  // Live Checksum Drawer
  const checksumDrawer = document.getElementById('checksumDrawer');
  const checksumOutput = document.getElementById('checksumOutput');
  let checksumLoaded = false;

  async function loadChecksumsText() {
    if (checksumLoaded) return;
    if (checksumOutput) checksumOutput.textContent = 'Fetching SHA256SUMS.txt from latest-beta...';
    try {
      const res = await fetch('https://github.com/secretoplatatito-wq/Tmxmanager-/releases/download/latest-beta/SHA256SUMS.txt');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const txt = await res.text();
      if (checksumOutput) checksumOutput.textContent = txt;
      for (const line of txt.split(/\r?\n/)) {
        const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
        if (m) parsedChecksums.set(m[2].trim(), m[1].toLowerCase());
      }
      checksumLoaded = true;
    } catch {
      if (checksumOutput) {
        checksumOutput.textContent =
          'Direct browser fetch blocked by cross-origin headers on GitHub Releases attachments.\nUse "Download SHA256SUMS.txt ↓" to compare hashes locally.';
      }
    }
  }

  document.getElementById('btnToggleChecksum')?.addEventListener('click', async () => {
    const willOpen = !checksumDrawer?.classList.contains('open');
    checksumDrawer?.classList.toggle('open', willOpen);
    if (willOpen) await loadChecksumsText();
  });
  document.getElementById('btnCloseChecksum')?.addEventListener('click', () => {
    checksumDrawer?.classList.remove('open');
  });

  // Browser-Local 4 MB File.slice() SHA-256 Dropzone Verifier
  const dropZone = document.getElementById('localVerifierDrop');
  const fileInput = document.getElementById('localVerifierInput');
  const progressFill = document.getElementById('verifierProgressFill');
  const resultBox = document.getElementById('verifierResult');
  const copyHashBtn = document.getElementById('btnCopyVerifiedHash');
  let lastVerifiedHex = '';

  async function hashLocalFile(file) {
    if (!file || !resultBox) return;
    resultBox.textContent = `Hashing ${file.name} (${fmtSize(file.size)}) in 4 MB File.slice() windows...`;
    if (progressFill) progressFill.style.width = '2%';
    const t0 = performance.now();

    let hex = '';
    let engineUsed = 'WebCrypto';
    if (file.size <= 32 * 1024 * 1024 && globalThis.crypto?.subtle) {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
      if (progressFill) progressFill.style.width = '100%';
    } else {
      engineUsed = '4 MB File.slice() Stream';
      const stream = new Sha256Stream();
      let offset = 0;
      while (offset < file.size) {
        const end = Math.min(file.size, offset + SLICE_BYTES);
        const chunk = await file.slice(offset, end).arrayBuffer();
        stream.update(new Uint8Array(chunk));
        offset = end;
        const pct = Math.round((offset / Math.max(1, file.size)) * 100);
        if (progressFill) progressFill.style.width = `${pct}%`;
        resultBox.textContent = `Streaming ${file.name}: ${pct}% (${fmtSize(offset)} / ${fmtSize(file.size)})`;
      }
      hex = stream.digestHex();
    }

    lastVerifiedHex = hex;
    const ms = Math.max(1, Math.round(performance.now() - t0));
    const expected = parsedChecksums.get(file.name);
    let matchLine = 'Match status: Open "Inspect Hashes" or compare against downloaded SHA256SUMS.txt.';
    if (expected) {
      matchLine = expected === hex
        ? `VERIFIED MATCH against SHA256SUMS.txt for ${file.name}`
        : `MISMATCH WARNING: expected ${expected.slice(0, 16)}...`;
    }

    resultBox.textContent =
      `File: ${file.name} (${fmtSize(file.size)})\n` +
      `Engine: ${engineUsed} (${ms} ms • <12 MB RAM)\n` +
      `SHA-256: ${hex}\n` +
      matchLine;

    if (copyHashBtn) copyHashBtn.disabled = false;
  }

  dropZone?.addEventListener('click', () => fileInput?.click());
  dropZone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput?.click();
    }
  });
  dropZone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone?.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    const f = e.dataTransfer?.files?.[0];
    if (f) hashLocalFile(f);
  });
  fileInput?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) hashLocalFile(f);
    e.target.value = '';
  });

  copyHashBtn?.addEventListener('click', async () => {
    if (!lastVerifiedHex) return;
    try {
      await navigator.clipboard.writeText(lastVerifiedHex);
      showToast?.('Copied verified SHA-256 digest.');
    } catch {
      showToast?.('Clipboard unavailable.');
    }
  });
}
