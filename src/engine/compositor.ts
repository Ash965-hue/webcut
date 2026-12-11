import type { Clip, Lut, Project } from '../model/types';
import { pv } from '../model/props';
import { activeOnTrack, getMedia, sourceTime, trackClips, transitionAt, clipEnd } from '../model/ops';
import { runtime } from '../media/library';
import { hexToRgb } from '../model/util';
import { BLEND_IDS, BLIT_FS, CLEAR_FS, LAYER_FS, MASK_TRANSITIONS, VS } from './shaders';
import { renderText, textAnim } from './text';

export type MaskProvider = (clip: Clip, video: HTMLVideoElement, exporting: boolean) => { data: Uint8Array; w: number; h: number } | null;

interface PoolEntry {
  v: HTMLVideoElement;
  mediaId: string;
  used: number;
}

function compile(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader error: ' + gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link error: ' + gl.getProgramInfoLog(p));
  const uniforms = new Map<string, WebGLUniformLocation | null>();
  return {
    p,
    u: (name: string) => {
      if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(p, name));
      return uniforms.get(name)!;
    },
  };
}

export class Engine {
  gl: WebGL2RenderingContext;
  private layer;
  private blit;
  private clear;
  private fbos: { fb: WebGLFramebuffer; tex: WebGLTexture }[] = [];
  private fbW = 0;
  private fbH = 0;
  private srcTex = new Map<string, { tex: WebGLTexture; ref?: unknown }>();
  private maskTex = new Map<string, WebGLTexture>();
  private lutTex = new Map<string, { tex: WebGLTexture; data: number[] }>();
  private dummy2D: WebGLTexture;
  private dummy3D: WebGLTexture;
  private small?: { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number };
  pool = new Map<string, PoolEntry>();
  private cur = 0;
  onNeedsRedraw: () => void = () => {};
  maskProvider: MaskProvider | null = null;
  exporting = false;

