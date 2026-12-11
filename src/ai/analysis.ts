import { project, toast, ui } from '../model/store';
import type { Clip, Project } from '../model/types';
import { clipEnd, deleteClips, getClip, linked, splitAt, sourceTime, trackClips, EPS } from '../model/ops';
import { runtime } from '../media/library';
import { uid } from '../model/util';

function audioSource(p: Project, c: Clip): Clip | undefined {
  if (c.type === 'audio') return c;
  return linked(p, c).find((l) => l.type === 'audio');
}

/** Find silent ranges in timeline time for a clip. */
export function findSilences(p: Project, c: Clip, thresholdDb = -40, minDur = 0.5, pad = 0.12): [number, number][] {
  const ac = audioSource(p, c);
  if (!ac) throw new Error('This clip has no audio');
  const buf = runtime.get(ac.mediaId!)?.buffer;
  if (!buf) throw new Error('Audio not decoded yet');
  const thr = Math.pow(10, thresholdDb / 20);
  const win = 0.02;
  const sr = buf.sampleRate;
  const chans = [...Array(buf.numberOfChannels)].map((_, i) => buf.getChannelData(i));
  const steps = Math.floor(ac.duration / win);
  const silent: boolean[] = [];
  for (let i = 0; i < steps; i++) {
    const t = ac.start + i * win;
    const s0 = Math.floor(sourceTime(ac, t) * sr);
    const n = Math.floor(win * ac.speed * sr);
    let sum = 0;
    for (const ch of chans) for (let j = 0; j < n; j++) { const v = ch[s0 + j] || 0; sum += v * v; }
    silent.push(Math.sqrt(sum / Math.max(1, n * chans.length)) < thr);
  }
  const out: [number, number][] = [];
  let i = 0;
  while (i < steps) {
    if (!silent[i]) { i++; continue; }
    let j = i;
    while (j < steps && silent[j]) j++;
    let a = ac.start + i * win, b = ac.start + j * win;
    if (b - a >= minDur) {
      if (i > 0) a += pad;
      if (j < steps) b -= pad;
      if (b - a > 0.05) out.push([a, b]);
    }
    i = j;
  }
  return out;
}

export function removeSilences(clipId: string, thresholdDb: number, minDur: number, pad: number) {
  const p = project.get();
  const c = getClip(p, clipId);
  if (!c) return;
  const ranges = findSilences(p, c, thresholdDb, minDur, pad);
  if (!ranges.length) return toast('No silences found with these settings');
  const total = ranges.reduce((s, r) => s + r[1] - r[0], 0);
  const trackId = c.trackId;
  project.apply((d) => {
    for (const [a, b] of [...ranges].reverse()) {
      const at = (x: number) => trackClips(d, trackId).find((k) => k.start <= x + EPS && clipEnd(k) > x + EPS);
      const m = (a + b) / 2;
      let piece = at(m);
      if (!piece) continue;
      splitAt(d, b, [piece.id]);
      piece = at(m)!;
      splitAt(d, a, [piece.id]);
      piece = at(m)!;
      deleteClips(d, [piece.id], true);
    }
  });
  toast(`Removed ${ranges.length} silences (${total.toFixed(1)}s)`, 'ok');
}

