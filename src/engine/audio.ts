import type { Clip, Project } from '../model/types';
import { pv } from '../model/props';
import { clipEnd, getTrack } from '../model/ops';
import { runtime, reversedBuffer } from '../media/library';

export interface ScheduledNodes {
  sources: AudioBufferSourceNode[];
  nodes: AudioNode[];
}

/** Clips that are audible (respecting mute/solo). */
export function audibleClips(p: Project): Clip[] {
  const anySolo = p.tracks.some((t) => t.kind === 'audio' && t.solo);
  return p.clips.filter((c) => {
    if (c.type !== 'audio') return false;
    const tr = getTrack(p, c.trackId);
    if (!tr || tr.muted) return false;
    if (anySolo && !tr.solo) return false;
    return true;
  });
}

/** Clip gain at clip-local time (volume keyframes × fades). */
export function clipGain(c: Clip, lt: number) {
  let g = pv(c, 'volume', lt);
  const fi = c.props.fadeIn || 0, fo = c.props.fadeOut || 0;
  if (fi > 0 && lt < fi) g *= Math.max(0, lt / fi);
  if (fo > 0 && lt > c.duration - fo) g *= Math.max(0, (c.duration - lt) / fo);
  return g;
}

/**
 * Schedule all audible clips between [from, until) onto `dest`, with timeline time `from`
 * mapped to context time `ctxStart`.
 */
export function scheduleMix(ctx: BaseAudioContext, dest: AudioNode, p: Project, from: number, ctxStart: number, until = Infinity): ScheduledNodes {
  const out: ScheduledNodes = { sources: [], nodes: [] };
  for (const c of audibleClips(p)) {
    const end = Math.min(clipEnd(c), until);
    if (end <= from || c.start >= until) continue;
    const rt = runtime.get(c.mediaId!);
    const buf = c.reverse ? reversedBuffer(c.mediaId!) : rt?.buffer;
    if (!buf) continue;
    const track = getTrack(p, c.trackId)!;
    const l0 = Math.max(0, from - c.start); // local start
    const l1 = end - c.start; // local end
    const when = ctxStart + Math.max(0, c.start - from);
    let offset = c.reverse ? buf.duration - (c.in + c.duration * c.speed) + l0 * c.speed : c.in + l0 * c.speed;
    if (offset < 0 || offset >= buf.duration) continue;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = c.speed;
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    // automation curve
    const span = l1 - l0;
    const n = Math.max(2, Math.min(4000, Math.ceil(span * 30)));
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = clipGain(c, l0 + (span * i) / (n - 1)) * track.volume;
    try {
      gain.gain.setValueCurveAtTime(curve, when, Math.max(0.001, span));
    } catch {
      gain.gain.value = curve[0];
    }
    const pans = c.kf.pan?.length;
    if (pans) {
      const pc = new Float32Array(n);
      for (let i = 0; i < n; i++) pc[i] = pv(c, 'pan', l0 + (span * i) / (n - 1));
      try {
        pan.pan.setValueCurveAtTime(pc, when, Math.max(0.001, span));
      } catch {
        pan.pan.value = pc[0];
      }
    } else pan.pan.value = pv(c, 'pan', l0);
    src.connect(gain).connect(pan).connect(dest);
    src.start(when, offset, span * c.speed);
    src.stop(when + span + 0.01);
    out.sources.push(src);
    out.nodes.push(gain, pan);
  }
  return out;
}

export function stopNodes(s: ScheduledNodes | null) {
  if (!s) return;
  for (const src of s.sources) {
    try {
      src.stop();
    } catch {}
    src.disconnect();
  }
  for (const n of s.nodes) n.disconnect();
}

export async function renderMix(p: Project, from: number, to: number, sampleRate = 48000): Promise<AudioBuffer> {
  const len = Math.max(1, Math.ceil((to - from) * sampleRate));
  const ctx = new OfflineAudioContext(2, len, sampleRate);
  scheduleMix(ctx, ctx.destination, p, from, 0, to);
  return ctx.startRendering();
}

export function encodeWav(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels, sr = buf.sampleRate, len = buf.length;
  const data = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o: number, s: string) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  data.setUint32(4, 36 + len * ch * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, ch, true);
  data.setUint32(24, sr, true);
  data.setUint32(28, sr * ch * 2, true);
  data.setUint16(32, ch * 2, true);
  data.setUint16(34, 16, true);
  w(36, 'data');
  data.setUint32(40, len * ch * 2, true);
  const chans = [...Array(ch)].map((_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      data.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}
