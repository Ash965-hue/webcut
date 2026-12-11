import type { Clip, MediaItem, Project, TextStyle, Track, TrackKind } from './types';
import { newTrack } from './store';
import { uid } from './util';

export const EPS = 1e-6;
/** Clips closer than this are treated as touching (for transitions). */
export const ADJ = 0.021;
export const clipEnd = (c: Clip) => c.start + c.duration;
export const isVisualClip = (c: Clip) => c.type !== 'audio';
export const isMediaClip = (c: Clip) => c.type === 'video' || c.type === 'audio' || c.type === 'image';

export function projectDuration(p: Project) {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export function getTrack(p: Project, id: string) {
  return p.tracks.find((t) => t.id === id);
}
export function getClip(p: Project, id: string) {
  return p.clips.find((c) => c.id === id);
}
export function getMedia(p: Project, id?: string) {
  return id ? p.media.find((m) => m.id === id) : undefined;
}

export function trackClips(p: Project, trackId: string) {
  return p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
}

/** Tracks in the order they are displayed in the timeline (top to bottom). */
export function displayTracks(p: Project): Track[] {
  const v = p.tracks.filter((t) => t.kind === 'video').reverse();
  const a = p.tracks.filter((t) => t.kind === 'audio');
  return [...v, ...a];
}

/** Map timeline time to source media time for a clip. */
export function sourceTime(c: Clip, t: number, clampLocal = true) {
  let local = t - c.start;
  if (clampLocal) local = Math.min(Math.max(local, 0), c.duration);
  return Math.max(0, c.in + (c.reverse ? c.duration - local : local) * c.speed);
}

/** Transition state of a clip at time t: progress p (0 = invisible, 1 = fully in) and type. */
export function transitionAt(clips: Clip[], c: Clip, t: number): { p: number; type: string } | null {
  const end = clipEnd(c);
  if (c.transIn) {
    const d = c.transIn.duration;
    const idx = clips.indexOf(c);
    const prev = idx > 0 ? clips[idx - 1] : undefined;
    const ws = prev && Math.abs(clipEnd(prev) - c.start) < ADJ ? c.start - d / 2 : c.start;
    if (t < ws + d) return { p: Math.min(1, Math.max(0, (t - ws) / d)), type: c.transIn.type };
  }
  if (c.transOut) {
    const d = c.transOut.duration;
    if (t > end - d) return { p: Math.min(1, Math.max(0, (end - t) / d)), type: c.transOut.type };
  }
  return null;
}

export function sourceLimit(p: Project, c: Clip) {
  if (c.type === 'video' || c.type === 'audio') return getMedia(p, c.mediaId)?.duration ?? Infinity;
  return Infinity;
}

export function linked(p: Project, c: Clip) {
  return c.link ? p.clips.filter((o) => o.link === c.link && o.id !== c.id) : [];
}

export function withLinked(p: Project, ids: string[]) {
  const set = new Set(ids);
  for (const id of ids) {
    const c = getClip(p, id);
    if (c) for (const l of linked(p, c)) set.add(l.id);
  }
  return [...set];
}

export function addTrack(p: Project, kind: TrackKind): Track {
  const n = p.tracks.filter((t) => t.kind === kind).length + 1;
  const t = newTrack(kind, (kind === 'video' ? 'V' : 'A') + n);
  if (kind === 'video') {
    const lastV = p.tracks.map((t) => t.kind).lastIndexOf('video');
    p.tracks.splice(lastV + 1, 0, t);
  } else p.tracks.push(t);
  return t;
}

export function isRangeFree(p: Project, trackId: string, a: number, b: number, exclude: Set<string> = new Set()) {
  return !p.clips.some((c) => c.trackId === trackId && !exclude.has(c.id) && c.start < b - EPS && clipEnd(c) > a + EPS);
}

export function findFreeTrack(p: Project, kind: TrackKind, a: number, b: number, prefer?: string): Track {
  const pref = prefer ? getTrack(p, prefer) : undefined;
  if (pref && pref.kind === kind && !pref.locked && isRangeFree(p, pref.id, a, b)) return pref;
  const list = p.tracks.filter((t) => t.kind === kind && !t.locked);
  for (const t of list) if (isRangeFree(p, t.id, a, b)) return t;
  return addTrack(p, kind);
}

function shiftKf(c: Clip, dt: number) {
  for (const k of Object.keys(c.kf)) c.kf[k] = c.kf[k].map((f) => ({ ...f, t: f.t + dt }));
}

/** Split a clip at timeline time t. Returns the new right-hand clip (or null). Mutates p. */
export function splitClip(p: Project, c: Clip, t: number, linkMap?: Map<string, string>): Clip | null {
  if (t <= c.start + EPS || t >= clipEnd(c) - EPS) return null;
  const leftDur = t - c.start;
  const right: Clip = structuredClone(c);
  right.id = uid();
  right.start = t;
  right.duration = c.duration - leftDur;
  if (c.reverse) {
    // left part keeps the later source portion
    c.in = c.in + right.duration * c.speed;
  } else {
    right.in = c.in + leftDur * c.speed;
  }
  c.duration = leftDur;
  shiftKf(right, -leftDur);
  delete c.transOut;
  delete right.transIn;
  c.props.fadeOut = 0;
  right.props.fadeIn = 0;
  if (c.link) {
    if (linkMap) {
      if (!linkMap.has(c.link)) linkMap.set(c.link, uid());
      right.link = linkMap.get(c.link);
    } else right.link = undefined;
  }
  p.clips.push(right);
  return right;
}

/** Overwrite: clear [a,b) on a track, trimming/splitting/removing existing clips. */
export function clearRange(p: Project, trackId: string, a: number, b: number, exclude: Set<string>) {
  for (const c of [...p.clips]) {
    if (c.trackId !== trackId || exclude.has(c.id)) continue;
    const e = clipEnd(c);
    if (c.start >= b - EPS || e <= a + EPS) continue;
    if (c.start >= a - EPS && e <= b + EPS) {
      p.clips.splice(p.clips.indexOf(c), 1);
    } else if (c.start < a && e > b) {
      const r = splitClip(p, c, b);
      if (r) r.link = undefined;
      trimTo(c, c.start, a);
    } else if (c.start < a) {
      trimTo(c, c.start, a);
    } else {
      trimTo(c, b, e);
    }
  }
}

/** Trim a clip to [s,e] in timeline time without moving its content. */
function trimTo(c: Clip, s: number, e: number) {
  const ds = s - c.start;
  const newDur = e - s;
  if (c.reverse) {
    const de = clipEnd(c) - e;
    c.in += de * c.speed;
  } else {
    c.in += ds * c.speed;
  }
  if (ds) shiftKf(c, -ds);
  c.start = s;
  c.duration = newDur;
}

export function splitAt(p: Project, t: number, ids: string[]): string[] {
  const linkMap = new Map<string, string>();
  let targets: Clip[];
  if (ids.length) targets = withLinked(p, ids).map((id) => getClip(p, id)!).filter(Boolean);
  else targets = p.clips.filter((c) => !getTrack(p, c.trackId)?.locked);
  const created: string[] = [];
  for (const c of targets) {
    if (c.start < t - EPS && clipEnd(c) > t + EPS) {
      const r = splitClip(p, c, t, linkMap);
      if (r) created.push(r.id);
    }
  }
  return created;
}

export function deleteClips(p: Project, ids: string[], ripple: boolean) {
  const all = withLinked(p, ids);
  const removed = p.clips.filter((c) => all.includes(c.id));
  p.clips = p.clips.filter((c) => !all.includes(c.id));
  if (ripple) {
    const byTrack = new Map<string, Clip[]>();
    for (const c of removed) {
      const arr = byTrack.get(c.trackId) || [];
      arr.push(c);
      byTrack.set(c.trackId, arr);
    }
    for (const [trackId, arr] of byTrack) {
      arr.sort((a, b) => b.start - a.start);
      for (const r of arr) {
        for (const c of p.clips) if (c.trackId === trackId && c.start >= clipEnd(r) - EPS) c.start -= r.duration;
      }
    }
  }
}

export function insertGap(p: Project, t: number, d: number, trackIds?: string[]) {
  for (const c of p.clips) {
    if (trackIds && !trackIds.includes(c.trackId)) continue;
    if (c.start >= t - EPS) c.start += d;
  }
}

export function closeGaps(p: Project, trackId: string) {
  let cur = 0;
  for (const c of trackClips(p, trackId)) {
    const shift = c.start - cur;
    if (shift > EPS) {
      for (const l of [c, ...linked(p, c)]) l.start -= shift;
    }
    cur = clipEnd(c);
  }
}

export function makeClip(partial: Partial<Clip> & Pick<Clip, 'trackId' | 'type' | 'start' | 'duration'>): Clip {
  return {
    id: uid(),
    name: partial.type,
    in: 0,
    speed: 1,
    reverse: false,
    props: {},
    kf: {},
    blend: 'normal',
    effects: [],
    chromaColor: '#00ff00',
    bgRemove: false,
    ...partial,
  };
}

export const DEFAULT_IMAGE_DUR = 5;

/** Place a media item on the timeline (with linked audio for videos that have sound). */
export function placeMedia(p: Project, m: MediaItem, start: number, trackId?: string): string[] {
  const dur = m.kind === 'image' ? DEFAULT_IMAGE_DUR : m.duration;
  const ids: string[] = [];
  const want = trackId ? getTrack(p, trackId) : undefined;
  if (m.kind === 'audio') {
    const t = findFreeTrack(p, 'audio', start, start + dur, want?.kind === 'audio' ? want.id : undefined);
    const c = makeClip({ trackId: t.id, type: 'audio', start, duration: dur, mediaId: m.id, name: m.name });
    p.clips.push(c);
    ids.push(c.id);
    return ids;
  }
  const vt = findFreeTrack(p, 'video', start, start + dur, want?.kind === 'video' ? want.id : undefined);
  const link = m.kind === 'video' && m.hasAudio ? uid() : undefined;
  const v = makeClip({ trackId: vt.id, type: m.kind === 'image' ? 'image' : 'video', start, duration: dur, mediaId: m.id, name: m.name, link });
  p.clips.push(v);
  ids.push(v.id);
  if (link) {
    const at = findFreeTrack(p, 'audio', start, start + dur);
    const a = makeClip({ trackId: at.id, type: 'audio', start, duration: dur, mediaId: m.id, name: m.name, link });
    p.clips.push(a);
    ids.push(a.id);
  }
  return ids;
}

export function defaultTextStyle(over: Partial<TextStyle> = {}): TextStyle {
  return {
    text: 'Your Title',
    font: 'Inter, Helvetica, Arial, sans-serif',
    size: 96,
    weight: 800,
    italic: false,
    color: '#ffffff',
    align: 'center',
    strokeColor: '#000000',
    strokeWidth: 0,
    shadowColor: '#000000',
    shadowBlur: 12,
    shadowOffset: 4,
    bgColor: '#000000',
    bgOpacity: 0,
    bgPadding: 24,
    bgRadius: 12,
    lineHeight: 1.2,
    letterSpacing: 0,
    animIn: 'fade',
    animOut: 'fade',
    animDur: 0.4,
    ...over,
  };
}

export function addTextClip(p: Project, start: number, style: Partial<TextStyle>, duration = 4, props: Record<string, number> = {}, trackId?: string): Clip {
  const t = findFreeTrack(p, 'video', start, start + duration, trackId);
  const text = defaultTextStyle(style);
  const c = makeClip({ trackId: t.id, type: 'text', start, duration, name: text.text.slice(0, 24), text, props });
  p.clips.push(c);
  return c;
}

/** Move clips (origin snapshot already applied). `trackDelta` is in display-row units within the same kind. */
export function moveClips(p: Project, ids: string[], dt: number, trackDelta: number) {
  const all = withLinked(p, ids);
  const primary = new Set(ids);
  const moving = all.map((id) => getClip(p, id)!).filter(Boolean);
  const minStart = Math.min(...moving.map((c) => c.start));
  if (minStart + dt < 0) dt = -minStart;
  const disp = displayTracks(p);
  for (const c of moving) {
    c.start += dt;
    if (trackDelta && primary.has(c.id)) {
      const tr = getTrack(p, c.trackId)!;
      const sameKind = disp.filter((t) => t.kind === tr.kind);
      const idx = sameKind.indexOf(tr);
      const ni = Math.min(Math.max(idx + trackDelta, 0), sameKind.length - 1);
      if (!sameKind[ni].locked) c.trackId = sameKind[ni].id;
    }
  }
  const ex = new Set(all);
  for (const c of moving) clearRange(p, c.trackId, c.start, clipEnd(c), ex);
}

/** Trim a clip edge by dt seconds (positive = to the right), affecting linked clips too. */
export function trimClip(p: Project, id: string, edge: 'start' | 'end', dt: number, rippleTrim = false) {
  const c = getClip(p, id);
  if (!c) return;
  const group = [c, ...linked(p, c)];
  const minDur = 1 / p.fps;
  // compute allowed dt across group
  for (const g of group) {
    const lim = sourceLimit(p, g);
    const others = trackClips(p, g.trackId).filter((o) => !group.includes(o));
    if (edge === 'start') {
      dt = Math.min(dt, g.duration - minDur);
      dt = Math.max(dt, -g.start);
      const prev = others.filter((o) => clipEnd(o) <= g.start + EPS).pop();
      if (prev && !rippleTrim) dt = Math.max(dt, clipEnd(prev) - g.start);
      if (lim < Infinity) {
        if (!g.reverse) dt = Math.max(dt, -g.in / g.speed);
        else dt = Math.max(dt, -(lim - (g.in + g.duration * g.speed)) / g.speed);
      }
    } else {
      dt = Math.max(dt, minDur - g.duration);
      const next = others.find((o) => o.start >= clipEnd(g) - EPS);
      if (next && !rippleTrim) dt = Math.min(dt, next.start - clipEnd(g));
      if (lim < Infinity) {
        if (!g.reverse) dt = Math.min(dt, (lim - (g.in + g.duration * g.speed)) / g.speed);
        else dt = Math.min(dt, g.in / g.speed);
      }
    }
  }
  for (const g of group) {
    if (edge === 'start') {
      if (!g.reverse) g.in += dt * g.speed;
      g.start += dt;
      g.duration -= dt;
      shiftKf(g, -dt);
    } else {
      if (g.reverse) g.in -= dt * g.speed;
      const oldEnd = clipEnd(g);
      g.duration += dt;
      if (rippleTrim) for (const o of p.clips) if (o.trackId === g.trackId && o !== g && o.start >= oldEnd - EPS) o.start += dt;
    }
  }
}

export function slipClip(p: Project, id: string, ds: number) {
  const c = getClip(p, id);
  if (!c) return;
  for (const g of [c, ...linked(p, c)]) {
    const lim = sourceLimit(p, g);
    const span = g.duration * g.speed;
    let ni = g.in + ds;
    if (lim < Infinity) ni = Math.min(Math.max(ni, 0), Math.max(0, lim - span));
    else ni = Math.max(ni, 0);
    g.in = ni;
  }
}

export function setSpeed(p: Project, id: string, speed: number) {
  const c = getClip(p, id);
  if (!c) return;
  for (const g of [c, ...linked(p, c)]) {
    const span = g.duration * g.speed;
    const lim = sourceLimit(p, g);
    g.speed = speed;
    g.duration = Math.min(span, lim - g.in) / speed;
    clearRange(p, g.trackId, g.start, clipEnd(g), new Set([g.id, ...linked(p, g).map((x) => x.id)]));
  }
}

/** Active clips on a track at time t (normally one; two during a same-track transition). */
export function activeOnTrack(clips: Clip[], t: number): Clip[] {
  const out: Clip[] = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const next = clips[i + 1];
    let end = clipEnd(c);
    // outgoing clip extends under the incoming clip's transition
    if (next && next.transIn && Math.abs(next.start - end) < ADJ) end += next.transIn.duration / 2;
    let start = c.start;
    const prev = clips[i - 1];
    if (c.transIn && prev && Math.abs(clipEnd(prev) - c.start) < ADJ) start -= c.transIn.duration / 2;
    if (t >= start && t < end) out.push(c);
  }
  return out;
}
