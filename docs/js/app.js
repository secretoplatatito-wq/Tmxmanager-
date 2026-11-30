/**
 * TMXManager Website Entry Orchestrator
 * Separates DOM presentation, performance watchdog, release downloads, deck UI, and Three.js rendering.
 */

import { isCoarsePointer, prefersReduced, updateDeviceLabels } from './core-perf.js';
import { initReleaseVault } from './core-releases.js';
import { createToastNotifier, initDeckAndConsole } from './core-deck.js';
import { initWebGLEngine } from './core-webgl.js';

// 1. Preloader Curtain Dismissal
window.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => document.getElementById('preloader')?.classList.add('is-done'), 160);
});
setTimeout(() => document.getElementById('preloader')?.classList.add('is-done'), 1000);

// 2. Smooth IntersectionObserver Scroll Reveals
if (!prefersReduced && 'IntersectionObserver' in window) {
  document.documentElement.classList.add('reveal-ready');
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-in');
        io.unobserve(entry.target);
      }
    }
  }, { threshold: 0.08, rootMargin: '0px 0px -28px 0px' });
  document.querySelectorAll('.reveal').forEach((el) => io.observe(el));
}

// 3. Boot Modular Handlers
const showToast = createToastNotifier();
const webgl = initWebGLEngine();

initDeckAndConsole({
  showToast,
  onLightOverrideChange: (key) => webgl.setLightOverride(key),
  onPerfSelected: () => webgl.syncTier()
});

initReleaseVault(showToast);
updateDeviceLabels();

// 4. Desktop-Only Pointer Cursor Glow & Emblem Parallax
if (!isCoarsePointer) {
  window.addEventListener('pointermove', (e) => {
    document.documentElement.style.setProperty('--mx', `${e.clientX}px`);
    document.documentElement.style.setProperty('--my', `${e.clientY}px`);
    webgl.setPointer(
      (e.clientX / window.innerWidth) * 2 - 1,
      -(e.clientY / window.innerHeight) * 2 + 1
    );
  }, { passive: true });
}
