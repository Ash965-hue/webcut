import { project, time, toast, ui, newProject } from './model/store';
import type { Clip, MediaItem, Project, TextStyle, TransitionType, EffectType } from './model/types';
import {
  addTextClip, clipEnd, closeGaps, deleteClips, findFreeTrack, getClip, getMedia, insertGap, linked, makeClip,
  placeMedia, projectDuration, splitAt, withLinked, addTrack, sourceTime, displayTracks, trackClips,
} from './model/ops';
import { EFFECTS, fxKey } from './model/props';
import { registerMedia, releaseMedia, kindOf, runtime } from './media/library';
import { putMediaBlob, delMediaBlob, importBundle, exportBundle, resetStorage } from './storage/persist';
import { parseCube } from './engine/lut';
import { player } from './engine/player';
import { uid, download, snapFrame } from './model/util';

export const sel = () => ui.get().selection;
export const selectedClips = (p: Project = project.get()) => sel().map((id) => getClip(p, id)).filter(Boolean) as Clip[];
/** Playhead time, snapped to a nearby edit point (within a frame) or else to the frame grid. */
export const now = () => {
  const p = project.get();
  const t = time.get();
  let best: number | null = null;
  for (const c of p.clips) for (const e of [c.start, c.start + c.duration]) if (Math.abs(e - t) <= 1 / p.fps && (best === null || Math.abs(e - t) < Math.abs(best - t))) best = e;
  return best ?? snapFrame(t, p.fps);
};

export async function importFiles(files: File[] | FileList, placeAt?: { t: number; trackId?: string }) {
  const list = [...files];
  const added: MediaItem[] = [];
  let i = 0;
  for (const f of list) {
    i++;
    const lower = f.name.toLowerCase();
    try {
      if (lower.endsWith('.webcut')) {
        ui.patch({ busy: { label: 'Opening project…', progress: 0 } });
        await importBundle(f);
        toast('Project opened', 'ok');
        continue;
      }
      if (lower.endsWith('.cube')) {
        const lut = parseCube(await f.text(), f.name);
        project.apply((p) => p.luts.push(lut));
        toast(`LUT "${lut.name}" imported`, 'ok');
        continue;
      }
      if (lower.endsWith('.srt') || lower.endsWith('.vtt')) {
        importSubtitles(await f.text());
        continue;
      }
      if (!kindOf(f, f.name)) {
        toast(`Unsupported file: ${f.name}`, 'error');
        continue;
      }
      ui.patch({ busy: { label: `Importing ${f.name} (${i}/${list.length})…`, progress: (i - 1) / list.length } });
      const m = await registerMedia(f, f.name);
      await putMediaBlob(m.id, f).catch(() => toast('Could not store media for autosave (storage full?)', 'error'));
      project.apply((p) => p.media.push(m));
      added.push(m);
    } catch (e: any) {
      toast(e?.message || String(e), 'error');
    }
  }
  ui.patch({ busy: null });
  if (placeAt && added.length) {
    let t = placeAt.t;
    const ids: string[] = [];
    project.apply((p) => {
      for (const m of added) {
        ids.push(...placeMedia(p, m, t, placeAt.trackId));
        t += m.kind === 'image' ? 5 : m.duration;
      }
    });
    ui.patch({ selection: ids });
  }
  if (added.length) toast(`Imported ${added.length} file${added.length > 1 ? 's' : ''}`, 'ok');
  return added;
}

export function addMediaToTimeline(mediaId: string, t?: number, trackId?: string) {
  const m = getMedia(project.get(), mediaId);
  if (!m) return;
  if (runtime.get(mediaId)?.status === 'loading' && m.kind !== 'image') toast('Media is still processing…');
  const at = t ?? playheadInsertPoint();
  let ids: string[] = [];
  project.apply((p) => (ids = placeMedia(p, m, at, trackId)));
  ui.patch({ selection: ids });
}

function playheadInsertPoint() {
  return now();
}

export async function removeMedia(mediaId: string) {
  const p = project.get();
  const used = p.clips.filter((c) => c.mediaId === mediaId).length;
  if (used && !confirm(`This media is used by ${used} clip(s). Remove it and its clips?`)) return;
  project.apply((d) => {
    d.clips = d.clips.filter((c) => c.mediaId !== mediaId);
    d.media = d.media.filter((m) => m.id !== mediaId);
  });
  releaseMedia(mediaId);
  delMediaBlob(mediaId).catch(() => {});
}

