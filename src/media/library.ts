import type { MediaItem, MediaKind } from '../model/types';
import { uid } from '../model/util';

export interface MediaRuntime {
  blob: Blob;
  url: string;
  buffer?: AudioBuffer;
  reversed?: AudioBuffer;
  peaks?: Float32Array; // PEAKS_PER_SEC max-abs values
  thumbs: { t: number; url: string }[];
  image?: HTMLImageElement;
  ready: Promise<void>;
  status: 'loading' | 'ready' | 'error';
}

export const PEAKS_PER_SEC = 100;
export const runtime = new Map<string, MediaRuntime>();
const listeners = new Set<() => void>();
export const onRuntimeChange = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const notify = () => listeners.forEach((l) => l());

let actx: AudioContext | null = null;
export function audioContext() {
  if (!actx) actx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  return actx;
}

export function kindOf(file: File | Blob, name = ''): MediaKind | null {
  const t = file.type;
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('image/')) return 'image';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['mp4', 'mov', 'webm', 'mkv', 'm4v', 'ogv', 'avi'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus', 'weba'].includes(ext)) return 'audio';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'].includes(ext)) return 'image';
  return null;
}

function loadVideoMeta(url: string): Promise<HTMLVideoElement> {
  return new Promise((res, rej) => {
    const v = document.createElement('video');
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    v.onloadedmetadata = () => res(v);
    v.onerror = () => rej(new Error('Unsupported or corrupt video file'));
    v.src = url;
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Unsupported image'));
    i.src = url;
  });
}

async function getDuration(v: HTMLVideoElement): Promise<number> {
  if (isFinite(v.duration) && v.duration > 0) return v.duration;
  // MediaRecorder webm files report Infinity until seeked to the end
  return new Promise((res) => {
    const done = () => {
      v.removeEventListener('timeupdate', done);
      const d = v.duration;
      v.currentTime = 0;
      res(isFinite(d) ? d : 0);
    };
    v.addEventListener('timeupdate', done);
    v.currentTime = 1e9;
  });
}

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((res) => {
    if (Math.abs(v.currentTime - t) < 1e-3 && v.readyState >= 2) return res();
    const done = () => {
      v.removeEventListener('seeked', done);
      res();
    };
    v.addEventListener('seeked', done);
    v.currentTime = t;
    setTimeout(done, 3000);
  });
}

export function computePeaks(buf: AudioBuffer): Float32Array {
  const n = Math.ceil(buf.duration * PEAKS_PER_SEC);
  const out = new Float32Array(n);
  const step = buf.sampleRate / PEAKS_PER_SEC;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      let m = out[i];
      const s = Math.floor(i * step), e = Math.min(d.length, Math.floor((i + 1) * step));
      for (let j = s; j < e; j += 4) {
        const a = d[j] < 0 ? -d[j] : d[j];
        if (a > m) m = a;
      }
      out[i] = m;
    }
  }
  return out;
}

export function reversedBuffer(id: string): AudioBuffer | undefined {
  const rt = runtime.get(id);
  if (!rt?.buffer) return undefined;
  if (rt.reversed) return rt.reversed;
  const b = rt.buffer;
  const r = new AudioBuffer({ length: b.length, numberOfChannels: b.numberOfChannels, sampleRate: b.sampleRate });
  for (let ch = 0; ch < b.numberOfChannels; ch++) {
    const src = b.getChannelData(ch);
    const dst = r.getChannelData(ch);
    for (let i = 0, n = src.length; i < n; i++) dst[i] = src[n - 1 - i];
  }
  rt.reversed = r;
  return r;
}

async function decodeAudio(blob: Blob): Promise<AudioBuffer | undefined> {
  try {
    const ab = await blob.arrayBuffer();
    return await audioContext().decodeAudioData(ab);
  } catch {
    return undefined;
  }
}

async function makeThumbs(v: HTMLVideoElement, duration: number): Promise<{ t: number; url: string }[]> {
  const count = Math.max(1, Math.min(40, Math.ceil(duration / 2)));
  const h = 72, w = Math.max(1, Math.round((v.videoWidth / Math.max(1, v.videoHeight)) * h));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const out: { t: number; url: string }[] = [];
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? Math.min(duration / 2, 0.5) : (i / (count - 1)) * Math.max(0, duration - 0.05);
    await seek(v, t);
    ctx.drawImage(v, 0, 0, w, h);
    out.push({ t, url: c.toDataURL('image/jpeg', 0.6) });
  }
  return out;
}

/**
 * Register a blob as media. For new imports `existing` is undefined and a MediaItem is created.
 * For projects restored from storage, pass the saved MediaItem.
 */
export async function registerMedia(blob: Blob, name: string, existing?: MediaItem): Promise<MediaItem> {
  const kind = existing?.kind ?? kindOf(blob, name);
  if (!kind) throw new Error(`Unsupported file type: ${name}`);
  const id = existing?.id ?? uid();
  const url = URL.createObjectURL(blob);
  const rt: MediaRuntime = { blob, url, thumbs: [], status: 'loading', ready: Promise.resolve() };
  runtime.set(id, rt);
  const item: MediaItem = existing ?? { id, name, kind, duration: 0, width: 0, height: 0, hasAudio: false, size: blob.size, mime: blob.type };

  const work = async () => {
    if (kind === 'image') {
      const img = await loadImage(url);
      rt.image = img;
      item.width = img.naturalWidth;
      item.height = img.naturalHeight;
      const c = document.createElement('canvas');
      c.height = 72;
      c.width = Math.max(1, Math.round((img.naturalWidth / Math.max(1, img.naturalHeight)) * 72));
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      rt.thumbs = [{ t: 0, url: c.toDataURL('image/jpeg', 0.7) }];
    } else if (kind === 'video') {
      const v = await loadVideoMeta(url);
      item.width = v.videoWidth;
      item.height = v.videoHeight;
      if (!existing) item.duration = await getDuration(v);
      const [buf] = await Promise.all([decodeAudio(blob)]);
      if (buf) {
        rt.buffer = buf;
        rt.peaks = computePeaks(buf);
        if (!existing) item.hasAudio = true;
      }
      rt.thumbs = await makeThumbs(v, item.duration);
      v.removeAttribute('src');
      v.load();
    } else {
      const buf = await decodeAudio(blob);
      if (!buf) throw new Error(`Could not decode audio: ${name}`);
      rt.buffer = buf;
      rt.peaks = computePeaks(buf);
      if (!existing) {
        item.duration = buf.duration;
        item.hasAudio = true;
      }
    }
  };
  rt.ready = work().then(
    () => {
      rt.status = 'ready';
      notify();
    },
    (e) => {
      rt.status = 'error';
      notify();
      throw e;
    },
  );
  if (!existing) await rt.ready;
  else rt.ready.catch(() => {});
  notify();
  return item;
}

export function releaseMedia(id: string) {
  const rt = runtime.get(id);
  if (rt) URL.revokeObjectURL(rt.url);
  runtime.delete(id);
  notify();
}

export function releaseAll() {
  for (const id of [...runtime.keys()]) releaseMedia(id);
}

export function thumbAt(id: string, t: number): string | undefined {
  const th = runtime.get(id)?.thumbs;
  if (!th?.length) return undefined;
  let best = th[0];
  for (const x of th) if (Math.abs(x.t - t) < Math.abs(best.t - t)) best = x;
  return best.url;
}
