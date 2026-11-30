/**
 * TMX TikTok HQ Bridge — Hardware-Accelerated WebCodecs + WebGL2 Spatial Upscaler (up to 4K/8K)
 * & Temporal Frame Interpolator (up to 120 / 240 / 480 FPS) + Post-Encode Binary Spec Auditor.
 * Zero external CDN dependencies; uses native device MediaCodec via Chromium WebCodecs.
 */

import { Mp4Muxer } from './mp4-muxer.js';
import { inspectBinaryMediaHeader, verifyMediaTargetMatch } from './bridge-engine.js';

export const RESOLUTION_PRESETS = Object.freeze({
  source: { label: 'Source (Keep Original)', width: null, height: null },
  '1080x1920': { label: '1080×1920 (Full HD 9:16)', width: 1080, height: 1920 },
  '1920x1080': { label: '1920×1080 (Full HD 16:9)', width: 1920, height: 1080 },
  '2160x3840': { label: '2160×3840 (4K UHD 9:16)', width: 2160, height: 3840 },
  '3840x2160': { label: '3840×2160 (4K UHD 16:9)', width: 3840, height: 2160 },
  '4320x7680': { label: '4320×7680 (8K UHD 9:16)', width: 4320, height: 7680 },
  '7680x4320': { label: '7680×4320 (8K UHD 16:9)', width: 7680, height: 4320 }
});

export const FPS_CHOICES = Object.freeze([24, 30, 60, 120, 240, 480]);

const CODEC_STRINGS = Object.freeze({
  h264: ['avc1.64003e', 'avc1.640034', 'avc1.640033', 'avc1.4d402a'],
  hevc: ['hvc1.1.6.L186.B0', 'hev1.1.6.L186.B0', 'hvc1.1.6.L153.B0', 'hvc1.2.4.L153.B0'],
  vp9: ['vp09.00.62.08', 'vp09.00.51.08', 'vp09.00.41.08'],
  av1: ['av01.0.19M.08', 'av01.0.13M.08', 'av01.0.08M.08']
});

export function resolveTargetDimensions(preset, sourceWidth, sourceHeight) {
  if (preset && preset !== 'source' && RESOLUTION_PRESETS[preset]?.width) {
    return {
      width: RESOLUTION_PRESETS[preset].width,
      height: RESOLUTION_PRESETS[preset].height
    };
  }
  if (preset && /^\d+x\d+$/.test(preset)) {
    const [w, h] = preset.split('x').map(Number);
    if (w > 0 && h > 0) return { width: w - (w % 2), height: h - (h % 2) };
  }
  const w = Math.max(2, (sourceWidth || 1080) - ((sourceWidth || 1080) % 2));
  const h = Math.max(2, (sourceHeight || 1920) - ((sourceHeight || 1920) % 2));
  return { width: w, height: h };
}

export async function findSupportedEncoderConfig({
  codec = 'h264',
  width,
  height,
  fps,
  bitrateMbps,
  strictBitrate = true
}) {
  if (typeof globalThis.VideoEncoder?.isConfigSupported !== 'function') {
    return { supported: false, reason: 'WebCodecs VideoEncoder unavailable in this browser context.' };
  }

  const candidates = CODEC_STRINGS[codec] || CODEC_STRINGS.h264;
  const accelModes = ['prefer-hardware', 'no-preference', 'prefer-software'];
  const bitrateBps = Math.round(Math.max(1, Number(bitrateMbps || 18)) * 1_000_000);

  for (const hardwareAcceleration of accelModes) {
    for (const codecStr of candidates) {
      const cfg = {
        codec: codecStr,
        width,
        height,
        bitrate: bitrateBps,
        framerate: fps,
        bitrateMode: strictBitrate ? 'constant' : 'variable',
        latencyMode: 'quality',
        hardwareAcceleration
      };
      if (codec === 'h264') cfg.avc = { format: 'avc' };
      if (codec === 'hevc') cfg.hevc = { format: 'hevc' };

      try {
        const res = await globalThis.VideoEncoder.isConfigSupported(cfg);
        if (res?.supported) {
          return {
            supported: true,
            codecString: codecStr,
            hardwareAcceleration,
            config: res.config || cfg
          };
        }
      } catch {
        // Try next codec level / acceleration hint
      }
    }
  }

  return {
    supported: false,
    reason: `Device WebCodecs VideoEncoder rejected ${codec.toUpperCase()} at ${width}x${height} @ ${fps} FPS (${bitrateMbps} Mbps).`
  };
}

