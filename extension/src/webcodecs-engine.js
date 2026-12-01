/**
 * TMX TikTok HQ Bridge — Hardware-Accelerated WebCodecs + WebGPU / WebGL2 Shader Engine
 *
 * Self-contained cross-device implementation (Android Chromium / Lemur / Kiwi / Mises / Firefox / Safari / Desktop):
 *   - Pipeline: [DECODE] -> [GPU LANCZOS/BICUBIC + UNSHARP + TEMPORAL BLEND] -> [WEBCODECS H.264/HEVC/VP9/AV1 + AAC] -> [STREAMING MP4 MUX] -> [BINARY AUDIT]
 *   - Supports 1080p, 4K (2160x3840 / 3840x2160), 8K (4320x7680 / 7680x4320) & 24..480 FPS
 *   - Dual GPU backend: WebGPU WGSL render pipeline (when navigator.gpu available) -> WebGL2 16-tap Bicubic + Unsharp shader -> Canvas2D safe fallback
 *   - Bounded mobile thermal & RAM queue throttling using navigator.deviceMemory + output pixel budget
 */

import { Mp4Muxer, extractMp4TrackSamplesMetadata } from './mp4-muxer.js';
import { inspectBinaryMediaHeader, verifyMediaTargetMatch } from './bridge-engine.js';

export const RESOLUTION_PRESETS = Object.freeze({
  source: { label: 'Source (Keep Original)', width: null, height: null },
  auto_1080p: { label: 'Auto 1080p (Match Orientation)', shortEdge: 1080 },
  auto_4k: { label: 'Auto 4K (Match Orientation)', shortEdge: 2160 },
  auto_8k: { label: 'Auto 8K (Match Orientation)', shortEdge: 4320 },
  '1080x1920': { label: '1080x1920 (Full HD 9:16)', width: 1080, height: 1920 },
  '1920x1080': { label: '1920x1080 (Full HD 16:9)', width: 1920, height: 1080 },
  '2160x3840': { label: '2160x3840 (4K UHD 9:16)', width: 2160, height: 3840 },
  '3840x2160': { label: '3840x2160 (4K UHD 16:9)', width: 3840, height: 2160 },
  '4320x7680': { label: '4320x7680 (8K UHD 9:16)', width: 4320, height: 7680 },
  '7680x4320': { label: '7680x4320 (8K UHD 16:9)', width: 7680, height: 4320 }
});

export const FPS_CHOICES = Object.freeze([24, 30, 60, 120, 240, 480]);

const CODEC_STRINGS = Object.freeze({
  h264: ['avc1.64003e', 'avc1.640034', 'avc1.640033', 'avc1.64002a', 'avc1.4d402a'],
  hevc: ['hvc1.1.6.L186.B0', 'hev1.1.6.L186.B0', 'hvc1.1.6.L153.B0', 'hvc1.2.4.L153.B0', 'hvc1.1.6.L120.B0'],
  vp9: ['vp09.00.62.08', 'vp09.00.51.08', 'vp09.00.41.08'],
  av1: ['av01.0.19M.08', 'av01.0.13M.08', 'av01.0.08M.08']
});

export function detectOrientationLabel(width, height) {
  const w = Number(width || 0);
  const h = Number(height || 0);
  if (w <= 0 || h <= 0) return 'unknown';
  if (h > w) return 'portrait';
  if (w > h) return 'landscape';
  return 'square';
}

