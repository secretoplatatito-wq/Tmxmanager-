/**
 * TMX Core Performance Manager
 * Handles hardware tier detection (Auto / Phone Lite / Full 3D / 2D Zero),
 * rolling FPS watchdog auto-step-down on low-power devices, and coarse pointer state.
 */

export const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isCoarsePointer = window.matchMedia('(pointer: coarse)').matches;

const deviceRam = navigator.deviceMemory || 4;
const cpuCores = navigator.hardwareConcurrency || 4;
const autoIsLite =
  prefersReduced || isCoarsePointer || deviceRam <= 4 || cpuCores <= 4 || window.innerWidth < 900;

let perfPreference = localStorage.getItem('tmx_perf_mode') || 'auto';
let watchdogSteppedDown = false;
let fpsFrames = 0;
let fpsWindowStart = 0;
let lowFpsWindows = 0;

const listeners = new Set();

export function effectiveMode() {
  if (perfPreference === 'static') return 'static';
  if (perfPreference === 'lite') return 'lite';
  if (perfPreference === 'full') return 'full';
  if (watchdogSteppedDown) return 'lite';
  return autoIsLite ? 'lite' : 'full';
}

export function effectiveIsLite() {
  return effectiveMode() !== 'full';
}

export function getPerfPreference() {
  return perfPreference;
}

export function setPerfPreference(nextPref) {
  perfPreference = nextPref || 'auto';
  watchdogSteppedDown = false;
  lowFpsWindows = 0;
  localStorage.setItem('tmx_perf_mode', perfPreference);
  updateDeviceLabels();
  notifyListeners();
}

export function onPerfChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function notifyListeners() {
  const mode = effectiveMode();
  for (const cb of listeners) {
    try {
      cb(mode);
    } catch {
      // Ignore subscriber failure
    }
  }
}

export function reportFrameTick(nowMs) {
  if (perfPreference !== 'auto' || watchdogSteppedDown || effectiveMode() !== 'full') return;
  if (!fpsWindowStart) {
    fpsWindowStart = nowMs;
    fpsFrames = 0;
    return;
  }
  fpsFrames += 1;
  const elapsed = nowMs - fpsWindowStart;
  if (elapsed >= 1500) {
    const fps = (fpsFrames * 1000) / elapsed;
    fpsWindowStart = nowMs;
    fpsFrames = 0;
    if (fps < 34) {
      lowFpsWindows += 1;
      if (lowFpsWindows >= 2) {
        watchdogSteppedDown = true;
        updateDeviceLabels('FPS Watchdog engaged Phone Lite (smooth 60 FPS cap).');
        notifyListeners();
      }
    } else {
      lowFpsWindows = 0;
    }
  }
}

export function detectClientLabel() {
  const ua = navigator.userAgent || '';
  if (/Lemur/i.test(ua)) return 'Lemur Mobile';
  if (/Firefox|Fenix/i.test(ua)) return /Android/i.test(ua) ? 'Firefox Android' : 'Firefox Desktop';
  if (/Android/i.test(ua)) return 'Android Mobile';
  if (/iPhone|iPad/i.test(ua)) return 'iOS Mobile';
  return 'Desktop Browser';
}

export function updateDeviceLabels(customHint = null) {
  const mode = effectiveMode();
  const statDeviceEl = document.getElementById('statDevice');
  const deviceTierTag = document.getElementById('deviceTierTag');
  const perfStatusHint = document.getElementById('perfStatusHint');

  if (statDeviceEl) statDeviceEl.textContent = detectClientLabel();
  if (deviceTierTag) {
    deviceTierTag.textContent =
      mode === 'static' ? '2D ZERO-GPU' : mode === 'lite' ? 'PHONE LITE (60FPS)' : 'FULL 3D PBR';
  }
  if (perfStatusHint) {
    perfStatusHint.textContent =
      customHint ||
      (mode === 'static'
        ? 'Zero WebGL active: maximum battery & instant scroll.'
        : mode === 'lite'
        ? 'Phone Lite: capped DPR + low-poly chain for silky 60 FPS.'
        : 'Full 3D HDR: studio PMREM chrome reflections + wisps.');
  }
  document.body.setAttribute('data-perf', mode);
}