export async function probeWebCodecsCapabilityMatrix() {
  const available = typeof globalThis.VideoEncoder?.isConfigSupported === 'function';
  if (!available) {
    return { available: false, matrix: [], maxSupportedTier: 'Unavailable' };
  }

  const targets = [
    { label: '1080p 60fps', width: 1080, height: 1920, fps: 60, bitrateMbps: 18 },
    { label: '1080p 120fps', width: 1080, height: 1920, fps: 120, bitrateMbps: 30 },
    { label: '4K 60fps', width: 2160, height: 3840, fps: 60, bitrateMbps: 45 },
    { label: '4K 120fps', width: 2160, height: 3840, fps: 120, bitrateMbps: 80 },
    { label: '4K 240fps', width: 2160, height: 3840, fps: 240, bitrateMbps: 120 },
    { label: '8K 60fps', width: 4320, height: 7680, fps: 60, bitrateMbps: 100 },
    { label: '8K 120fps', width: 4320, height: 7680, fps: 120, bitrateMbps: 160 },
    { label: '8K 240fps', width: 4320, height: 7680, fps: 240, bitrateMbps: 220 },
    { label: '8K 480fps', width: 4320, height: 7680, fps: 480, bitrateMbps: 260 }
  ];

  const matrix = [];
  let maxTier = 'None';
  for (const t of targets) {
    const h264 = await findSupportedEncoderConfig({ codec: 'h264', ...t });
    const hevc = await findSupportedEncoderConfig({ codec: 'hevc', ...t });
    const vp9 = await findSupportedEncoderConfig({ codec: 'vp9', ...t });
    const supportedAny = h264.supported || hevc.supported || vp9.supported;
    if (supportedAny) maxTier = t.label;
    matrix.push({
      ...t,
      h264: h264.supported,
      hevc: hevc.supported,
      vp9: vp9.supported,
      accel: hevc.hardwareAcceleration || h264.hardwareAcceleration || vp9.hardwareAcceleration || 'unsupported'
    });
  }

  return { available: true, matrix, maxSupportedTier: maxTier };
}

class WebGl2UpscalerRenderer {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.canvas = typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });

    this.gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      desynchronized: true,
      powerPreference: 'high-performance'
    });
    this.ctx2d = this.gl ? null : this.canvas.getContext('2d');
    this.prevTex = null;
    this.currTex = null;

    if (this.gl) {
      this._initGl();
    }
  }

  _initGl() {
    const gl = this.gl;
    const vsSrc = `#version 300 es
      in vec2 aPos;
      out vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        vUv.y = 1.0 - vUv.y;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }`;
    const fsSrc = `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uPrev;
      uniform sampler2D uCurr;
      uniform float uBlend;
      uniform vec2 uTexel;
      uniform float uSharpness;
      out vec4 outColor;

      vec3 sampleSharpen(sampler2D tex, vec2 uv) {
        vec3 c = texture(tex, uv).rgb;
        vec3 n = texture(tex, uv + vec2(0.0, -uTexel.y)).rgb;
        vec3 s = texture(tex, uv + vec2(0.0, uTexel.y)).rgb;
        vec3 e = texture(tex, uv + vec2(uTexel.x, 0.0)).rgb;
        vec3 w = texture(tex, uv + vec2(-uTexel.x, 0.0)).rgb;
        vec3 blur = (n + s + e + w) * 0.25;
        return clamp(c + (c - blur) * uSharpness, 0.0, 1.0);
      }

      void main() {
        vec3 a = sampleSharpen(uPrev, vUv);
        vec3 b = sampleSharpen(uCurr, vUv);
        outColor = vec4(mix(a, b, uBlend), 1.0);
      }`;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(s) || 'Shader error');
      }
      return s;
    };

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    this.program = prog;

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const makeTex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    };
    this.prevTex = makeTex();
    this.currTex = makeTex();

    this.uPrev = gl.getUniformLocation(prog, 'uPrev');
    this.uCurr = gl.getUniformLocation(prog, 'uCurr');
    this.uBlend = gl.getUniformLocation(prog, 'uBlend');
    this.uTexel = gl.getUniformLocation(prog, 'uTexel');
    this.uSharpness = gl.getUniformLocation(prog, 'uSharpness');
  }

  uploadPrev(source) {
    if (!this.gl) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.prevTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  uploadCurr(source, srcW, srcH) {
    this.srcW = srcW || this.width;
    this.srcH = srcH || this.height;
    if (!this.gl) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.currTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  render(videoEl, blendFactor = 1.0, sharpness = 0.28) {
    if (this.gl) {
      const gl = this.gl;
      gl.viewport(0, 0, this.width, this.height);
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.prevTex);
      gl.uniform1i(this.uPrev, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.currTex);
      gl.uniform1i(this.uCurr, 1);
      gl.uniform1f(this.uBlend, blendFactor);
      gl.uniform2f(this.uTexel, 1 / Math.max(1, this.srcW || this.width), 1 / Math.max(1, this.srcH || this.height));
      gl.uniform1f(this.uSharpness, sharpness);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (this.ctx2d) {
      this.ctx2d.imageSmoothingEnabled = true;
      this.ctx2d.imageSmoothingQuality = 'high';
      this.ctx2d.drawImage(videoEl, 0, 0, this.width, this.height);
    }
    return this.canvas;
  }

  dispose() {
    if (this.gl) {
      this.gl.deleteTexture(this.prevTex);
      this.gl.deleteTexture(this.currTex);
      this.gl.deleteProgram(this.program);
    }
  }
}

function loadVideoElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';

    const cleanup = () => {
      video.onerror = null;
      video.onloadeddata = null;
    };

    video.onerror = () => {
      cleanup();
      URL.revokeObjectURL(url);
      reject(new Error(`Browser media decoder cannot open "${file.name}". Use the Local Python FFmpeg Companion to bypass container limits.`));
    };

    video.onloadedmetadata = () => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        cleanup();
        URL.revokeObjectURL(url);
        reject(new Error('Video duration is invalid or unseekable in browser decoder.'));
        return;
      }
      resolve({ video, url });
    };

    video.src = url;
  });
}