export function resolveTargetDimensions(preset, sourceWidth, sourceHeight, { autoMatchOrientation = false } = {}) {
  const srcW = Number(sourceWidth || 1080);
  const srcH = Number(sourceHeight || 1920);
  const isPortrait = srcH > srcW;
  const isLandscape = srcW > srcH;

  const scaleToShortEdge = (shortEdge) => {
    const aspect = isPortrait
      ? (srcH / Math.max(1, srcW))
      : isLandscape
        ? (srcW / Math.max(1, srcH))
        : 1;
    if (isPortrait) {
      const w = shortEdge - (shortEdge % 2);
      const rawH = Math.round(shortEdge * aspect);
      return { width: w, height: rawH - (rawH % 2) };
    }
    if (isLandscape) {
      const h = shortEdge - (shortEdge % 2);
      const rawW = Math.round(shortEdge * aspect);
      return { width: rawW - (rawW % 2), height: h };
    }
    const sq = shortEdge - (shortEdge % 2);
    return { width: sq, height: sq };
  };

  if (preset && RESOLUTION_PRESETS[preset]?.shortEdge) {
    return scaleToShortEdge(RESOLUTION_PRESETS[preset].shortEdge);
  }

  if (preset && preset !== 'source' && RESOLUTION_PRESETS[preset]?.width) {
    let w = RESOLUTION_PRESETS[preset].width;
    let h = RESOLUTION_PRESETS[preset].height;
    if (autoMatchOrientation && ((isPortrait && w > h) || (isLandscape && h > w))) {
      [w, h] = [h, w];
    }
    return { width: w, height: h };
  }
  if (preset && /^\d+x\d+$/.test(preset)) {
    let [w, h] = preset.split('x').map(Number);
    if (autoMatchOrientation && ((isPortrait && w > h) || (isLandscape && h > w))) {
      [w, h] = [h, w];
    }
    if (w > 0 && h > 0) return { width: w - (w % 2), height: h - (h % 2) };
  }
  // Never silently downscale <1080p when source is valid unless explicit preset picked
  const w = Math.max(2, srcW - (srcW % 2));
  const h = Math.max(2, srcH - (srcH % 2));
  return { width: w, height: h };
}

export function computeSafeQueueDepth(width, height, deviceMemoryGb = null) {
  const pixels = Number(width || 1080) * Number(height || 1920);
  const mem = Number(deviceMemoryGb || 4);
  if (pixels >= 33_000_000) return mem <= 4 ? 2 : 3; // 8K thermal/RAM cap
  if (pixels >= 8_000_000) return mem <= 4 ? 3 : 5;  // 4K thermal/RAM cap
  return mem <= 2 ? 4 : 8;
}

export async function findSupportedEncoderConfig({
  codec = 'h264',
  width,
  height,
  fps,
  bitrateMbps,
  strictBitrate = true,
  colorSpaceMode = 'sdr' // 'sdr' | 'hdr10'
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
      if (colorSpaceMode === 'hdr10') {
        cfg.colorSpace = {
          primaries: 'bt2020',
          transfer: 'pq',
          matrix: 'bt2020-ncl',
          fullRange: false
        };
      }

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
        // Probe next profile/level candidate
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
    return { available: false, matrix: [], maxSupportedTier: 'Unavailable', gpuBackend: detectGpuBackendHint() };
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
    const [h264, hevc, vp9, av1] = await Promise.all([
      findSupportedEncoderConfig({ codec: 'h264', ...t }),
      findSupportedEncoderConfig({ codec: 'hevc', ...t }),
      findSupportedEncoderConfig({ codec: 'vp9', ...t }),
      findSupportedEncoderConfig({ codec: 'av1', ...t })
    ]);
    const supportedAny = h264.supported || hevc.supported || vp9.supported || av1.supported;
    if (supportedAny) maxTier = t.label;
    matrix.push({
      ...t,
      h264: h264.supported,
      hevc: hevc.supported,
      vp9: vp9.supported,
      av1: av1.supported,
      accel: hevc.hardwareAcceleration || h264.hardwareAcceleration || vp9.hardwareAcceleration || av1.hardwareAcceleration || 'unsupported'
    });
  }

  return {
    available: true,
    matrix,
    maxSupportedTier: maxTier,
    gpuBackend: detectGpuBackendHint()
  };
}

export function detectGpuBackendHint() {
  if (typeof navigator !== 'undefined' && navigator.gpu) return 'WebGPU + WebGL2';
  try {
    if (typeof OffscreenCanvas === 'function' && new OffscreenCanvas(2, 2).getContext('webgl2')) {
      return 'WebGL2 16-Tap Shader';
    }
  } catch {
    // Ignore context probe failures
  }
  return 'Canvas2D Fallback';
}

// ---------------------------------------------------------------------------
// GPU Upscaler Backend 1: WebGPU WGSL Bicubic + Unsharp + Temporal Shader
// ---------------------------------------------------------------------------