export function split() {
  const t = now();
  let created: string[] = [];
  project.apply((p) => (created = splitAt(p, t, sel())));
  if (!created.length) toast('Nothing to split at the playhead');
}

export function splitAtTime(t: number, clipId: string) {
  project.apply((p) => splitAt(p, t, [clipId]));
}

export function del(ripple = false) {
  const ids = sel();
  if (!ids.length) return;
  project.apply((p) => deleteClips(p, ids, ripple));
  ui.patch({ selection: [] });
}

let clipboard: Clip[] = [];
export function copy() {
  const p = project.get();
  clipboard = withLinked(p, sel()).map((id) => structuredClone(getClip(p, id)!)).filter(Boolean);
  if (clipboard.length) toast(`Copied ${clipboard.length} clip(s)`);
}
export function cut() {
  copy();
  del(false);
}
export function paste() {
  if (!clipboard.length) return;
  const t = now();
  const min = Math.min(...clipboard.map((c) => c.start));
  const ids: string[] = [];
  project.apply((p) => {
    const linkMap = new Map<string, string>();
    for (const src of clipboard) {
      const c = structuredClone(src);
      c.id = uid();
      c.start = t + (c.start - min);
      if (c.link) {
        if (!linkMap.has(c.link)) linkMap.set(c.link, uid());
        c.link = linkMap.get(c.link);
      }
      const tr = p.tracks.find((x) => x.id === c.trackId);
      const kind = tr?.kind ?? (c.type === 'audio' ? 'audio' : 'video');
      c.trackId = findFreeTrack(p, kind, c.start, clipEnd(c), c.trackId).id;
      p.clips.push(c);
      ids.push(c.id);
    }
  });
  ui.patch({ selection: ids });
}
export function duplicate() {
  const p = project.get();
  const clips = withLinked(p, sel()).map((id) => getClip(p, id)!).filter(Boolean);
  if (!clips.length) return;
  const end = Math.max(...clips.map(clipEnd));
  const min = Math.min(...clips.map((c) => c.start));
  clipboard = clips.map((c) => structuredClone(c));
  const save = time.get();
  time.set(end);
  paste();
  time.set(save);
  void min;
}

export function selectAll() {
  ui.patch({ selection: project.get().clips.map((c) => c.id) });
}

export function addText(style: Partial<TextStyle> = {}, props: Record<string, number> = {}, duration = 4) {
  let id = '';
  project.apply((p) => (id = addTextClip(p, now(), style, duration, props).id));
  ui.patch({ selection: [id], inspectorTab: 'text' });
}

export function addGenerator(type: 'solid' | 'adjustment', color = '#1a1a2e') {
  let id = '';
  project.apply((p) => {
    const t = now();
    const tr = findFreeTrack(p, 'video', t, t + 5);
    const c = makeClip({ trackId: tr.id, type, start: t, duration: 5, name: type === 'solid' ? 'Color' : 'Adjustment Layer', solidColor: color });
    p.clips.push(c);
    id = c.id;
  });
  ui.patch({ selection: [id] });
}

export function updateClips(ids: string[], fn: (c: Clip, p: Project) => void, live = false) {
  const f = (p: Project) => {
    for (const id of ids) {
      const c = getClip(p, id);
      if (c) fn(c, p);
    }
  };
  live ? project.live(f) : project.apply(f);
}

export function applyEffect(type: EffectType, ids = sel()) {
  const p = project.get();
  const targets = ids.filter((id) => getClip(p, id)?.type !== 'audio');
  if (!targets.length) return toast('Select a video, image or text clip first');
  updateClips(targets, (c) => {
    if (c.effects.some((e) => e.type === type)) return;
    c.effects.push({ id: uid(), type, enabled: true });
    for (const prm of EFFECTS[type].params) if (c.props[fxKey(type, prm.key)] === undefined) c.props[fxKey(type, prm.key)] = prm.def;
  });
  ui.patch({ inspectorTab: 'effects' });
  toast(`${EFFECTS[type].label} applied`, 'ok');
}