function seekVideo(video, timeSeconds) {
  return new Promise((resolve, reject) => {
    const target = Math.max(0, Math.min(video.duration - 0.001, timeSeconds));
    if (Math.abs(video.currentTime - target) < 0.0005 && video.readyState >= 2) {
      resolve();
      return;
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      resolve();
    };
    const onErr = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      reject(new Error(`Video seek failed at ${target.toFixed(3)}s.`));
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onErr, { once: true });
    video.currentTime = target;
  });
}

/**
 * Performs genuine browser-native WebGL2 spatial upscaling (up to 4K / 8K) +
 * temporal sub-frame synthesis (24..480 FPS) + hardware WebCodecs encoding + +faststart MP4 muxing.
 * Always verifies actual encoded MP4 dimensions, FPS, and bitrate afterward.
 */
export async function transcodeVideoWithWebCodecs({
  file,
  resolution = '2160x3840',
  fps = 120,
  bitrateMbps = 45,
  codec = 'h264',
  strictBitrate = true,
  sourceMeta = null,
  onProgress = () => {},
  signal = null
}) {
  if (!file) throw new Error('No video file supplied for WebCodecs processing.');
  if (typeof globalThis.VideoEncoder !== 'function' || typeof globalThis.VideoFrame !== 'function') {
    throw new Error('WebCodecs VideoEncoder/VideoFrame unavailable in this browser runtime.');
  }

  const targetFps = Math.max(1, Math.min(480, Number(fps || 60)));
  const targetBitrateMbps = Math.max(1, Math.min(300, Number(bitrateMbps || 18)));
  const targetBitrateBps = Math.round(targetBitrateMbps * 1_000_000);

  const { video, url } = await loadVideoElement(file);
  const srcW = video.videoWidth || sourceMeta?.width || 1080;
  const srcH = video.videoHeight || sourceMeta?.height || 1920;
  const { width, height } = resolveTargetDimensions(resolution, srcW, srcH);

  const encoderCheck = await findSupportedEncoderConfig({
    codec,
    width,
    height,
    fps: targetFps,
    bitrateMbps: targetBitrateMbps,
    strictBitrate
  });

  if (!encoderCheck.supported) {
    URL.revokeObjectURL(url);
    const err = new Error(encoderCheck.reason);
    err.errorCode = 'WEBCODECS_UNSUPPORTED_PROFILE';
    throw err;
  }

  const duration = video.duration;
  const totalFrames = Math.max(1, Math.round(duration * targetFps));
  const frameDurationUs = Math.round(1_000_000 / targetFps);
  const sourceFpsGuess = sourceMeta?.fps || 30;
  const srcFrameStep = 1 / Math.max(1, sourceFpsGuess);

  const renderer = new WebGl2UpscalerRenderer(width, height);
  const muxer = new Mp4Muxer({
    width,
    height,
    fps: targetFps,
    codec,
    targetVideoBitrateBps: targetBitrateBps
  });

  let encodeError = null;
  const encoder = new globalThis.VideoEncoder({
    output: (chunk, meta) => {
      const buf = new Uint8Array(chunk.byteLength);
      chunk.copyTo(buf);
      muxer.addVideoChunk(buf, {
        isKey: chunk.type === 'key',
        decoderConfig: meta?.decoderConfig || null,
        durationUs: frameDurationUs
      });
    },
    error: (err) => {
      encodeError = err;
    }
  });

  encoder.configure(encoderCheck.config);

  try {
    let lastSampleIndex = -1;

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new Error('WebCodecs transcode cancelled by user.');
      if (encodeError) throw encodeError;

      const t = Math.min(duration - 0.001, i / targetFps);
      const srcIdx = Math.floor(t / srcFrameStep);
      const blend = Math.max(0, Math.min(1, (t - srcIdx * srcFrameStep) / srcFrameStep));

      if (srcIdx !== lastSampleIndex) {
        if (lastSampleIndex === -1) {
          await seekVideo(video, srcIdx * srcFrameStep);
          renderer.uploadPrev(video);
          await seekVideo(video, Math.min(duration - 0.001, (srcIdx + 1) * srcFrameStep));
          renderer.uploadCurr(video, srcW, srcH);
        } else {
          // Shift curr -> prev and decode next key step
          await seekVideo(video, srcIdx * srcFrameStep);
          renderer.uploadPrev(video);
          await seekVideo(video, Math.min(duration - 0.001, (srcIdx + 1) * srcFrameStep));
          renderer.uploadCurr(video, srcW, srcH);
        }
        lastSampleIndex = srcIdx;
      }

      const canvas = renderer.render(video, blend, width >= 3840 ? 0.34 : 0.22);
      const vf = new globalThis.VideoFrame(canvas, {
        timestamp: Math.round((i * 1_000_000) / targetFps),
        duration: frameDurationUs
      });

      const keyFrame = i % Math.max(1, targetFps) === 0;
      encoder.encode(vf, { keyFrame });
      vf.close();

      while (encoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 4));
      }

      if (i === 0 || i % Math.max(1, Math.floor(totalFrames / 40)) === 0 || i === totalFrames - 1) {
        onProgress({
          frame: i + 1,
          totalFrames,
          percent: Math.min(99, Math.round(((i + 1) / totalFrames) * 100)),
          width,
          height,
          fps: targetFps
        });
      }
    }

    await encoder.flush();
    if (encodeError) throw encodeError;
  } finally {
    try { encoder.close(); } catch { /* ignore */ }
    renderer.dispose();
    URL.revokeObjectURL(url);
  }

  const muxed = muxer.finalize();
  const baseName = file.name.replace(/\.[^.]+$/, '');
  const outName = `${baseName}_tmx_${width}x${height}_${targetFps}fps_${targetBitrateMbps}M.mp4`;
  const outFile = new File([muxed.bytes], outName, { type: 'video/mp4', lastModified: Date.now() });

  // Mandatory binary self-verification on produced bytes
  const headerLen = Math.min(outFile.size, 4 * 1024 * 1024);
  const actualMeta = inspectBinaryMediaHeader(
    muxed.bytes.buffer.slice(muxed.bytes.byteOffset, muxed.bytes.byteOffset + headerLen),
    outName,
    'video/mp4',
    outFile.size
  );
  const audit = verifyMediaTargetMatch(actualMeta, {
    targetWidth: width,
    targetHeight: height,
    targetFps,
    targetBitrateMbps
  });

  onProgress({ frame: totalFrames, totalFrames, percent: 100, width, height, fps: targetFps });

  return {
    outputFile: outFile,
    actualMeta,
    audit,
    encoderInfo: encoderCheck,
    muxStats: {
      durationSeconds: muxed.durationSeconds,
      videoFrames: muxed.videoFrames,
      measuredVideoBitrateBps: muxed.measuredVideoBitrateBps,
      totalByteRateBps: muxed.totalByteRateBps
    }
  };
}