class WebGpuUpscalerRenderer {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.backendName = 'webgpu';
    this.canvas = typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
    this.device = null;
    this.context = null;
    this.pipeline = null;
    this.sampler = null;
    this.prevTex = null;
    this.currTex = null;
    this.uniformBuffer = null;
    this.bindGroup = null;
    this.srcW = width;
    this.srcH = height;
  }

  async init() {
    if (typeof navigator === 'undefined' || !navigator.gpu?.requestAdapter) {
      return false;
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return false;
    const device = await adapter.requestDevice();
    const ctx = this.canvas.getContext('webgpu');
    if (!ctx) return false;

    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'opaque' });

    const shaderModule = device.createShaderModule({
      code: /* wgsl */ `
        struct Params {
          blend : f32,
          sharpness : f32,
          texelX : f32,
          texelY : f32,
          colorMode : f32,
          pad0 : f32,
          pad1 : f32,
          pad2 : f32,
        };

        @group(0) @binding(0) var uSampler : sampler;
        @group(0) @binding(1) var uPrev : texture_2d<f32>;
        @group(0) @binding(2) var uCurr : texture_2d<f32>;
        @group(0) @binding(3) var<uniform> uParams : Params;

        struct VsOut {
          @builtin(position) pos : vec4<f32>,
          @location(0) uv : vec2<f32>,
        };

        @vertex
        fn vsMain(@builtin(vertex_index) vid : u32) -> VsOut {
          var positions = array<vec2<f32>, 4>(
            vec2<f32>(-1.0, -1.0),
            vec2<f32>( 1.0, -1.0),
            vec2<f32>(-1.0,  1.0),
            vec2<f32>( 1.0,  1.0)
          );
          var out : VsOut;
          let p = positions[vid];
          out.pos = vec4<f32>(p, 0.0, 1.0);
          out.uv = vec2<f32>(p.x * 0.5 + 0.5, 1.0 - (p.y * 0.5 + 0.5));
          return out;
        }

        fn catmullRomWeight(x : f32) -> vec4<f32> {
          let x2 = x * x;
          let x3 = x2 * x;
          let w0 = -0.5 * x3 + x2 - 0.5 * x;
          let w1 =  1.5 * x3 - 2.5 * x2 + 1.0;
          let w2 = -1.5 * x3 + 2.0 * x2 + 0.5 * x;
          let w3 =  0.5 * x3 - 0.5 * x2;
          return vec4<f32>(w0, w1, w2, w3);
        }

        fn sampleBicubic(tex : texture_2d<f32>, uv : vec2<f32>, texel : vec2<f32>) -> vec3<f32> {
          let texSize = 1.0 / texel;
          let coord = uv * texSize - 0.5;
          let fxy = fract(coord);
          let base = coord - fxy;
          let wx = catmullRomWeight(fxy.x);
          let wy = catmullRomWeight(fxy.y);

          var accum = vec3<f32>(0.0);
          for (var j : i32 = -1; j <= 2; j++) {
            let wyj = wy[u32(j + 1)];
            var row = vec3<f32>(0.0);
            for (var i : i32 = -1; i <= 2; i++) {
              let sampleUv = clamp((base + vec2<f32>(f32(i), f32(j)) + 0.5) * texel, vec2<f32>(0.0), vec2<f32>(1.0));
              row += textureSampleLevel(tex, uSampler, sampleUv, 0.0).rgb * wx[u32(i + 1)];
            }
            accum += row * wyj;
          }
          return clamp(accum, vec3<f32>(0.0), vec3<f32>(1.0));
        }

        fn sharpenTex(tex : texture_2d<f32>, uv : vec2<f32>) -> vec3<f32> {
          let texel = vec2<f32>(uParams.texelX, uParams.texelY);
          let c = sampleBicubic(tex, uv, texel);
          let n = textureSampleLevel(tex, uSampler, clamp(uv + vec2<f32>(0.0, -texel.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
          let s = textureSampleLevel(tex, uSampler, clamp(uv + vec2<f32>(0.0,  texel.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
          let e = textureSampleLevel(tex, uSampler, clamp(uv + vec2<f32>( texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
          let w = textureSampleLevel(tex, uSampler, clamp(uv + vec2<f32>(-texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
          let blur = (n + s + e + w) * 0.25;
          return clamp(c + (c - blur) * uParams.sharpness, vec3<f32>(0.0), vec3<f32>(1.0));
        }

        @fragment
        fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
          let a = sharpenTex(uPrev, in.uv);
          let b = sharpenTex(uCurr, in.uv);
          let lumaWeights = vec3<f32>(0.2126, 0.7152, 0.0722);
          let diff = abs(dot(a, lumaWeights) - dot(b, lumaWeights));
          let adaptiveBlend = clamp(uParams.blend + (uParams.blend - 0.5) * diff * 0.35, 0.0, 1.0);
          let mixed = mix(a, b, adaptiveBlend);
          return vec4<f32>(mixed, 1.0);
        }
      `
    });

    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shaderModule, entryPoint: 'vsMain' },
      fragment: {
        module: shaderModule,
        entryPoint: 'fsMain',
        targets: [{ format }]
      },
      primitive: { topology: 'triangle-strip' }
    });

    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.uniformBuffer = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.device = device;
    this.context = ctx;
    this._allocSourceTextures(this.width, this.height);
    return true;
  }

  _allocSourceTextures(w, h) {
    const texW = Math.max(2, w);
    const texH = Math.max(2, h);
    if (this.texW === texW && this.texH === texH && this.prevTex && this.currTex) return;
    this.prevTex?.destroy();
    this.currTex?.destroy();
    this.texW = texW;
    this.texH = texH;
    const desc = {
      size: [texW, texH, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
    };
    this.prevTex = this.device.createTexture(desc);
    this.currTex = this.device.createTexture(desc);
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.sampler },
        { binding: 1, resource: this.prevTex.createView() },
        { binding: 2, resource: this.currTex.createView() },
        { binding: 3, resource: { buffer: this.uniformBuffer } }
      ]
    });
  }

  _uploadVideoToTexture(videoEl, texture) {
    const w = videoEl.videoWidth || this.srcW;
    const h = videoEl.videoHeight || this.srcH;
    this._allocSourceTextures(w, h);
    this.device.queue.copyExternalImageToTexture(
      { source: videoEl },
      { texture },
      [w, h]
    );
  }

  uploadPrev(source) {
    this._uploadVideoToTexture(source, this.prevTex);
  }

  uploadCurr(source, srcW, srcH) {
    this.srcW = srcW || source.videoWidth || this.width;
    this.srcH = srcH || source.videoHeight || this.height;
    this._uploadVideoToTexture(source, this.currTex);
  }

  render(_videoEl, blendFactor = 1.0, sharpness = 0.28) {
    const params = new Float32Array([
      blendFactor,
      sharpness,
      1 / Math.max(1, this.srcW),
      1 / Math.max(1, this.srcH),
      0, 0, 0, 0
    ]);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, params);

    const encoder = this.device.createCommandEncoder();
    const view = this.context.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view,
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 }
      }]
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(4);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.canvas;
  }

  dispose() {
    this.prevTex?.destroy();
    this.currTex?.destroy();
    this.uniformBuffer?.destroy();
    this.device?.destroy?.();
  }
}