export function applyTransition(type: TransitionType, where: 'in' | 'out' | 'both', duration = 0.8, ids = sel()) {
  const p = project.get();
  const targets = ids.filter((id) => getClip(p, id)?.type !== 'audio');
  if (!targets.length) return toast('Select a clip first');
  updateClips(targets, (c) => {
    const d = Math.min(duration, c.duration / (where === 'both' ? 2 : 1));
    if (where !== 'out') c.transIn = { type, duration: d };
    if (where !== 'in') c.transOut = { type, duration: d };
  });
  toast('Transition applied', 'ok');
}

export function toggleLink() {
  const p = project.get();
  const clips = selectedClips(p);
  if (!clips.length) return;
  const anyLinked = clips.some((c) => c.link);
  if (anyLinked) {
    const ids = withLinked(p, clips.map((c) => c.id));
    project.apply((d) => ids.forEach((id) => (getClip(d, id)!.link = undefined)));
    toast('Unlinked');
  } else if (clips.length >= 2) {
    const l = uid();
    project.apply((d) => clips.forEach((c) => (getClip(d, c.id)!.link = l)));
    toast('Linked');
  }
}

export function freezeFrame() {
  const p = project.get();
  const t = now();
  const c = selectedClips(p).find((c) => c.type === 'video' && t >= c.start && t < clipEnd(c));
  if (!c) return toast('Select a video clip under the playhead');
  const rt = runtime.get(c.mediaId!);
  if (!rt) return;
  const v = document.createElement('video');
  v.muted = true;
  v.src = rt.url;
  v.preload = 'auto';
  const st = sourceTime(c, t);
  v.onloadeddata = () => {
    v.currentTime = st;
  };
  v.onseeked = async () => {
    const cv = document.createElement('canvas');
    cv.width = v.videoWidth;
    cv.height = v.videoHeight;
    cv.getContext('2d')!.drawImage(v, 0, 0);
    const blob = await new Promise<Blob>((r) => cv.toBlob((b) => r(b!), 'image/png'));
    const file = new File([blob], `Freeze ${c.name}.png`, { type: 'image/png' });
    const m = await registerMedia(file, file.name);
    await putMediaBlob(m.id, file).catch(() => {});
    const dur = 2;
    project.apply((d) => {
      d.media.push(m);
      splitAt(d, t, [c.id]);
      const affected = [c.trackId, ...linked(d, getClip(d, c.id)!).map((l) => l.trackId)];
      insertGap(d, t, dur, affected);
      const fc = makeClip({ trackId: c.trackId, type: 'image', start: t, duration: dur, mediaId: m.id, name: 'Freeze Frame' });
      fc.props = { ...getClip(d, c.id)!.props };
      fc.kf = {};
      d.clips.push(fc);
    });
    toast('Freeze frame inserted', 'ok');
    v.removeAttribute('src');
  };
}

export function setInOut(which: 'in' | 'out' | 'clear') {
  const t = now();
  project.apply((p) => {
    if (which === 'clear') {
      delete p.inPoint;
      delete p.outPoint;
    } else if (which === 'in') {
      p.inPoint = t;
      if (p.outPoint !== undefined && p.outPoint <= t) delete p.outPoint;
    } else {
      p.outPoint = t;
      if (p.inPoint !== undefined && p.inPoint >= t) delete p.inPoint;
    }
  });
}

export function addMarker() {
  const t = now();
  project.apply((p) => p.markers.push({ id: uid(), t, name: `Marker ${p.markers.length + 1}`, color: '#ffb020' }));
}

export function editPoints(p: Project) {
  const s = new Set<number>([0]);
  for (const c of p.clips) {
    s.add(Math.round(c.start * 1000) / 1000);
    s.add(Math.round(clipEnd(c) * 1000) / 1000);
  }
  return [...s].sort((a, b) => a - b);
}

export function jumpEdit(dir: 1 | -1) {
  const t = time.get();
  const pts = [...editPoints(project.get()), ...project.get().markers.map((m) => m.t)].sort((a, b) => a - b);
  const target = dir > 0 ? pts.find((x) => x > t + 1e-3) : [...pts].reverse().find((x) => x < t - 1e-3);
  if (target !== undefined) {
    player.pause();
    player.seek(target);
  }
}

