import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import type { Project } from '../model/types';
import { Engine, type MaskProvider } from './compositor';
import { renderMix } from './audio';

export interface ExportOptions {
  format: 'mp4' | 'webm';
  width: number;
  height: number;
  fps: number;
  bitrate: number; // bits per second
  audioBitrate: number;
  from: number;
  to: number;
  includeAudio: boolean;
  maskProvider?: MaskProvider | null;
  onProgress?: (p: number, info: string) => void;
  signal?: AbortSignal;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

async function pickVideoCodec(format: 'mp4' | 'webm', w: number, h: number, fps: number, bitrate: number) {
  const candidates =
    format === 'mp4'
      ? [
          { codec: 'avc1.640034', mux: 'avc' },
          { codec: 'avc1.640033', mux: 'avc' },
          { codec: 'avc1.4d0034', mux: 'avc' },
          { codec: 'avc1.42003e', mux: 'avc' },
          { codec: 'hvc1.1.6.L153.B0', mux: 'hevc' },
          { codec: 'vp09.00.51.08', mux: 'vp9' },
          { codec: 'av01.0.12M.08', mux: 'av1' },
        ]
      : [
          { codec: 'vp09.00.51.08', mux: 'V_VP9' },
          { codec: 'vp8', mux: 'V_VP8' },
          { codec: 'av01.0.12M.08', mux: 'V_AV1' },
        ];
  for (const c of candidates) {
    for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software'] as const) {
      const config: VideoEncoderConfig = {
        codec: c.codec,
        width: w,
        height: h,
        bitrate,
        framerate: fps,
        hardwareAcceleration: hw,
        latencyMode: 'quality',
        ...(c.mux === 'avc' ? { avc: { format: 'avc' as const } } : {}),
      };
      try {
        const s = await VideoEncoder.isConfigSupported(config);
        if (s.supported) return { config: s.config!, mux: c.mux };
      } catch {}
    }
  }
  return null;
}

async function pickAudioCodec(format: 'mp4' | 'webm', bitrate: number) {
  const candidates = format === 'mp4' ? [{ codec: 'mp4a.40.2', mux: 'aac' }, { codec: 'opus', mux: 'opus' }] : [{ codec: 'opus', mux: 'A_OPUS' }];
  for (const c of candidates) {
    const config: AudioEncoderConfig = { codec: c.codec, sampleRate: 48000, numberOfChannels: 2, bitrate };
    try {
      const s = await AudioEncoder.isConfigSupported(config);
      if (s.supported) return { config: s.config!, mux: c.mux };
    } catch {}
  }
  return null;
}

export function exportSupported() {
  return typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined';
}

export async function exportVideo(p: Project, o: ExportOptions): Promise<Blob> {
  if (!exportSupported()) throw new Error('This browser does not support WebCodecs. Please use a recent Chrome, Edge, Safari or Firefox.');
  const W = even(o.width), H = even(o.height);
  const vc = await pickVideoCodec(o.format, W, H, o.fps, o.bitrate);
  if (!vc) throw new Error(`No ${o.format.toUpperCase()} video encoder available for ${W}×${H} in this browser.`);
  const hasAudioClips = p.clips.some((c) => c.type === 'audio');
  const ac = o.includeAudio && hasAudioClips ? await pickAudioCodec(o.format, o.audioBitrate) : null;

  const duration = Math.max(1 / o.fps, o.to - o.from);
  let muxer: Mp4Muxer<Mp4Target> | WebmMuxer<WebmTarget>;
  if (o.format === 'mp4') {
    muxer = new Mp4Muxer({
      target: new Mp4Target(),
      video: { codec: vc.mux as 'avc' | 'hevc' | 'vp9' | 'av1', width: W, height: H, frameRate: o.fps },
      audio: ac ? { codec: ac.mux as 'aac' | 'opus', sampleRate: 48000, numberOfChannels: 2 } : undefined,
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    });
  } else {
    muxer = new WebmMuxer({
      target: new WebmTarget(),
      video: { codec: vc.mux, width: W, height: H, frameRate: o.fps },
      audio: ac ? { codec: ac.mux, sampleRate: 48000, numberOfChannels: 2 } : undefined,
      firstTimestampBehavior: 'offset',
    });
  }

  let encError: Error | null = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => (encError = e as Error),
  });
  venc.configure(vc.config);

  // ---- audio ----
  if (ac) {
    o.onProgress?.(0, 'Mixing audio…');
    const mix = await renderMix(p, o.from, o.from + duration, 48000);
    const aenc = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (e) => (encError = e as Error),
    });
    aenc.configure(ac.config);
    const L = mix.getChannelData(0), R = mix.getChannelData(1);
    const block = 4800;
    for (let i = 0; i < mix.length; i += block) {
      const n = Math.min(block, mix.length - i);
      const data = new Float32Array(n * 2);
      data.set(L.subarray(i, i + n), 0);
      data.set(R.subarray(i, i + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data });
      aenc.encode(ad);
      ad.close();
    }
    await aenc.flush();
    aenc.close();
  }

  // ---- video ----
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const engine = new Engine(canvas);
  engine.exporting = true;
  engine.maskProvider = o.maskProvider ?? null;
  const total = Math.max(1, Math.round(duration * o.fps));
  const started = performance.now();
  try {
    for (let i = 0; i < total; i++) {
      if (o.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      if (encError) throw encError;
      const t = o.from + i / o.fps;
      await engine.prepareExact(p, t);
      engine.render(p, t, t);
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i / o.fps) * 1e6), duration: Math.round(1e6 / o.fps) });
      venc.encode(frame, { keyFrame: i % Math.round(o.fps * 2) === 0 });
      frame.close();
      while (venc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 2));
      if (i % 5 === 0) {
        const el = (performance.now() - started) / 1000;
        const eta = (el / (i + 1)) * (total - i - 1);
        o.onProgress?.((i + 1) / total, `Frame ${i + 1} / ${total} · ${Math.round(eta)}s left`);
      }
    }
    await venc.flush();
    if (encError) throw encError;
    muxer.finalize();
  } finally {
    try {
      venc.close();
    } catch {}
    engine.dispose();
  }
  const buf = (muxer.target as Mp4Target | WebmTarget).buffer;
  o.onProgress?.(1, 'Done');
  return new Blob([buf], { type: o.format === 'mp4' ? 'video/mp4' : 'video/webm' });
}

export async function snapshotPNG(p: Project, t: number, maskProvider?: MaskProvider | null): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = p.width;
  canvas.height = p.height;
  const engine = new Engine(canvas);
  engine.maskProvider = maskProvider ?? null;
  engine.exporting = true;
  try {
    await engine.prepareExact(p, t);
    engine.render(p, t, t);
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Snapshot failed'))), 'image/png'));
  } finally {
    engine.dispose();
  }
}
