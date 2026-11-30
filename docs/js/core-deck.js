/**
 * TMX Control Console, HTML-PPT Slide Deck Navigation + Overview Grid,
 * Pipeline Bitrate & Chunk Estimator, Mode 1-4 Switcher, and Error Ledger.
 */

import {
  getPerfPreference,
  prefersReduced,
  setPerfPreference,
  updateDeviceLabels
} from './core-perf.js';

const MODES = {
  m1: {
    title: 'Original Byte Preservation',
    badge: '0 B DELTA',
    desc: 'Streams source bytes via 4 MB File.slice() windows for SHA-256 verification and attaches the untouched File object onto TikTok Studio using DataTransfer.',
    codec: 'Passthrough',
    color: 'Exact Source',
    fps: 'Native VFR/CFR',
    cmd: '# Mode 1: Bit-exact passthrough\nsha256_stream(file, 4_194_304) -> DataTransfer.items.add(file)'
  },
  m2: {
    title: 'High Quality SDR +Faststart',
    badge: 'BT.709 16M',
    desc: 'Color-managed H.264 High profile encode at 16 Mbps VBR with BT.709 signaling and +faststart moov atom placement.',
    codec: 'H.264 High',
    color: 'BT.709 yuv420p',
    fps: 'Source / 60 CFR',
    cmd: 'ffmpeg -i input.mp4 -c:v libx264 -profile:v high -b:v 16M -color_primaries bt709 -movflags +faststart out_sdr.mp4'
  },
  m3: {
    title: 'Genuine HDR10 HEVC Main10',
    badge: 'ANTI-FAKE HDR',
    desc: 'Encodes 10-bit HEVC Main10 BT.2020 + ST 2084 PQ with MaxCLL/MaxFALL only when genuine 10-bit or HDR source metadata is verified.',
    codec: 'HEVC Main10',
    color: 'BT.2020 PQ',
    fps: 'Source Preserved',
    cmd: 'ffmpeg -i input.mp4 -c:v libx265 -profile:v main10 -pix_fmt yuv420p10le -color_primaries bt2020 -color_trc smpte2084 out_hdr10.mp4'
  },
  m4: {
    title: 'Custom Bitrate & 120 FPS Lab',
    badge: 'MINTERPOLATE',
    desc: 'Configurable resolution, 8–30+ Mbps bitrate, H.264 / HEVC / AV1, and genuine minterpolate frame-rate synthesis.',
    codec: 'H.264 / HEVC / AV1',
    color: 'Custom Profile',
    fps: '24 / 30 / 60 / 120',
    cmd: 'ffmpeg -i input.mp4 -vf "minterpolate=fps=120:mi_mode=mci" -c:v libx265 -b:v 30M -movflags +faststart out_120.mp4'
  }
};

const ERROR_LEDGER = [
  { code: 'TMX-001', layer: 'Extension', title: 'UPLOAD_INPUT_NOT_FOUND', fix: 'Wait for TikTok Studio SPA to mount or tap Re-Scan inside the HUD / popup.' },
  { code: 'TMX-002', layer: 'Extension', title: 'SERVICE_WORKER_INTERRUPTED', fix: 'Auto-recovered on wake from chrome.storage.local; re-select source file and tap Resume.' },
  { code: 'TMX-003', layer: 'FFmpeg', title: 'UNSUPPORTED_CODEC (Fake HDR Block)', fix: 'Source lacks 10-bit PQ/HLG signaling. Use Mode 2 SDR or feed genuine 10-bit HDR input.' },
  { code: 'TMX-004', layer: 'Upload', title: 'RANGE_416_RESYNC', fix: 'Server offset mismatch; engine parses Range: bytes=0-N header and resumes sequentially.' },
  { code: 'TMX-005', layer: 'Android', title: 'THERMAL_THROTTLE_GUARD', fix: 'SoC thermal status rose; engine steps down or pauses before hardware encoder drops frames.' },
  { code: 'TMX-006', layer: 'Android', title: 'CODEC_INIT_FALLBACK', fix: 'Requested HEVC Main10 profile rejected by SoC; auto-falls back to verified BT.709 H.264.' },
  { code: 'TMX-007', layer: 'Extension', title: 'MOBILE_UA_DETECTED', fix: 'Turn on Lemur Desktop Site mode so TikTok Studio exposes full upload controls.' },
  { code: 'TMX-008', layer: 'Pipeline', title: 'CHUNK_CAP_1000_EXCEEDED', fix: 'Increase sequential upload chunk size toward 32–64 MB so part count stays <= 1,000.' }
];