export function zoomToFit() {
  const p = project.get();
  const d = Math.max(5, projectDuration(p));
  const w = (document.querySelector('.tl-scroll') as HTMLElement)?.clientWidth || 1000;
  ui.patch({ zoom: Math.max(2, (w - 40) / d), scrollX: 0 });
}

export function zoomBy(f: number) {
  ui.patch({ zoom: Math.min(2000, Math.max(1, ui.get().zoom * f)) });
}

export async function newProjectAction() {
  if (project.get().clips.length && !confirm('Start a new project? The current project will be closed (export it first if you need it).')) return;
  player.pause();
  await resetStorage();
  project.load(newProject());
  time.set(0);
  ui.patch({ selection: [] });
}

export async function saveBundle() {
  const p = project.get();
  ui.patch({ busy: { label: 'Packaging project…', progress: 0.5 } });
  try {
    const b = await exportBundle(p);
    download(b, `${p.name.replace(/[^\w\- ]+/g, '_')}.webcut`);
  } finally {
    ui.patch({ busy: null });
  }
}

export function importSubtitles(text: string) {
  const cues: { s: number; e: number; text: string }[] = [];
  const toSec = (s: string) => {
    const m = /(?:(\d+):)?(\d+):(\d+)[.,](\d+)/.exec(s.trim());
    if (!m) return 0;
    return (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000;
  };
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean);
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->');
    cues.push({ s: toSec(a), e: toSec(b), text: lines.slice(ti + 1).join('\n').replace(/<[^>]+>/g, '') });
  }
  if (!cues.length) return toast('No subtitle cues found', 'error');
  addCaptionClips(cues);
}

export const CAPTION_STYLE: Partial<TextStyle> = {
  size: 54, weight: 700, color: '#ffffff', bgOpacity: 0.6, bgColor: '#000000', bgPadding: 16, bgRadius: 10,
  shadowBlur: 0, shadowOffset: 0, animIn: 'none', animOut: 'none', strokeWidth: 0,
};

export function addCaptionClips(cues: { s: number; e: number; text: string }[], style: Partial<TextStyle> = CAPTION_STYLE) {
  const group = uid();
  project.apply((p) => {
    const tr = addTrack(p, 'video');
    tr.name = 'Captions';
    const y = p.height / 2 - p.height * 0.12;
    for (const cue of cues) {
      if (cue.e - cue.s < 0.05) continue;
      const c = addTextClip(p, cue.s, { ...style, text: cue.text }, cue.e - cue.s, { y }, tr.id);
      c.captionGroup = group;
      c.name = cue.text.slice(0, 30);
    }
  });
  toast(`Added ${cues.length} captions`, 'ok');
}

export function exportSubtitles(format: 'srt' | 'vtt') {
  const p = project.get();
  const caps = p.clips.filter((c) => c.type === 'text' && c.text).sort((a, b) => a.start - b.start);
  if (!caps.length) return toast('No text/caption clips to export');
  const f = (t: number) => {
    const ms = Math.round(t * 1000);
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${pad(h)}:${pad(m)}:${pad(s)}${format === 'srt' ? ',' : '.'}${pad(ms % 1000, 3)}`;
  };
  let out = format === 'vtt' ? 'WEBVTT\n\n' : '';
  caps.forEach((c, i) => {
    out += `${format === 'srt' ? i + 1 + '\n' : ''}${f(c.start)} --> ${f(clipEnd(c))}\n${c.text!.text}\n\n`;
  });
  download(new Blob([out], { type: 'text/plain' }), `${p.name}.${format}`);
}

export function closeGapsSelected() {
  const p = project.get();
  const tracks = new Set(selectedClips(p).map((c) => c.trackId));
  if (!tracks.size) displayTracks(p).forEach((t) => tracks.add(t.id));
  project.apply((d) => tracks.forEach((t) => closeGaps(d, t)));
}

export function nudge(dir: number) {
  const ids = sel();
  if (!ids.length) return;
  const fps = project.get().fps;
  project.apply((p) => {
    for (const id of withLinked(p, ids)) {
      const c = getClip(p, id);
      if (c) c.start = Math.max(0, c.start + dir / fps);
    }
  });
}

export { trackClips };