/** Detect hard cuts in a video clip by comparing downscaled frames. */
export async function detectScenes(clipId: string, sensitivity = 0.5): Promise<number> {
  const p = project.get();
  const c = getClip(p, clipId);
  if (!c || c.type !== 'video') throw new Error('Select a video clip');
  const rt = runtime.get(c.mediaId!);
  if (!rt) throw new Error('Media not loaded');
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.src = rt.url;
  await new Promise((r, j) => { v.onloadeddata = r; v.onerror = j; });
  const W = 48, H = 27;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  const step = 1 / 8;
  let prev: Float32Array | null = null;
  const cuts: number[] = [];
  const diffs: number[] = [];
  const n = Math.floor(c.duration / step);
  const seek = (t: number) => new Promise<void>((r) => { v.onseeked = () => r(); v.currentTime = t; });
  const histAt = async (t: number) => {
    await seek(sourceTime(c, t));
    ctx.drawImage(v, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const hist = new Float32Array(48);
    for (let k = 0; k < d.length; k += 4) {
      hist[d[k] >> 4]++;
      hist[16 + (d[k + 1] >> 4)]++;
      hist[32 + (d[k + 2] >> 4)]++;
    }
    for (let k = 0; k < 48; k++) hist[k] /= W * H;
    return hist;
  };
  const dist = (a: Float32Array, b: Float32Array) => {
    let diff = 0;
    for (let k = 0; k < 48; k++) diff += Math.abs(a[k] - b[k]);
    return diff / 6;
  };
  const fstep = 1 / p.fps;
  for (let i = 0; i <= n; i++) {
    const t = c.start + i * step;
    const hist = await histAt(t);
    if (prev) {
      const diff = dist(hist, prev);
      diffs.push(diff);
      const thr = 0.55 - sensitivity * 0.45;
      if (diff > thr && (!cuts.length || t - cuts[cuts.length - 1] > 0.5)) {
        // refine to the exact frame: find the biggest frame-to-frame jump inside (t - step, t]
        const f0 = Math.round((t - step) * p.fps), f1 = Math.round(t * p.fps);
        let best = t, bestD = -1;
        let ph = prev;
        for (let f = f0 + 1; f <= f1; f++) {
          const h = f === f1 ? hist : await histAt((f + 0.25) * fstep);
          const dd = dist(h, ph);
          if (dd > bestD) { bestD = dd; best = f * fstep; }
          ph = h;
        }
        cuts.push(best);
      }
    }
    prev = hist;
    if (i % 4 === 0) ui.patch({ busy: { label: 'Detecting scenes…', progress: i / n } });
  }
  v.removeAttribute('src');
  ui.patch({ busy: null });
  const fps = p.fps;
  const snapped = cuts.map((t) => Math.round(t * fps) / fps).filter((t) => t > c.start + 0.1 && t < clipEnd(c) - 0.1);
  if (snapped.length) {
    project.apply((d) => {
      let id = clipId;
      for (const t of snapped) {
        const created = splitAt(d, t, [id]);
        const right = created.find((x) => getClip(d, x)?.trackId === c.trackId);
        if (right) id = right;
      }
    });
  }
  return snapped.length;
}

/** Measure RMS loudness (dBFS) of a clip's audio. */
export function measureLoudness(p: Project, c: Clip): number {
  const ac = audioSource(p, c);
  const buf = ac && runtime.get(ac.mediaId!)?.buffer;
  if (!ac || !buf) throw new Error('No audio');
  const sr = buf.sampleRate;
  const a = Math.floor(sourceTime(ac, ac.start) * sr), b = Math.floor(sourceTime(ac, clipEnd(ac)) * sr);
  const [s, e] = a < b ? [a, b] : [b, a];
  // gated RMS: ignore near-silent 400ms blocks (approximation of LUFS gating)
  const block = Math.floor(sr * 0.4);
  const blocks: number[] = [];
  for (let i = s; i < e; i += block) {
    let sum = 0, n = 0;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const d = buf.getChannelData(ch);
      for (let j = i; j < Math.min(e, i + block); j += 2) { sum += d[j] * d[j]; n++; }
    }
    const db = 10 * Math.log10(sum / Math.max(1, n) + 1e-12);
    if (db > -60) blocks.push(db);
  }
  if (!blocks.length) return -100;
  const mean = blocks.reduce((x, y) => x + Math.pow(10, y / 10), 0) / blocks.length;
  return 10 * Math.log10(mean);
}

export function normalizeLoudness(ids: string[], targetDb = -16) {
  const p = project.get();
  let n = 0;
  project.apply((d) => {
    for (const id of ids) {
      const c = getClip(d, id);
      if (!c) continue;
      const ac = audioSource(d, c);
      if (!ac) continue;
      const db = measureLoudness(p, ac);
      if (db < -90) continue;
      const gain = Math.min(4, Math.pow(10, (targetDb - db) / 20));
      delete ac.kf.volume;
      ac.props.volume = gain;
      n++;
    }
  });
  toast(n ? `Normalized ${n} clip(s) to ${targetDb} dB` : 'No audio clips selected', n ? 'ok' : 'info');
}

/** Simple onset/beat detection on a clip's audio → timeline markers. */
export function beatMarkers(clipId: string, sensitivity = 0.5) {
  const p = project.get();
  const c = getClip(p, clipId);
  if (!c) return;
  const ac = audioSource(p, c);
  const buf = ac && runtime.get(ac.mediaId!)?.buffer;
  if (!ac || !buf) return toast('No audio in this clip', 'error');
  const sr = buf.sampleRate;
  const hop = 0.02;
  const d = buf.getChannelData(0);
  const energies: number[] = [];
  const steps = Math.floor(ac.duration / hop);
  for (let i = 0; i < steps; i++) {
    const s0 = Math.floor(sourceTime(ac, ac.start + i * hop) * sr);
    let sum = 0;
    const n = Math.floor(hop * sr);
    for (let j = 0; j < n; j++) { const v = d[s0 + j] || 0; sum += v * v; }
    energies.push(sum / n);
  }
  const beats: number[] = [];
  const W = 43; // ~0.86s window
  const k = 1.3 + (1 - sensitivity) * 0.9;
  for (let i = 1; i < steps; i++) {
    let avg = 0, cnt = 0;
    for (let j = Math.max(0, i - W); j < i; j++) { avg += energies[j]; cnt++; }
    avg /= Math.max(1, cnt);
    const t = ac.start + i * hop;
    if (energies[i] > avg * k && energies[i] > energies[i - 1] && energies[i] > 1e-5 && (!beats.length || t - beats[beats.length - 1] > 0.25)) beats.push(t);
  }
  if (!beats.length) return toast('No beats detected');
  project.apply((d) => {
    for (const t of beats) d.markers.push({ id: uid(), t: Math.round(t * d.fps) / d.fps, name: 'Beat', color: '#38d39f' });
  });
  toast(`Added ${beats.length} beat markers`, 'ok');
}