// ---------------------------------------------------------------------------
// GPU Upscaler Backend 2: WebGL2 16-Tap Catmull-Rom Bicubic + Unsharp Shader
// ---------------------------------------------------------------------------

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
    this.backendName = this.gl ? 'webgl2-bicubic-shader' : 'canvas2d-fallback';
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

      vec4 catmullWeights(float x) {
        float x2 = x * x;
        float x3 = x2 * x;
        return vec4(
          -0.5 * x3 + x2 - 0.5 * x,
           1.5 * x3 - 2.5 * x2 + 1.0,
          -1.5 * x3 + 2.0 * x2 + 0.5 * x,
           0.5 * x3 - 0.5 * x2
        );
      }

      vec3 sampleBicubic(sampler2D tex, vec2 uv) {
        vec2 texSize = 1.0 / uTexel;
        vec2 coord = uv * texSize - 0.5;
        vec2 fxy = fract(coord);
        vec2 base = coord - fxy;
        vec4 wx = catmullWeights(fxy.x);
        vec4 wy = catmullWeights(fxy.y);

        vec3 accum = vec3(0.0);
        for (int j = -1; j <= 2; j++) {
          float wyj = wy[j + 1];
          vec3 row = vec3(0.0);
          for (int i = -1; i <= 2; i++) {
            vec2 suv = clamp((base + vec2(float(i), float(j)) + 0.5) * uTexel, 0.0, 1.0);
            row += texture(tex, suv).rgb * wx[i + 1];
          }
          accum += row * wyj;
        }
        return clamp(accum, 0.0, 1.0);
      }

      vec3 sampleSharpen(sampler2D tex, vec2 uv) {
        vec3 c = sampleBicubic(tex, uv);
        vec3 n = texture(tex, clamp(uv + vec2(0.0, -uTexel.y), 0.0, 1.0)).rgb;
        vec3 s = texture(tex, clamp(uv + vec2(0.0, uTexel.y), 0.0, 1.0)).rgb;
        vec3 e = texture(tex, clamp(uv + vec2(uTexel.x, 0.0), 0.0, 1.0)).rgb;
        vec3 w = texture(tex, clamp(uv + vec2(-uTexel.x, 0.0), 0.0, 1.0)).rgb;
        vec3 blur = (n + s + e + w) * 0.25;
        return clamp(c + (c - blur) * uSharpness, 0.0, 1.0);
      }

      void main() {
        vec3 a = sampleSharpen(uPrev, vUv);
        vec3 b = sampleSharpen(uCurr, vUv);
        float diff = abs(dot(a, vec3(0.2126, 0.7152, 0.0722)) - dot(b, vec3(0.2126, 0.7152, 0.0722)));
        float adaptiveBlend = clamp(uBlend + (uBlend - 0.5) * diff * 0.35, 0.0, 1.0);
        outColor = vec4(mix(a, b, adaptiveBlend), 1.0);
      }`;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(s) || 'Shader compilation failed');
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

async function createBestUpscalerRenderer(width, height) {
  try {
    const gpuRenderer = new WebGpuUpscalerRenderer(width, height);
    if (await gpuRenderer.init()) {
      return gpuRenderer;
    }
  } catch {
    // Fall back cleanly to WebGL2 shader pipeline
  }
  return new WebGl2UpscalerRenderer(width, height);
}

// ---------------------------------------------------------------------------
// Video Element Decoder + Optional Bounded AAC Audio Encoder
// ---------------------------------------------------------------------------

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
      video.onloadedmetadata = null;
    };

    video.onerror = () => {
      cleanup();
      URL.revokeObjectURL(url);
      reject(new Error(`Browser media decoder cannot open "${file.name}". Use ISOBMFF Atom Forging or Python Companion for unsupported containers.`));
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
 * Decodes and re-encodes audio to AAC (mp4a.40.2) via WebCodecs AudioEncoder when supported
 * and when source size fits within mobile RAM safety threshold (<= 140 MB).
 */
async function encodeAudioTrackIfSupported(file, muxer) {
  if (!file || file.size > 140 * 1024 * 1024) return { encodedAudio: false, reason: 'Audio skip (>140 MB mobile RAM guard)' };
  if (typeof globalThis.AudioEncoder !== 'function' || typeof globalThis.AudioData !== 'function') {
    return { encodedAudio: false, reason: 'AudioEncoder API unavailable' };
  }
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioCtx) return { encodedAudio: false, reason: 'AudioContext unavailable' };

  let audioCtx = null;
  let audioEncoder = null;
  try {
    const cfg = {
      codec: 'mp4a.40.2',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 192_000
    };
    const sup = await globalThis.AudioEncoder.isConfigSupported(cfg);
    if (!sup?.supported) return { encodedAudio: false, reason: 'AAC AudioEncoder unsupported' };

    audioCtx = new AudioCtx({ sampleRate: 48000 });
    const rawBuf = await file.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(rawBuf);
    const channels = Math.min(2, audioBuffer.numberOfChannels || 1);
    const sampleRate = audioBuffer.sampleRate || 48000;
    const totalFrames = audioBuffer.length;

    audioEncoder = new globalThis.AudioEncoder({
      output: (chunk, meta) => {
        const out = new Uint8Array(chunk.byteLength);
        chunk.copyTo(out);
        muxer.addAudioChunk(out, {
          decoderConfig: meta?.decoderConfig || null,
          durationUs: Math.round((1024 / sampleRate) * 1_000_000)
        });
      },
      error: () => {}
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels: channels,
      bitrate: 192_000
    });

    const chunkSize = 1024;
    for (let offset = 0; offset < totalFrames; offset += chunkSize) {
      const frames = Math.min(chunkSize, totalFrames - offset);
      const planar = new Float32Array(frames * channels);
      for (let ch = 0; ch < channels; ch++) {
        const srcCh = audioBuffer.getChannelData(Math.min(ch, audioBuffer.numberOfChannels - 1));
        planar.set(srcCh.subarray(offset, offset + frames), ch * frames);
      }
      const ad = new globalThis.AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: frames,
        numberOfChannels: channels,
        timestamp: Math.round((offset / sampleRate) * 1_000_000),
        data: planar
      });
      audioEncoder.encode(ad);
      ad.close();
      if (audioEncoder.encodeQueueSize > 16) {
        await new Promise((r) => setTimeout(r, 2));
      }
    }
    await audioEncoder.flush();
    muxer.hasAudio = true;
    muxer.audioSampleRate = sampleRate;
    muxer.audioChannels = channels;
    return { encodedAudio: true, sampleRate, channels };
  } catch (e) {
    return { encodedAudio: false, reason: e?.message || 'Audio encode skipped' };
  } finally {
    try { audioEncoder?.close(); } catch { /* ignore */ }
    try { await audioCtx?.close(); } catch { /* ignore */ }
  }
}

function mapSampleEntryToDecoderCodec(videoTrack) {
  const t = videoTrack?.sampleEntryType;
  const desc = videoTrack?.decoderDescription;
  if ((t === 'avc1' || t === 'avc3') && desc?.length >= 4) {
    const p = desc[1].toString(16).padStart(2, '0');
    const c = desc[2].toString(16).padStart(2, '0');
    const l = desc[3].toString(16).padStart(2, '0');
    return `avc1.${p}${c}${l}`;
  }
  if (t === 'avc1' || t === 'avc3') return 'avc1.64002a';
  if (t === 'hvc1' || t === 'hev1') return 'hvc1.1.6.L153.B0';
  if (t === 'vp09') return 'vp09.00.51.08';
  if (t === 'av01') return 'av01.0.13M.08';
  return null;
}

/**
 * [BRIDGE & TUNNEL] Hardware zero-copy VideoDecoder -> GPU Upscaler -> WebCodecs VideoEncoder path
 * using bounded File.slice() sample reads so multi-GB files never exhaust mobile RAM.
 */
async function tryDecodeAndEncodeViaVideoDecoder({
  file,
  width,
  height,
  targetFps,
  frameDurationUs,
  maxQueue,
  renderer,
  encoder,
  onProgress,
  signal,
  getEncodeError
}) {
  if (typeof globalThis.VideoDecoder !== 'function' || typeof globalThis.EncodedVideoChunk !== 'function') {
    return null;
  }
  const parsed = await extractMp4TrackSamplesMetadata(file).catch(() => null);
  const vTrack = parsed?.videoTrack;
  if (!vTrack?.samples?.length) return null;

  const decoderCodec = mapSampleEntryToDecoderCodec(vTrack);
  if (!decoderCodec) return null;

  const decCfg = {
    codec: decoderCodec,
    codedWidth: vTrack.width || undefined,
    codedHeight: vTrack.height || undefined,
    hardwareAcceleration: 'prefer-hardware'
  };
  if (vTrack.decoderDescription?.length) {
    decCfg.description = vTrack.decoderDescription;
  }

  let sup;
  try {
    sup = await globalThis.VideoDecoder.isConfigSupported(decCfg);
  } catch {
    return null;
  }
  if (!sup?.supported) return null;

  const totalSourceSamples = vTrack.samples.length;
  const lastSample = vTrack.samples[totalSourceSamples - 1];
  const durationSec = Math.max(0.05, (lastSample.ptsUs + lastSample.durationUs) / 1_000_000);
  const totalOutFrames = Math.max(1, Math.round(durationSec * targetFps));
  const outStepUs = Math.round(1_000_000 / targetFps);

  const decodedBuffer = [];
  let decodeError = null;
  const decoder = new globalThis.VideoDecoder({
    output: (vf) => {
      decodedBuffer.push(vf);
    },
    error: (err) => {
      decodeError = err;
    }
  });
  decoder.configure(sup.config || decCfg);

  let encodedCount = 0;
  let prevFrame = null;
  let currFrame = null;
  const srcW = vTrack.width || width;
  const srcH = vTrack.height || height;

  const emitInterpolatedUpTo = async (limitPtsUs) => {
    if (!currFrame) return;
    while (encodedCount < totalOutFrames) {
      const targetTs = encodedCount * outStepUs;
      if (targetTs > limitPtsUs && prevFrame) break;
      const pTs = prevFrame ? prevFrame.timestamp : currFrame.timestamp;
      const cTs = currFrame.timestamp;
      const span = Math.max(1, cTs - pTs);
      const blend = prevFrame ? Math.max(0, Math.min(1, (targetTs - pTs) / span)) : 1.0;

      const canvas = renderer.render(currFrame, blend, width >= 3840 ? 0.34 : 0.22);
      const outVf = new globalThis.VideoFrame(canvas, {
        timestamp: targetTs,
        duration: frameDurationUs
      });
      const keyFrame = encodedCount % Math.max(1, targetFps) === 0;
      encoder.encode(outVf, { keyFrame });
      outVf.close();
      encodedCount += 1;

      while (encoder.encodeQueueSize > maxQueue) {
        await new Promise((r) => setTimeout(r, 3));
      }
      if (encodedCount === 1 || encodedCount % Math.max(1, Math.floor(totalOutFrames / 40)) === 0 || encodedCount === totalOutFrames) {
        onProgress({
          frame: encodedCount,
          totalFrames: totalOutFrames,
          percent: Math.min(96, Math.round((encodedCount / totalOutFrames) * 96)),
          width,
          height,
          fps: targetFps,
          gpuBackend: `${renderer.backendName}+VideoDecoder`
        });
      }
      if (!prevFrame && cTs === 0) break;
    }
  };

  try {
    for (let i = 0; i < totalSourceSamples; i++) {
      if (signal?.aborted) throw new Error('WebCodecs transcode cancelled by user.');
      if (decodeError) throw decodeError;
      const encErr = getEncodeError();
      if (encErr) throw encErr;

      const s = vTrack.samples[i];
      const chunkBuf = await file.slice(s.offset, s.offset + s.size).arrayBuffer();
      decoder.decode(new globalThis.EncodedVideoChunk({
        type: s.isKey ? 'key' : 'delta',
        timestamp: s.ptsUs,
        duration: s.durationUs,
        data: chunkBuf
      }));

      while (decoder.decodeQueueSize > maxQueue + 4) {
        await new Promise((r) => setTimeout(r, 2));
      }

      while (decodedBuffer.length > 0) {
        const nextVf = decodedBuffer.shift();
        if (prevFrame) prevFrame.close();
        prevFrame = currFrame;
        currFrame = nextVf;
        if (prevFrame) {
          renderer.uploadPrev(prevFrame);
        } else {
          renderer.uploadPrev(currFrame);
        }
        renderer.uploadCurr(currFrame, currFrame.displayWidth || srcW, currFrame.displayHeight || srcH);
        await emitInterpolatedUpTo(currFrame.timestamp);
      }
    }

    await decoder.flush();
    while (decodedBuffer.length > 0) {
      const nextVf = decodedBuffer.shift();
      if (prevFrame) prevFrame.close();
      prevFrame = currFrame;
      currFrame = nextVf;
      renderer.uploadPrev(prevFrame || currFrame);
      renderer.uploadCurr(currFrame, currFrame.displayWidth || srcW, currFrame.displayHeight || srcH);
      await emitInterpolatedUpTo(currFrame.timestamp);
    }
    if (currFrame) {
      await emitInterpolatedUpTo(totalOutFrames * outStepUs);
    }
    return { totalFrames: encodedCount, decoderPath: 'hardware-videodecoder' };
  } finally {
    try { prevFrame?.close(); } catch { /* ignore */ }
    try { currFrame?.close(); } catch { /* ignore */ }
    while (decodedBuffer.length) {
      try { decodedBuffer.shift()?.close(); } catch { /* ignore */ }
    }
    try { decoder.close(); } catch { /* ignore */ }
  }
}

/**
 * Genuine cross-device WebGPU/WebGL2 spatial upscaling (up to 4K/8K) +
 * temporal interpolation (24..480 FPS) + WebCodecs hardware encoding + +faststart MP4 muxing
 * + mandatory post-encode binary spec audit.
 */
export async function transcodeVideoWithWebCodecs({
  file,
  resolution = '2160x3840',
  fps = 120,
  bitrateMbps = 45,
  codec = 'h264',
  strictBitrate = true,
  colorSpaceMode = 'sdr',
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
    strictBitrate,
    colorSpaceMode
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
  const maxQueue = computeSafeQueueDepth(width, height, globalThis.navigator?.deviceMemory);

  const renderer = await createBestUpscalerRenderer(width, height);
  const isHdr10 = colorSpaceMode === 'hdr10';
  const muxer = new Mp4Muxer({
    width,
    height,
    fps: targetFps,
    codec,
    colorPrimaries: isHdr10 ? 9 : 1,
    transferCharacteristics: isHdr10 ? 16 : 1,
    matrixCoefficients: isHdr10 ? 9 : 1,
    hdrMetadata: isHdr10 ? { maxCllNits: 1000, maxFallNits: 400 } : null,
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

  let audioStatus = { encodedAudio: false, reason: 'Skipped' };
  let actualTotalFrames = totalFrames;
  let decoderUsed = 'video-element-seek';

  try {
    const hwDecResult = await tryDecodeAndEncodeViaVideoDecoder({
      file,
      width,
      height,
      targetFps,
      frameDurationUs,
      maxQueue,
      renderer,
      encoder,
      onProgress,
      signal,
      getEncodeError: () => encodeError
    }).catch(() => null);

    if (hwDecResult) {
      actualTotalFrames = hwDecResult.totalFrames;
      decoderUsed = hwDecResult.decoderPath;
    } else {
      let lastSampleIndex = -1;
      for (let i = 0; i < totalFrames; i++) {
        if (signal?.aborted) throw new Error('WebCodecs transcode cancelled by user.');
        if (encodeError) throw encodeError;

        const t = Math.min(duration - 0.001, i / targetFps);
        const srcIdx = Math.floor(t / srcFrameStep);
        const blend = Math.max(0, Math.min(1, (t - srcIdx * srcFrameStep) / srcFrameStep));

        if (srcIdx !== lastSampleIndex) {
          await seekVideo(video, srcIdx * srcFrameStep);
          renderer.uploadPrev(video);
          await seekVideo(video, Math.min(duration - 0.001, (srcIdx + 1) * srcFrameStep));
          renderer.uploadCurr(video, srcW, srcH);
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

        while (encoder.encodeQueueSize > maxQueue) {
          await new Promise((r) => setTimeout(r, 4));
        }

        if (i === 0 || i % Math.max(1, Math.floor(totalFrames / 40)) === 0 || i === totalFrames - 1) {
          onProgress({
            frame: i + 1,
            totalFrames,
            percent: Math.min(96, Math.round(((i + 1) / totalFrames) * 96)),
            width,
            height,
            fps: targetFps,
            gpuBackend: renderer.backendName
          });
        }
      }
    }

    await encoder.flush();
    if (encodeError) throw encodeError;

    audioStatus = await encodeAudioTrackIfSupported(file, muxer);
  } finally {
    try { encoder.close(); } catch { /* ignore */ }
    renderer.dispose();
    URL.revokeObjectURL(url);
  }

  const muxed = muxer.finalizeToBlobParts();
  const baseName = file.name.replace(/\.[^.]+$/, '');
  const outName = `${baseName}_tmx_${width}x${height}_${targetFps}fps_${targetBitrateMbps}M.mp4`;
  const outFile = new File(muxed.parts, outName, { type: 'video/mp4', lastModified: Date.now() });

  // Mandatory binary self-verification on actual produced bytes (first 4 MB window)
  const headerSlice = await outFile.slice(0, Math.min(outFile.size, 4 * 1024 * 1024)).arrayBuffer();
  const actualMeta = inspectBinaryMediaHeader(headerSlice, outName, 'video/mp4', outFile.size);
  const audit = verifyMediaTargetMatch(actualMeta, {
    targetWidth: width,
    targetHeight: height,
    targetFps,
    targetBitrateMbps
  });

  onProgress({
    frame: actualTotalFrames,
    totalFrames: actualTotalFrames,
    percent: 100,
    width,
    height,
    fps: targetFps,
    gpuBackend: `${renderer.backendName} (${decoderUsed})`
  });

  return {
    outputFile: outFile,
    actualMeta,
    audit,
    encoderInfo: {
      ...encoderCheck,
      gpuBackend: `${renderer.backendName} (${decoderUsed})`,
      audioEncoded: audioStatus.encodedAudio,
      audioNote: audioStatus.reason || 'AAC 48kHz stereo muxed'
    },
    muxStats: {
      durationSeconds: muxed.durationSeconds,
      videoFrames: muxed.videoFrames,
      audioFrames: muxed.audioFrames,
      measuredVideoBitrateBps: muxed.measuredVideoBitrateBps,
      totalByteRateBps: muxed.totalByteRateBps
    }
  };
}