  constructor(public canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, alpha: false, premultipliedAlpha: false });
    if (!gl) throw new Error('WebGL2 is not supported in this browser');
    this.gl = gl;
    this.layer = compile(gl, VS, LAYER_FS);
    this.blit = compile(gl, VS, BLIT_FS);
    this.clear = compile(gl, VS, CLEAR_FS);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.dummy2D = this.newTex();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this.dummy3D = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.dummy3D);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  }

  private newTex() {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private ensureFbos(w: number, h: number) {
    if (w === this.fbW && h === this.fbH && this.fbos.length) return;
    const gl = this.gl;
    for (const f of this.fbos) {
      gl.deleteFramebuffer(f.fb);
      gl.deleteTexture(f.tex);
    }
    this.fbos = [0, 1].map(() => {
      const tex = this.newTex();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fb, tex };
    });
    this.fbW = w;
    this.fbH = h;
  }

  setSize(w: number, h: number) {
    w = Math.max(2, Math.round(w));
    h = Math.max(2, Math.round(h));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  // ---------- video sources ----------
  getVideo(c: Clip): HTMLVideoElement | null {
    const rt = runtime.get(c.mediaId!);
    if (!rt) return null;
    let e = this.pool.get(c.id);
    if (e && e.mediaId !== c.mediaId) {
      this.dropVideo(c.id);
      e = undefined;
    }
    if (!e) {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.crossOrigin = 'anonymous';
      v.src = rt.url;
      const redraw = () => this.onNeedsRedraw();
      v.addEventListener('seeked', redraw);
      v.addEventListener('loadeddata', redraw);
      e = { v, mediaId: c.mediaId!, used: performance.now() };
      this.pool.set(c.id, e);
    }
    e.used = performance.now();
    return e.v;
  }

  private dropVideo(id: string) {
    const e = this.pool.get(id);
    if (!e) return;
    e.v.pause();
    e.v.removeAttribute('src');
    e.v.load();
    this.pool.delete(id);
    const t = this.srcTex.get(id);
    if (t) {
      this.gl.deleteTexture(t.tex);
      this.srcTex.delete(id);
    }
  }

  private gcPool(keep: Set<string>) {
    const now = performance.now();
    for (const [id, e] of this.pool) {
      if (keep.has(id)) continue;
      if (!e.v.paused) e.v.pause();
      if (now - e.used > 15000 || this.pool.size > 24) this.dropVideo(id);
    }
  }

  private visibleVideoClips(p: Project, t: number, lookahead = 0) {
    const out: { clip: Clip; preroll: boolean }[] = [];
    for (const tr of p.tracks) {
      if (tr.kind !== 'video' || tr.hidden) continue;
      const clips = trackClips(p, tr.id);
      for (const c of activeOnTrack(clips, t)) if (c.type === 'video') out.push({ clip: c, preroll: false });
      if (lookahead > 0) {
        for (const c of clips) {
          if (c.type === 'video' && c.start > t && c.start <= t + lookahead) out.push({ clip: c, preroll: true });
        }
      }
    }
    return out;
  }

  private srcTimeFor(p: Project, c: Clip, t: number) {
    const m = getMedia(p, c.mediaId);
    const dur = m?.duration || 0;
    return Math.min(Math.max(sourceTime(c, t, false), 0), Math.max(0, dur - 0.02));
  }

  /** Keep video elements in sync with the timeline. `playing` uses native playback for smoothness. */
  syncVideos(p: Project, t: number, playing: boolean) {
    const keep = new Set<string>();
    for (const { clip: c, preroll } of this.visibleVideoClips(p, t, playing ? 1.5 : 0)) {
      const v = this.getVideo(c);
      if (!v) continue;
      keep.add(c.id);
      const inRange = t >= c.start && t < clipEnd(c);
      const target = this.srcTimeFor(p, c, preroll ? c.start : t);
      if (playing && !preroll && inRange && !c.reverse && c.speed >= 0.0625 && c.speed <= 16) {
        if (v.playbackRate !== c.speed) v.playbackRate = c.speed;
        if (v.paused) {
          v.currentTime = target;
          v.play().catch(() => {});
        } else if (Math.abs(v.currentTime - target) > 0.3) {
          v.currentTime = target;
        }
      } else {
        if (!v.paused) v.pause();
        const tol = preroll ? 0.05 : 0.5 / p.fps;
        if (!v.seeking && Math.abs(v.currentTime - target) > tol) v.currentTime = target;
      }
    }
    this.gcPool(keep);
  }

  /** Exact seek of every visible video (used for export and frame-accurate snapshots). */
  async prepareExact(p: Project, t: number) {
    const tasks: Promise<void>[] = [];
    for (const { clip: c } of this.visibleVideoClips(p, t)) {
      const v = this.getVideo(c);
      if (!v) continue;
      if (!v.paused) v.pause();
      const target = this.srcTimeFor(p, c, t);
      tasks.push(
        new Promise<void>((res) => {
          const ready = () => v.readyState >= 2 && !v.seeking;
          if (Math.abs(v.currentTime - target) < 1e-4 && ready()) return res();
          let done = false;
          const fin = () => {
            if (done) return;
            done = true;
            v.removeEventListener('seeked', onSeek);
            res();
          };
          const onSeek = () => {
            if (v.readyState >= 2) fin();
            else v.addEventListener('loadeddata', fin, { once: true });
          };
          v.addEventListener('seeked', onSeek);
          if (v.readyState < 1) v.addEventListener('loadedmetadata', () => (v.currentTime = target), { once: true });
          else v.currentTime = target;
          setTimeout(fin, 5000);
        }),
      );
    }
    await Promise.all(tasks);
  }

  // ---------- textures ----------
  private uploadSource(key: string, src: TexImageSource, ref?: unknown, always = true) {
    const gl = this.gl;
    let e = this.srcTex.get(key);
    if (!e) {
      e = { tex: this.newTex() };
      this.srcTex.set(key, e);
    } else if (!always && e.ref === ref) return e.tex;
    gl.bindTexture(gl.TEXTURE_2D, e.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    e.ref = ref;
    return e.tex;
  }

  private colorTex(key: string, hex: string) {
    const gl = this.gl;
    let e = this.srcTex.get(key);
    if (!e) {
      e = { tex: this.newTex() };
      this.srcTex.set(key, e);
    }
    if (e.ref !== hex) {
      const [r, g, b] = hexToRgb(hex);
      gl.bindTexture(gl.TEXTURE_2D, e.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([r * 255, g * 255, b * 255, 255]));
      e.ref = hex;
    }
    return e.tex;
  }

  private lut(l: Lut) {
    const gl = this.gl;
    const e = this.lutTex.get(l.id);
    if (e && e.data === l.data) return e.tex;
    const tex = e?.tex ?? gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, l.size, l.size, l.size, 0, gl.RGB, gl.FLOAT, new Float32Array(l.data));
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.lutTex.set(l.id, { tex, data: l.data });
    return tex;
  }

  private mask(id: string, m: { data: Uint8Array; w: number; h: number }) {
    const gl = this.gl;
    let tex = this.maskTex.get(id);
    if (!tex) {
      tex = this.newTex();
      this.maskTex.set(id, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, m.w, m.h, 0, gl.RED, gl.UNSIGNED_BYTE, m.data);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    return tex;
  }

  // ---------- rendering ----------
  private drawFull(prog: { p: WebGLProgram }) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  render(p: Project, t: number, time = performance.now() / 1000) {
    const gl = this.gl;
    const W = this.canvas.width, H = this.canvas.height;
    this.ensureFbos(W, H);
    gl.viewport(0, 0, W, H);
    // clear to background
    this.cur = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[0].fb);
    gl.useProgram(this.clear.p);
    gl.uniform3fv(this.clear.u('uColor'), hexToRgb(p.bg));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const soloVideo = false;
    for (const tr of p.tracks) {
      if (tr.kind !== 'video' || tr.hidden || soloVideo) continue;
      const clips = trackClips(p, tr.id);
      for (const c of activeOnTrack(clips, t)) this.drawClip(p, clips, c, t, time);
    }

    // present
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.blit.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[this.cur].tex);
    gl.uniform1i(this.blit.u('uTex'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawClip(p: Project, clips: Clip[], c: Clip, t: number, time: number) {
    const gl = this.gl;
    const W = p.width, H = p.height;
    const lt = t - c.start;
    let tex: WebGLTexture | null = null;
    let sw = W, sh = H;
    let fitted = true;
    let anim = { alpha: 1, dx: 0, dy: 0, scale: 1, blur: 0 };
    let maskTex: WebGLTexture | null = null;

    if (c.type === 'video') {
      const v = this.getVideo(c);
      if (!v) return;
      if (v.readyState >= 2 && v.videoWidth) {
        tex = this.uploadSource(c.id, v);
        sw = v.videoWidth;
        sh = v.videoHeight;
        if (c.bgRemove && this.maskProvider) {
          const m = this.maskProvider(c, v, this.exporting);
          if (m) maskTex = this.mask(c.id, m);
        }
      } else {
        const e = this.srcTex.get(c.id);
        if (!e) return;
        tex = e.tex;
        const m = getMedia(p, c.mediaId);
        sw = m?.width || W;
        sh = m?.height || H;
      }
    } else if (c.type === 'image') {
      const img = runtime.get(c.mediaId!)?.image;
      if (!img) return;
      tex = this.uploadSource('img:' + c.mediaId, img, img, false);
      sw = img.naturalWidth;
      sh = img.naturalHeight;
    } else if (c.type === 'text' && c.text) {
      const a = textAnim(c.text, lt, c.duration);
      anim = a;
      const cv = renderText(c.text, a.chars);
      tex = this.uploadSource('txt:' + c.id, cv, cv, false);
      sw = cv.width;
      sh = cv.height;
      fitted = false;
    } else if (c.type === 'solid') {
      tex = this.colorTex('solid:' + c.id, c.solidColor || '#000000');
    } else if (c.type === 'adjustment') {
      tex = this.fbos[this.cur].tex;
    }
    if (!tex) return;

    // layer size in project px
    let lw = sw, lh = sh;
    if (fitted && c.type !== 'solid' && c.type !== 'adjustment') {
      const s = Math.min(W / sw, H / sh);
      lw = sw * s;
      lh = sh * s;
    } else if (c.type === 'solid' || c.type === 'adjustment') {
      lw = W;
      lh = H;
    }

    const P = (k: string) => pv(c, k, lt);
    let cx = W / 2 + P('x') + anim.dx;
    let cy = H / 2 + P('y') + anim.dy;
    let scale = P('scale') * anim.scale;
    let rot = (P('rotation') * Math.PI) / 180;
    let alpha = P('opacity') * anim.alpha;
    let blur = anim.blur;
    let trType = 0, trP = 1;
    const tr = transitionAt(clips, c, t);
    if (tr) {
      const pr = tr.p;
      const e = 1 - Math.pow(1 - pr, 3);
      switch (tr.type) {
        case 'fade': alpha *= pr; break;
        case 'slideLeft': cx += (1 - e) * W; break;
        case 'slideRight': cx -= (1 - e) * W; break;
        case 'slideUp': cy += (1 - e) * H; break;
        case 'slideDown': cy -= (1 - e) * H; break;
        case 'zoom': scale *= 0.4 + 0.6 * e; alpha *= pr; break;
        case 'blur': blur += (1 - pr) * 40; alpha *= Math.min(1, pr * 1.5); break;
        case 'spin': rot += (1 - e) * Math.PI; scale *= Math.max(0.001, e); break;
        default:
          trType = MASK_TRANSITIONS[tr.type] ?? 0;
          trP = pr;
      }
    }
    if (alpha <= 0.0005) return;

    const fx: Record<string, number> = {};
    for (const ef of c.effects) {
      if (!ef.enabled) continue;
      fx[ef.type] = 1;
      for (const k of ['amount', 'softness', 'radius']) {
        const key = `fx.${ef.type}.${k}`;
        fx[`${ef.type}.${k}`] = pv(c, key, lt);
      }
    }
    const fv = (k: string) => fx[k] ?? 0;

    const target = 1 - this.cur;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[target].fb);
    const L = this.layer;
    gl.useProgram(L.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[this.cur].tex);
    gl.uniform1i(L.u('uBack'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(L.u('uSrc'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, maskTex ?? this.dummy2D);
    gl.uniform1i(L.u('uMask'), 2);
    gl.uniform1i(L.u('uHasMask'), maskTex ? 1 : 0);
    const lut = c.lutId ? p.luts.find((l) => l.id === c.lutId) : undefined;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, lut ? this.lut(lut) : this.dummy3D);
    gl.uniform1i(L.u('uLut'), 3);
    gl.uniform1i(L.u('uHasLut'), lut ? 1 : 0);
    gl.uniform1f(L.u('uLutMix'), P('lutMix'));

    gl.uniform2f(L.u('uRes'), W, H);
    gl.uniform2f(L.u('uSize'), lw, lh);
    gl.uniform2f(L.u('uCenter'), cx, cy);
    gl.uniform2f(L.u('uScale'), scale * P('scaleX'), scale * P('scaleY'));
    gl.uniform1f(L.u('uRot'), rot);
    gl.uniform4f(L.u('uCrop'), P('cropL'), P('cropT'), P('cropR'), P('cropB'));
    gl.uniform1f(L.u('uOpacity'), alpha);
    gl.uniform1i(L.u('uBlend'), BLEND_IDS[c.blend] ?? 0);
    gl.uniform2f(L.u('uFlip'), fx.mirror ? -1 : 1, fx.flipV ? -1 : 1);

    gl.uniform1f(L.u('uExposure'), P('exposure'));
    gl.uniform1f(L.u('uContrast'), P('contrast'));
    gl.uniform1f(L.u('uSat'), P('saturation'));
    gl.uniform1f(L.u('uVib'), P('vibrance'));
    gl.uniform1f(L.u('uTemp'), P('temperature'));
    gl.uniform1f(L.u('uTint'), P('tint'));
    gl.uniform1f(L.u('uHue'), (P('hue') * Math.PI) / 180);
    gl.uniform1f(L.u('uHigh'), P('highlights'));
    gl.uniform1f(L.u('uShad'), P('shadows'));
    gl.uniform3f(L.u('uLift'), P('liftR'), P('liftG'), P('liftB'));
    gl.uniform3f(L.u('uGamma'), P('gammaR'), P('gammaG'), P('gammaB'));
    gl.uniform3f(L.u('uGain'), P('gainR'), P('gainG'), P('gainB'));

    gl.uniform1i(L.u('uChroma'), P('chromaOn') > 0.5 ? 1 : 0);
    gl.uniform3fv(L.u('uKey'), hexToRgb(c.chromaColor));
    gl.uniform1f(L.u('uSim'), P('chromaSim'));
    gl.uniform1f(L.u('uSmooth'), P('chromaSmooth'));
    gl.uniform1f(L.u('uSpill'), P('chromaSpill'));

    gl.uniform1f(L.u('uBlur'), blur + (fx.blur ? fv('blur.amount') : 0));
    gl.uniform1f(L.u('uSharpen'), fx.sharpen ? fv('sharpen.amount') : 0);
    gl.uniform1f(L.u('uVigAmt'), fx.vignette ? fv('vignette.amount') : 0);
    gl.uniform1f(L.u('uVigSoft'), fx.vignette ? fv('vignette.softness') : 0.5);
    gl.uniform1f(L.u('uGrain'), fx.grain ? fv('grain.amount') : 0);
    gl.uniform1f(L.u('uPix'), fx.pixelate ? fv('pixelate.amount') : 0);
    gl.uniform1f(L.u('uGray'), fx.grayscale ? fv('grayscale.amount') : 0);
    gl.uniform1f(L.u('uSepia'), fx.sepia ? fv('sepia.amount') : 0);
    gl.uniform1f(L.u('uInvert'), fx.invert ? fv('invert.amount') : 0);
    gl.uniform1f(L.u('uRgb'), fx.rgbSplit ? fv('rgbSplit.amount') : 0);
    gl.uniform1f(L.u('uPoster'), fx.posterize ? fv('posterize.amount') : 0);
    gl.uniform1f(L.u('uGlow'), fx.glow ? fv('glow.amount') : 0);
    gl.uniform1f(L.u('uGlowRad'), fx.glow ? fv('glow.radius') : 1);
    gl.uniform1f(L.u('uTime'), time);
    gl.uniform1i(L.u('uTrType'), trType);
    gl.uniform1f(L.u('uTrP'), trP);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.cur = target;
  }

  /** Read back a small RGBA copy of the last rendered frame (for scopes). */
  readSmall(w: number, h: number): Uint8Array {
    const gl = this.gl;
    if (!this.small || this.small.w !== w || this.small.h !== h) {
      const tex = this.newTex();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.small = { fb, tex, w, h };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.small.fb);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.blit.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[this.cur]?.tex ?? this.dummy2D);
    gl.uniform1i(this.blit.u('uTex'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    return out;
  }

  dispose() {
    for (const id of [...this.pool.keys()]) this.dropVideo(id);
    const ext = this.gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
  }
}