export function createToastNotifier() {
  const toastEl = document.getElementById('tmxToast');
  let timer = null;
  return (msg) => {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(() => toastEl.classList.remove('show'), 2200);
  };
}

export function initDeckAndConsole({ onLightOverrideChange, onPerfSelected, showToast }) {
  const optionsDrawer = document.getElementById('optionsDrawer');
  const btnToggleOptions = document.getElementById('btnToggleOptions');
  const btnCloseOptions = document.getElementById('btnCloseOptions');

  function setOptionsOpen(open) {
    optionsDrawer?.classList.toggle('open', open);
    btnToggleOptions?.setAttribute('aria-expanded', String(open));
  }
  btnToggleOptions?.addEventListener('click', () => setOptionsOpen(!optionsDrawer?.classList.contains('open')));
  btnCloseOptions?.addEventListener('click', () => setOptionsOpen(false));

  // Performance tier chips
  const initialPerf = getPerfPreference();
  document.querySelectorAll('#perfModeGroup .opt-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.perf === initialPerf);
    chip.addEventListener('click', () => {
      setPerfPreference(chip.dataset.perf);
      document.querySelectorAll('#perfModeGroup .opt-chip').forEach((c) => c.classList.toggle('active', c === chip));
      onPerfSelected?.();
    });
  });

  // Theme selector (4 palettes)
  const savedTheme = localStorage.getItem('tmx_theme') || 'royal';
  document.body.setAttribute('data-theme', savedTheme);
  document.querySelectorAll('#themeGroup .opt-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.themeOpt === savedTheme);
    chip.addEventListener('click', () => {
      const t = chip.dataset.themeOpt;
      document.body.setAttribute('data-theme', t);
      localStorage.setItem('tmx_theme', t);
      document.querySelectorAll('#themeGroup .opt-chip').forEach((c) => c.classList.toggle('active', c === chip));
      showToast?.(`Theme: ${chip.textContent.trim()}`);
    });
  });

  // Light Rig override
  document.querySelectorAll('#lightColorGroup .opt-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#lightColorGroup .opt-chip').forEach((c) => c.classList.toggle('active', c === chip));
      onLightOverrideChange?.(chip.dataset.light);
    });
  });

  // Density selector
  const savedDensity = localStorage.getItem('tmx_density') || 'maximal';
  document.body.setAttribute('data-density', savedDensity);
  document.querySelectorAll('#densityGroup .opt-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.densityOpt === savedDensity);
    chip.addEventListener('click', () => {
      document.body.setAttribute('data-density', chip.dataset.densityOpt);
      localStorage.setItem('tmx_density', chip.dataset.densityOpt);
      document.querySelectorAll('#densityGroup .opt-chip').forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  // Slide Deck Bar, Overview Map [G], Speaker Brief [S]
  const deckNav = document.getElementById('deckNav');
  const presenterSheet = document.getElementById('presenterSheet');
  const presenterText = document.getElementById('presenterText');
  const overviewModal = document.getElementById('overviewModal');
  const overviewGrid = document.getElementById('overviewGrid');
  const slides = Array.from(document.querySelectorAll('section[data-slide]'));
  const navAnchors = Array.from(document.querySelectorAll('.nav-links a[data-nav]'));
  let activeSlideIdx = 0;

  function renderOverviewTiles() {
    if (!overviewGrid) return;
    overviewGrid.innerHTML = '';
    slides.forEach((sec, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `overview-tile${idx === activeSlideIdx ? ' is-current' : ''}`;
      const num = String(idx + 1).padStart(2, '0');
      const title = sec.querySelector('h1, h2')?.textContent?.trim() || sec.id;
      const brief = sec.dataset.brief || '';
      btn.innerHTML =
        `<div class="mono" style="font-size:10px;color:var(--accent-primary);margin-bottom:4px;">SLIDE ${num}</div>` +
        `<div style="font-family:var(--p-font-display);font-weight:700;font-size:1rem;margin-bottom:6px;">${title}</div>` +
        `<div style="font-size:12px;color:var(--ink-secondary);line-height:1.4;">${brief}</div>`;
      btn.addEventListener('click', () => {
        overviewModal?.classList.remove('open');
        jumpSlideTo(idx);
      });
      overviewGrid.appendChild(btn);
    });
  }

  function syncSlideIndicators(idx) {
    activeSlideIdx = idx;
    const counter = document.getElementById('deckCounter');
    if (counter) counter.textContent = `${String(idx + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`;
    if (presenterText && slides[idx]) presenterText.textContent = slides[idx].dataset.brief || '';
    const activeId = slides[idx]?.id;
    navAnchors.forEach((a) => a.classList.toggle('is-active', a.dataset.nav === activeId));
  }

  function jumpSlideTo(idx) {
    const clamped = Math.max(0, Math.min(slides.length - 1, idx));
    syncSlideIndicators(clamped);
    slides[clamped]?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth' });
  }

  function jumpSlide(delta) {
    jumpSlideTo(activeSlideIdx + delta);
  }

  document.querySelectorAll('#deckToggleGroup .opt-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const on = chip.dataset.deck === 'on';
      deckNav?.classList.toggle('visible', on);
      if (!on) presenterSheet?.classList.remove('open');
      document.querySelectorAll('#deckToggleGroup .opt-chip').forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  document.getElementById('deckPrev')?.addEventListener('click', () => jumpSlide(-1));
  document.getElementById('deckNext')?.addEventListener('click', () => jumpSlide(1));
  document.getElementById('btnOverviewGrid')?.addEventListener('click', () => {
    renderOverviewTiles();
    overviewModal?.classList.toggle('open');
  });
  document.getElementById('btnCloseOverview')?.addEventListener('click', () => overviewModal?.classList.remove('open'));
  overviewModal?.addEventListener('click', (e) => {
    if (e.target === overviewModal) overviewModal.classList.remove('open');
  });
  document.getElementById('btnPresenterNotes')?.addEventListener('click', () => {
    presenterSheet?.classList.toggle('open');
    syncSlideIndicators(activeSlideIdx);
  });
  document.getElementById('btnClosePresenter')?.addEventListener('click', () => presenterSheet?.classList.remove('open'));

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.key === 'o' || e.key === 'O') setOptionsOpen(!optionsDrawer?.classList.contains('open'));
    if (e.key === 'g' || e.key === 'G') {
      renderOverviewTiles();
      overviewModal?.classList.toggle('open');
    }
    if (e.key === 'Escape') {
      setOptionsOpen(false);
      presenterSheet?.classList.remove('open');
      overviewModal?.classList.remove('open');
    }
    if (deckNav?.classList.contains('visible')) {
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        jumpSlide(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        jumpSlide(-1);
      } else if (e.key === 's' || e.key === 'S') {
        presenterSheet?.classList.toggle('open');
      }
    }
  });

  let touchStartX = 0;
  let touchStartY = 0;
  window.addEventListener('touchstart', (e) => {
    if (!deckNav?.classList.contains('visible') || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }, { passive: true });
  window.addEventListener('touchend', (e) => {
    if (!deckNav?.classList.contains('visible') || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;
    if (Math.abs(dx) > 68 && Math.abs(dx) > Math.abs(dy) * 1.4) jumpSlide(dx < 0 ? 1 : -1);
  }, { passive: true });

  if ('IntersectionObserver' in window) {
    const slideIo = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) syncSlideIndicators(Number(entry.target.dataset.slide || 0));
      }
    }, { threshold: 0.35 });
    slides.forEach((s) => slideIo.observe(s));
  }

  // Processing Modes (1-4)
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const m = MODES[btn.dataset.mode];
      if (!m) return;
      document.getElementById('modeTitle').textContent = m.title;
      document.getElementById('modeBadge').textContent = m.badge;
      document.getElementById('modeDesc').textContent = m.desc;
      document.getElementById('modeCodec').textContent = m.codec;
      document.getElementById('modeColor').textContent = m.color;
      document.getElementById('modeFps').textContent = m.fps;
      document.getElementById('modeCmd').textContent = m.cmd;
    });
  });

  document.getElementById('btnCopyModeCmd')?.addEventListener('click', async () => {
    const txt = document.getElementById('modeCmd')?.textContent || '';
    try {
      await navigator.clipboard.writeText(txt);
      showToast?.('Copied pipeline command.');
    } catch {
      showToast?.('Clipboard unavailable.');
    }
  });

  // Pipeline Bitrate & Chunk Estimator Calculator
  const durInput = document.getElementById('estDurationSec');
  const mbpsInput = document.getElementById('estBitrateMbps');
  const chunkInput = document.getElementById('estChunkMb');

  function updateEstimator() {
    const dur = Number(durInput?.value || 90);
    const mbps = Number(mbpsInput?.value || 18);
    const chunkMb = Number(chunkInput?.value || 10);
    // Total size in MB: (Mbps * seconds / 8) + ~192kbps audio overhead
    const totalMb = ((mbps + 0.192) * dur) / 8;
    const totalGb = totalMb / 1024;
    const chunks = Math.max(1, Math.ceil(totalMb / chunkMb));
    const apiOk = totalGb <= 4.0;
    const chunkOk = chunks <= 1000;

    const durLbl = document.getElementById('estDurationVal');
    const mbpsLbl = document.getElementById('estBitrateVal');
    const chunkLbl = document.getElementById('estChunkVal');
    const outSize = document.getElementById('estOutSize');
    const outChunks = document.getElementById('estOutChunks');
    const outGuard = document.getElementById('estOutGuard');

    if (durLbl) durLbl.textContent = `${dur}s (${(dur / 60).toFixed(1)} min)`;
    if (mbpsLbl) mbpsLbl.textContent = `${mbps} Mbps`;
    if (chunkLbl) chunkLbl.textContent = `${chunkMb} MB`;
    if (outSize) outSize.textContent = totalGb >= 1 ? `${totalGb.toFixed(2)} GB` : `${totalMb.toFixed(1)} MB`;
    if (outChunks) outChunks.textContent = `${chunks} chunk${chunks > 1 ? 's' : ''}`;
    if (outGuard) {
      outGuard.textContent = !chunkOk
        ? 'Increase Chunk MB (>1,000 parts)'
        : !apiOk
        ? '4+ GB: Local Slice OK • API Capped'
        : 'Verified Safe (4 GB API + <=1,000 Parts)';
      outGuard.style.color = chunkOk && apiOk ? 'var(--status-good)' : 'var(--status-warn)';
    }
  }
  [durInput, mbpsInput, chunkInput].forEach((el) => el?.addEventListener('input', updateEstimator));
  updateEstimator();

  // Searchable Error Code Ledger
  const ledgerList = document.getElementById('errorLedgerGrid');
  const ledgerSearch = document.getElementById('ledgerSearch');
  let activeLayerFilter = 'all';

  function renderLedger() {
    if (!ledgerList) return;
    const q = (ledgerSearch?.value || '').trim().toLowerCase();
    ledgerList.innerHTML = '';
    const filtered = ERROR_LEDGER.filter((e) => {
      const layerOk = activeLayerFilter === 'all' || e.layer.toLowerCase() === activeLayerFilter;
      const qOk = !q || `${e.code} ${e.title} ${e.fix} ${e.layer}`.toLowerCase().includes(q);
      return layerOk && qOk;
    });
    if (!filtered.length) {
      ledgerList.innerHTML = '<div class="ledger-item mono" style="color:var(--ink-muted);">No matching diagnostic codes.</div>';
      return;
    }
    for (const item of filtered) {
      const card = document.createElement('div');
      card.className = 'ledger-item';
      card.innerHTML =
        `<div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;">` +
        `<span class="ledger-code">${item.code} • ${item.title}</span>` +
        `<span class="mono" style="font-size:10px;color:var(--ink-muted);">${item.layer}</span>` +
        `</div>` +
        `<div style="font-size:12.5px;color:var(--ink-secondary);">${item.fix}</div>`;
      ledgerList.appendChild(card);
    }
  }

  ledgerSearch?.addEventListener('input', renderLedger);
  document.querySelectorAll('[data-ledger-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeLayerFilter = btn.dataset.ledgerLayer;
      document.querySelectorAll('[data-ledger-layer]').forEach((b) => b.classList.toggle('active', b === btn));
      renderLedger();
    });
  });
  renderLedger();

  // Generic Copy Buttons
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.dataset.copy;
      const orig = btn.textContent;
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied ✓';
        showToast?.(`Copied: ${text}`);
        setTimeout(() => { btn.textContent = orig; }, 1400);
      } catch {
        btn.textContent = text;
      }
    });
  });

  updateDeviceLabels();
}
