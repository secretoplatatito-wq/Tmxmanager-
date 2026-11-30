/**
 * TMX WebGL Engine — Lazy Three.js Loader & Adaptive 80-Link Chrome Chain
 * Implements all 8 rules:
 * 1. TorusGeometry(0.5, 0.12) scaled y=1.6
 * 2. 80 links in 1 InstancedMesh (1 draw call)
 * 3. CatmullRomCurve3 closed path across sections
 * 4. Link i at t = (i/80 + offset) % 1 via getPointAt(t) & getTangentAt(t)
 * 5. Alternating 90-degree twist around tangent so links lock
 * 6. Scroll moves offset smoothly
 * 7. metalness: 1.0, roughness: 0.2 + PMREM studio environment map
 * 8. Light color transitions: white -> crimson -> purple -> cyan rgb(80,220,255)
 */

import {
  effectiveIsLite,
  effectiveMode,
  onPerfChange,
  prefersReduced,
  reportFrameTick
} from './core-perf.js';

export function initWebGLEngine() {
  const canvas = document.getElementById('tmx-webgl-canvas');
  const scrollProgressBar = document.getElementById('scrollProgress');
  const statChainEl = document.getElementById('statChain');
  const lightDotEl = document.getElementById('lightDot');

  let THREE = null;
  let renderer = null;
  let webglInitialized = false;
  let particleRef = null;
  let wispGroupRef = null;
  let rafId = null;
  let startLoopFn = null;

  let targetScroll = 0;
  let smoothScroll = 0;
  let lightOverride = 'auto';
  let ptrX = 0;
  let ptrY = 0;

  const HEX_MAP = {
    white: '#ffffff',
    crimson: '#ff2a4b',
    purple: '#a855f7',
    cyan: '#50dcff'
  };
  let targetColorKey = 'white';

  function updateScrollState() {
    const docH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    targetScroll = Math.min(1, Math.max(0, window.scrollY / docH));
    if (scrollProgressBar) scrollProgressBar.style.width = `${targetScroll * 100}%`;

    let key = lightOverride;
    if (key === 'auto') {
      if (targetScroll < 0.2) key = 'white';
      else if (targetScroll < 0.45) key = 'crimson';
      else if (targetScroll < 0.72) key = 'purple';
      else key = 'cyan';
    }
    targetColorKey = HEX_MAP[key] ? key : 'white';
    if (lightDotEl) lightDotEl.style.background = HEX_MAP[targetColorKey];
  }

  window.addEventListener('scroll', updateScrollState, { passive: true });
  updateScrollState();

  function setPointer(x, y) {
    ptrX = x;
    ptrY = y;
  }

  function setLightOverride(key) {
    lightOverride = key || 'auto';
    updateScrollState();
  }

  async function ensureThreeAndInit() {
    if (webglInitialized || effectiveMode() === 'static') return;
    webglInitialized = true;
    try {
      THREE = await import('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js');
    } catch {
      webglInitialized = false;
      return;
    }

    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: !effectiveIsLite(),
        alpha: true,
        powerPreference: effectiveIsLite() ? 'low-power' : 'high-performance'
      });
    } catch {
      renderer = null;
      return;
    }

    canvas?.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    });
    canvas?.addEventListener('webglcontextrestored', () => {
      if (!rafId && effectiveMode() !== 'static' && startLoopFn) startLoopFn();
    });

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.22;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
    camera.position.set(0, 0, 12.5);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color('#090414');
    const studioPanelGeo = new THREE.PlaneGeometry(18, 18);
    const addPanel = (col, mult, pos, rot) => {
      const m = new THREE.Mesh(
        studioPanelGeo,
        new THREE.MeshBasicMaterial({ color: new THREE.Color(col).multiplyScalar(mult), side: THREE.DoubleSide })
      );
      m.position.set(...pos);
      m.rotation.set(...rot);
      envScene.add(m);
    };
    addPanel('#ffffff', 2.6, [0, 14, 0], [Math.PI / 2, 0, 0]);
    addPanel('#c084fc', 2.3, [-14, 0, -6], [0, Math.PI / 2, 0]);
    addPanel('#50dcff', 1.9, [14, 0, -6], [0, -Math.PI / 2, 0]);
    addPanel('#ffffff', 1.4, [0, -14, 2], [-Math.PI / 2, 0, 0]);
    const envRT = pmrem.fromScene(envScene, 0.04);
    scene.environment = envRT.texture;
    pmrem.dispose();

    scene.add(new THREE.AmbientLight('#2e1065', 0.65));
    const keyLight = new THREE.DirectionalLight('#ffffff', 3.0);
    keyLight.position.set(6, 7, 9);
    scene.add(keyLight);

    const sectionLight = new THREE.PointLight('#ffffff', 40, 34, 1.4);
    sectionLight.position.set(2.5, 1.5, 6.2);
    scene.add(sectionLight);

    const COLOR_MAP = {
      white: new THREE.Color('#ffffff'),
      crimson: new THREE.Color('#ff2a4b'),
      purple: new THREE.Color('#a855f7'),
      cyan: new THREE.Color('rgb(80, 220, 255)')
    };

    // 80-Link Interlocked Chrome Chain (1 InstancedMesh Draw Call)
    const LINK_COUNT = 80;
    const liteStart = effectiveIsLite();
    const linkGeo = new THREE.TorusGeometry(0.5, 0.12, liteStart ? 10 : 18, liteStart ? 20 : 38);
    linkGeo.scale(1, 1.6, 1);

    const chromeMat = new THREE.MeshStandardMaterial({
      color: '#eef2ff',
      metalness: 1.0,
      roughness: 0.2,
      envMap: envRT.texture,
      envMapIntensity: 1.5
    });

    const chainMesh = new THREE.InstancedMesh(linkGeo, chromeMat, LINK_COUNT);
    chainMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(chainMesh);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-8.5, 6.0, -3.5),
      new THREE.Vector3(3.2, 3.6, -0.8),
      new THREE.Vector3(5.0, 0.4, 1.2),
      new THREE.Vector3(1.2, -2.4, -1.6),
      new THREE.Vector3(-4.4, -1.2, 0.8),
      new THREE.Vector3(-5.8, -5.0, -2.4),
      new THREE.Vector3(2.8, -5.8, -1.2),
      new THREE.Vector3(8.5, 2.0, -3.2)
    ], true, 'catmullrom', 0.5);

    const dummy = new THREE.Object3D();
    const posV = new THREE.Vector3();
    const tanV = new THREE.Vector3();
    const upV = new THREE.Vector3(0, 1, 0);
    const qAlign = new THREE.Quaternion();
    const qTwist = new THREE.Quaternion();

    // Sculpted Hero 3D TMX Glass Emblem
    const heroGroup = new THREE.Group();
    scene.add(heroGroup);

    const prismMat = new THREE.MeshPhysicalMaterial({
      color: '#d8b4fe',
      metalness: 0.26,
      roughness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      transparent: true,
      opacity: 0.85,
      envMap: envRT.texture,
      envMapIntensity: 1.9
    });
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.36, 0), prismMat);
    crystal.scale.set(1, 1.28, 1);
    heroGroup.add(crystal);

    const ringMat = new THREE.MeshStandardMaterial({
      color: '#f3e8ff',
      metalness: 1.0,
      roughness: 0.16,
      envMap: envRT.texture
    });
    const ring1 = new THREE.Mesh(new THREE.TorusGeometry(1.88, 0.042, 12, 56), ringMat);
    ring1.rotation.x = Math.PI * 0.34;
    heroGroup.add(ring1);

    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(2.14, 0.025, 10, 56), ringMat);
    ring2.rotation.y = Math.PI * 0.28;
    ring2.rotation.x = -Math.PI * 0.24;
    heroGroup.add(ring2);

    const coreOrb = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.5, 1),
      new THREE.MeshStandardMaterial({ color: '#a855f7', emissive: '#9333ea', emissiveIntensity: 2.1, roughness: 0.28 })
    );
    heroGroup.add(coreOrb);

    const wispGroup = new THREE.Group();
    const wispMat = new THREE.MeshBasicMaterial({
      color: '#c084fc',
      transparent: true,
      opacity: 0.06,
      depthWrite: false
    });
    const wisps = [];
    for (let w = 0; w < 6; w++) {
      const wisp = new THREE.Mesh(new THREE.CircleGeometry(0.75 + w * 0.14, 20), wispMat);
      wisp.position.set((Math.random() - 0.5) * 1.4, -0.8 + w * 0.5, -0.5);
      wisp.userData = { speed: 0.25 + Math.random() * 0.25, phase: w * 1.1 };
      wispGroup.add(wisp);
      wisps.push(wisp);
    }
    heroGroup.add(wispGroup);
    wispGroupRef = wispGroup;

    const pCount = 80;
    const pArr = new Float32Array(pCount * 3);
    for (let i = 0; i < pCount; i++) {
      pArr[i * 3] = (Math.random() - 0.5) * 16;
      pArr[i * 3 + 1] = (Math.random() - 0.5) * 12;
      pArr[i * 3 + 2] = (Math.random() - 0.5) * 6 - 1;
    }
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute('position', new THREE.BufferAttribute(pArr, 3));
    const pMat = new THREE.PointsMaterial({ size: 0.085, color: '#d8b4fe', transparent: true, opacity: 0.5 });
    const particles = new THREE.Points(particleGeo, pMat);
    scene.add(particles);
    particleRef = particles;

    function syncSizing() {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      syncTier();
      if (window.innerWidth < 960) {
        heroGroup.position.set(0, 1.45, -2.3);
        heroGroup.scale.setScalar(0.66);
      } else {
        heroGroup.position.set(2.9, 0.1, 0.6);
        heroGroup.scale.setScalar(1.0);
      }
    }
    window.addEventListener('resize', syncSizing);

    const clock = new THREE.Clock();

    function tick(nowMs) {
      if (document.hidden || effectiveMode() === 'static') {
        rafId = null;
        return;
      }
      rafId = requestAnimationFrame(tick);
      reportFrameTick(nowMs || performance.now());

      const elapsed = clock.getElapsedTime();
      smoothScroll += (targetScroll - smoothScroll) * 0.1;
      const offset = smoothScroll * 0.85 + (prefersReduced ? 0 : elapsed * 0.012);
      if (statChainEl) statChainEl.textContent = `t = ${(offset % 1).toFixed(3)}`;

      for (let i = 0; i < LINK_COUNT; i++) {
        const t = ((i / LINK_COUNT + offset) % 1 + 1) % 1;
        curve.getPointAt(t, posV);
        curve.getTangentAt(t, tanV).normalize();

        dummy.position.copy(posV);
        qAlign.setFromUnitVectors(upV, tanV);
        dummy.quaternion.copy(qAlign);
        if (i % 2 === 1) {
          qTwist.setFromAxisAngle(tanV, Math.PI / 2);
          dummy.quaternion.premultiply(qTwist);
        }
        dummy.scale.setScalar(0.5);
        dummy.updateMatrix();
        chainMesh.setMatrixAt(i, dummy.matrix);
      }
      chainMesh.instanceMatrix.needsUpdate = true;

      const tCol = COLOR_MAP[targetColorKey] || COLOR_MAP.white;
      sectionLight.color.lerp(tCol, 0.08);
      keyLight.color.lerp(tCol, 0.05);
      pMat.color.lerp(tCol, 0.06);

      if (!prefersReduced) {
        crystal.rotation.y = elapsed * 0.34 + ptrX * 0.28;
        crystal.rotation.x = Math.sin(elapsed * 0.45) * 0.15 + ptrY * 0.18;
        ring1.rotation.z = elapsed * 0.46;
        ring2.rotation.z = -elapsed * 0.32;
        coreOrb.rotation.y = -elapsed * 0.6;
        if (wispGroup.visible) {
          for (const w of wisps) {
            const cycle = ((elapsed * w.userData.speed + w.userData.phase) % 3) / 3;
            w.position.y = -0.8 + cycle * 3.1;
            w.scale.setScalar(0.8 + cycle * 0.65);
          }
        }
      }

      heroGroup.position.z = (window.innerWidth < 960 ? -2.3 : 0.6) - smoothScroll * 4.2;
      prismMat.opacity = Math.max(0.18, 0.85 - smoothScroll * 1.15);

      renderer.render(scene, camera);
    }

    startLoopFn = tick;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !rafId && effectiveMode() !== 'static') tick();
    });
    syncSizing();
  }

  function syncTier() {
    const mode = effectiveMode();
    if (mode === 'static') {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      return;
    }
    if (!webglInitialized) {
      ensureThreeAndInit();
      return;
    }
    if (!renderer) return;
    const lite = mode === 'lite';
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lite ? 1.15 : 1.75));
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (particleRef) particleRef.visible = !lite;
    if (wispGroupRef) wispGroupRef.visible = !lite;
    if (!rafId && !document.hidden && startLoopFn) startLoopFn();
  }

  onPerfChange(syncTier);
  if (effectiveMode() !== 'static') {
    ensureThreeAndInit();
  }

  return { setPointer, setLightOverride, syncTier };
}
