/**
 * Editing tools exposed to the command assistant (Claude) and reused by the offline parser.
 * Each tool takes plain JSON input and returns a short JSON-able result, or throws an Error
 * whose message is reported back to the model as a failed tool call.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { project, time, ui } from '../model/store';
import type { Clip, EffectType, Easing, TextStyle, TransitionType, Project } from '../model/types';
import {
  addTrack, clipEnd, deleteClips, displayTracks, getClip, getMedia, getTrack, linked, makeClip, findFreeTrack,
  moveClips, placeMedia, projectDuration, setSpeed, splitAt, trimClip,
} from '../model/ops';
import { EFFECTS, LOOKS, PROPS, COLOR_KEYS, fxKey, propDef, setProp } from '../model/props';
import { defaultTextStyle } from '../model/ops';
import { player } from '../engine/player';
import { exportVideo } from '../engine/exporter';
import { maskProvider, loadSegmenter } from './bgremove';
import { removeSilences, detectScenes, normalizeLoudness, beatMarkers } from './analysis';
import { autoCaptions } from './captions';
import { download, uid } from '../model/util';

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/* ---------------- project snapshot for the model ---------------- */
export function stateSummary(p: Project = project.get()) {
  const tracks = displayTracks(p);
  return {
    project: { name: p.name, width: p.width, height: p.height, fps: p.fps, background: p.bg, duration: r3(projectDuration(p)), in_point: p.inPoint, out_point: p.outPoint },
    playhead: r3(time.get()),
    selection: ui.get().selection,
    tracks: tracks.map((t) => ({ id: t.id, kind: t.kind, name: t.name, muted: t.muted, solo: t.solo, locked: t.locked, hidden: t.hidden, volume: t.volume })),
    media: p.media.map((m) => ({ id: m.id, name: m.name, kind: m.kind, duration: r3(m.duration), width: m.width, height: m.height, has_audio: m.hasAudio })),
    clips: [...p.clips]
      .sort((a, b) => a.start - b.start)
      .map((c) => {
        const o: Record<string, unknown> = {
          id: c.id, type: c.type, name: c.name, track: getTrack(p, c.trackId)?.name, track_id: c.trackId,
          start: r3(c.start), end: r3(clipEnd(c)),
        };
        if (c.mediaId) Object.assign(o, { media_id: c.mediaId, source_in: r3(c.in) });
        if (c.speed !== 1) o.speed = c.speed;
        if (c.reverse) o.reverse = true;
        if (c.link) o.linked_with = linked(p, c).map((l) => l.id);
        if (Object.keys(c.props).length) o.props = Object.fromEntries(Object.entries(c.props).map(([k, v]) => [k, r3(v)]));
        if (Object.keys(c.kf).length) o.keyframes = Object.fromEntries(Object.entries(c.kf).map(([k, v]) => [k, v.map((f) => [r3(c.start + f.t), r3(f.v), f.e])]));
        if (c.effects.length) o.effects = c.effects.map((e) => e.type + (e.enabled ? '' : ' (off)'));
        if (c.blend !== 'normal') o.blend = c.blend;
        if (c.transIn) o.transition_in = c.transIn;
        if (c.transOut) o.transition_out = c.transOut;
        if (c.lutId) o.lut = c.lutId;
        if (c.bgRemove) o.background_removed = true;
        if ((c.props.chromaOn ?? 0) > 0) o.chroma_key_color = c.chromaColor;
        if (c.text) o.text = { text: c.text.text, size: c.text.size, color: c.text.color, font: c.text.font, anim_in: c.text.animIn, anim_out: c.text.animOut, background_opacity: c.text.bgOpacity };
        if (c.solidColor) o.color = c.solidColor;
        return o;
      }),
    markers: p.markers.map((m) => ({ id: m.id, time: r3(m.t), name: m.name })),
    luts: p.luts.map((l) => ({ id: l.id, name: l.name })),
  };
}

/* ---------------- helpers ---------------- */
function clipOrThrow(p: Project, id: string): Clip {
  const c = getClip(p, id);
  if (!c) throw new Error(`No clip with id "${id}". Call get_project_state to see current clip ids.`);
  return c;
}
function idsOrThrow(ids: unknown): string[] {
  if (!Array.isArray(ids) || !ids.length) throw new Error('clip_ids must be a non-empty array');
  const p = project.get();
  ids.forEach((id) => clipOrThrow(p, String(id)));
  return ids.map(String);
}
const num = (v: unknown, name: string, opt = false): number | undefined => {
  if (v === undefined || v === null) {
    if (opt) return undefined;
    throw new Error(`${name} is required`);
  }
  const n = Number(v);
  if (!isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
};
const frame = (t: number) => Math.round(t * project.get().fps) / project.get().fps;

const EFFECT_TYPES = Object.keys(EFFECTS) as EffectType[];
const TRANSITIONS: TransitionType[] = ['fade', 'dissolve', 'wipeLeft', 'wipeRight', 'wipeUp', 'wipeDown', 'iris', 'clock', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'zoom', 'blur', 'spin'];
const TEXT_ANIMS = ['none', 'fade', 'slideUp', 'slideDown', 'slideLeft', 'pop', 'typewriter', 'blurIn'];
const EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'];
const PROP_KEYS = Object.keys(PROPS);
const validProp = (k: string) => PROP_KEYS.includes(k) || /^fx\.\w+\.\w+$/.test(k);

/* ---------------- tool definitions ---------------- */
const S = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });
const ids = { type: 'array', items: { type: 'string' }, description: 'Clip ids from get_project_state' };
const textStyleProps = {
  text: { type: 'string' }, font: { type: 'string', description: 'CSS font family, e.g. "Georgia, serif"' },
  size: { type: 'number', description: 'Font size in px at project resolution' }, weight: { type: 'number' }, italic: { type: 'boolean' },
  color: { type: 'string', description: '#rrggbb' }, align: { type: 'string', enum: ['left', 'center', 'right'] },
  stroke_color: { type: 'string' }, stroke_width: { type: 'number' }, shadow_color: { type: 'string' }, shadow_blur: { type: 'number' },
  background_color: { type: 'string' }, background_opacity: { type: 'number', description: '0..1; >0 draws a box behind the text' },
  letter_spacing: { type: 'number' }, anim_in: { type: 'string', enum: TEXT_ANIMS }, anim_out: { type: 'string', enum: TEXT_ANIMS },
  anim_duration: { type: 'number' },
};

export const TOOLS: Anthropic.Tool[] = [
  { name: 'get_project_state', description: 'Return the current project: settings, tracks, media library, all clips (ids, timing, properties, effects), markers, playhead and selection. Call this after edits that change clip ids (split, silence removal, scene detection) before referring to clips again.', input_schema: S({}) },
  { name: 'add_media_to_timeline', description: 'Place a media library item on the timeline. Videos with sound also get a linked audio clip. Returns the new clip ids.', input_schema: S({ media_id: { type: 'string' }, start: { type: 'number', description: 'Timeline seconds; defaults to the end of the timeline' }, track_id: { type: 'string' } }, ['media_id']) },
  { name: 'split_clips', description: 'Cut clips at a timeline time. With clip_ids, only those clips (and their linked audio/video) are split; without, every clip under that time is split. Returns ids of the new right-hand pieces.', input_schema: S({ time: { type: 'number' }, clip_ids: ids }, ['time']) },
  { name: 'delete_clips', description: 'Delete clips (linked partners too). ripple=true closes the gap by shifting later clips on the same tracks left.', input_schema: S({ clip_ids: ids, ripple: { type: 'boolean' } }, ['clip_ids']) },
  { name: 'delete_range', description: 'Remove a time range from the whole timeline (all unlocked tracks), e.g. "cut out 10s to 15s". ripple=true closes the gap.', input_schema: S({ start: { type: 'number' }, end: { type: 'number' }, ripple: { type: 'boolean' } }, ['start', 'end']) },
  { name: 'trim_clip', description: 'Change where a clip starts or ends on the timeline without moving its content (linked clips follow). Give new_start and/or new_end in timeline seconds.', input_schema: S({ clip_id: { type: 'string' }, new_start: { type: 'number' }, new_end: { type: 'number' } }, ['clip_id']) },
  { name: 'move_clip', description: 'Move a clip (and linked clips) to a new start time and optionally another track of the same kind. Overlapped clips on the destination are overwritten.', input_schema: S({ clip_id: { type: 'string' }, start: { type: 'number' }, track_id: { type: 'string' } }, ['clip_id', 'start']) },
  {
    name: 'set_properties',
    description: `Set static property values on clips (removes any animation of those properties). Keys: ${PROP_KEYS.join(', ')}; effect parameters as fx.<effect>.<param>. Units: x/y are px offsets from frame centre (+y is down); scale/opacity/saturation are multipliers (1 = 100%); rotation/hue in degrees; exposure in EV; volume linear (0 = mute, 1 = 100%, 2 = +6 dB); pan -1..1; fadeIn/fadeOut seconds; crop* fractions 0..1; color controls mostly -1..1; chromaOn 0/1.`,
    input_schema: S({ clip_ids: ids, values: { type: 'array', items: S({ key: { type: 'string' }, value: { type: 'number' } }, ['key', 'value']) } }, ['clip_ids', 'values']),
  },
  {
    name: 'animate_property',
    description: 'Replace a property\'s animation on a clip with keyframes at timeline times. Use for zooms, pans, fades, volume ducking, etc.',
    input_schema: S({ clip_id: { type: 'string' }, key: { type: 'string' }, keyframes: { type: 'array', items: S({ time: { type: 'number', description: 'Timeline seconds' }, value: { type: 'number' }, easing: { type: 'string', enum: EASINGS } }, ['time', 'value']) } }, ['clip_id', 'key', 'keyframes']),
  },
  { name: 'add_effect', description: `Add a visual effect to clips, optionally with parameter values. Effects and params: ${EFFECT_TYPES.map((t) => `${t}(${EFFECTS[t].params.map((p) => `${p.key} ${p.min}..${p.max}`).join(', ')})`).join('; ')}.`, input_schema: S({ clip_ids: ids, effect: { type: 'string', enum: EFFECT_TYPES }, params: { type: 'array', items: S({ key: { type: 'string' }, value: { type: 'number' } }, ['key', 'value']) } }, ['clip_ids', 'effect']) },
  { name: 'remove_effect', description: 'Remove an effect from clips.', input_schema: S({ clip_ids: ids, effect: { type: 'string', enum: EFFECT_TYPES } }, ['clip_ids', 'effect']) },
  { name: 'apply_look', description: `Apply a color-grade preset (resets other color corrections first): ${LOOKS.map((l) => l.name).join(', ')}.`, input_schema: S({ clip_ids: ids, look: { type: 'string', enum: LOOKS.map((l) => l.name) } }, ['clip_ids', 'look']) },
  { name: 'set_blend_mode', description: 'Set how a clip blends with the layers below.', input_schema: S({ clip_ids: ids, mode: { type: 'string', enum: ['normal', 'multiply', 'screen', 'overlay', 'softlight', 'add', 'darken', 'lighten', 'difference'] } }, ['clip_ids', 'mode']) },
  { name: 'set_transition', description: 'Set or clear the in and/or out transition of visual clips. An "in" transition on a clip that touches the previous clip on the same track cross-fades between them. type "none" removes it.', input_schema: S({ clip_ids: ids, position: { type: 'string', enum: ['in', 'out', 'both'] }, type: { type: 'string', enum: ['none', ...TRANSITIONS] }, duration: { type: 'number' } }, ['clip_ids', 'position', 'type']) },
  { name: 'add_text', description: 'Add a text/title clip on a free video track above existing video. Default style: white, bold, centred, fade in/out.', input_schema: S({ start: { type: 'number' }, duration: { type: 'number' }, x: { type: 'number' }, y: { type: 'number', description: 'px from centre, + is down; lower third ≈ 0.33*height' }, ...textStyleProps }, ['text']) },
  { name: 'update_text', description: 'Change the text or style of existing text clips.', input_schema: S({ clip_ids: ids, ...textStyleProps }, ['clip_ids']) },
  { name: 'add_generator', description: 'Add a solid color matte or an adjustment layer (its color/effects apply to everything below it).', input_schema: S({ kind: { type: 'string', enum: ['solid', 'adjustment'] }, start: { type: 'number' }, duration: { type: 'number' }, color: { type: 'string' } }, ['kind']) },
  { name: 'set_speed', description: 'Change playback speed (0.1–16; the clip length changes accordingly) and/or reverse. Applies to linked audio too.', input_schema: S({ clip_ids: ids, speed: { type: 'number' }, reverse: { type: 'boolean' } }, ['clip_ids']) },
  { name: 'set_chroma_key', description: 'Turn green/blue-screen keying on or off.', input_schema: S({ clip_ids: ids, enabled: { type: 'boolean' }, color: { type: 'string' }, similarity: { type: 'number' }, smoothness: { type: 'number' } }, ['clip_ids', 'enabled']) },
  { name: 'set_background_removal', description: 'AI person segmentation: remove the background behind people in video clips.', input_schema: S({ clip_ids: ids, enabled: { type: 'boolean' } }, ['clip_ids', 'enabled']) },
  { name: 'set_track', description: 'Change a track: mute, solo, lock, hide, volume, name.', input_schema: S({ track_id: { type: 'string' }, muted: { type: 'boolean' }, solo: { type: 'boolean' }, locked: { type: 'boolean' }, hidden: { type: 'boolean' }, volume: { type: 'number' }, name: { type: 'string' } }, ['track_id']) },
  { name: 'add_track', description: 'Add a video or audio track.', input_schema: S({ kind: { type: 'string', enum: ['video', 'audio'] } }, ['kind']) },
  { name: 'set_project', description: 'Change project settings: name, resolution (e.g. 1080x1920 for vertical), fps, background color, in/out export range (null clears).', input_schema: S({ name: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, fps: { type: 'number' }, background: { type: 'string' }, in_point: { type: ['number', 'null'] }, out_point: { type: ['number', 'null'] } }) },
  { name: 'add_marker', description: 'Add a timeline marker.', input_schema: S({ time: { type: 'number' }, name: { type: 'string' } }, ['time']) },
  { name: 'set_playhead', description: 'Move the playhead (and optionally select clips) so the user sees the result.', input_schema: S({ time: { type: 'number' }, select_clip_ids: ids }, ['time']) },
  { name: 'remove_silences', description: 'Detect pauses in a clip\'s audio and ripple-delete them (jump cuts). Clip ids change afterwards.', input_schema: S({ clip_id: { type: 'string' }, threshold_db: { type: 'number', description: 'default -40' }, min_silence: { type: 'number', description: 'seconds, default 0.6' }, padding: { type: 'number', description: 'seconds kept around speech, default 0.12' } }, ['clip_id']) },
  { name: 'detect_scenes', description: 'Find hard cuts in a video clip and split it at each scene change. Clip ids change afterwards.', input_schema: S({ clip_id: { type: 'string' }, sensitivity: { type: 'number', description: '0..1, default 0.5' } }, ['clip_id']) },
  { name: 'auto_captions', description: 'Transcribe speech in a clip with Whisper (runs locally, may take a while the first time) and add caption clips on a new track.', input_schema: S({ clip_id: { type: 'string' }, language: { type: 'string', description: 'e.g. english, spanish, hindi, or auto' }, translate_to_english: { type: 'boolean' }, words_per_caption: { type: 'number' }, model: { type: 'string', enum: ['tiny', 'base', 'small'] } }, ['clip_id']) },
  { name: 'normalize_loudness', description: 'Set clip volumes so their speech/music loudness matches a target (default -16 dB).', input_schema: S({ clip_ids: ids, target_db: { type: 'number' } }, ['clip_ids']) },
  { name: 'beat_markers', description: 'Detect beats in a music clip and add a marker on each.', input_schema: S({ clip_id: { type: 'string' }, sensitivity: { type: 'number' } }, ['clip_id']) },
  { name: 'export_video', description: 'Render and download the timeline. Only call when the user asks to export/render/download.', input_schema: S({ format: { type: 'string', enum: ['mp4', 'webm'] }, scale: { type: 'number', description: 'Resolution multiplier, 1 = project size' }, quality: { type: 'string', enum: ['low', 'medium', 'high', 'max'] }, use_in_out: { type: 'boolean' } }) },
];

/* ---------------- executors ---------------- */
type Input = Record<string, any>;
const textPatch = (i: Input): Partial<TextStyle> => {
  const map: Record<string, keyof TextStyle> = {
    text: 'text', font: 'font', size: 'size', weight: 'weight', italic: 'italic', color: 'color', align: 'align', stroke_color: 'strokeColor',
    stroke_width: 'strokeWidth', shadow_color: 'shadowColor', shadow_blur: 'shadowBlur', background_color: 'bgColor', background_opacity: 'bgOpacity',
    letter_spacing: 'letterSpacing', anim_in: 'animIn', anim_out: 'animOut', anim_duration: 'animDur',
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(i)) if (map[k] && v !== undefined && v !== null) out[map[k]] = v;
  if (typeof out.text === 'string') out.text = (out.text as string).replace(/\\n/g, '\n');
  return out as Partial<TextStyle>;
};

export async function runTool(name: string, i: Input): Promise<unknown> {
  const p = project.get();
  switch (name) {
    case 'get_project_state':
      return stateSummary();
    case 'add_media_to_timeline': {
      const m = getMedia(p, i.media_id);
      if (!m) throw new Error(`No media with id "${i.media_id}"`);
      let out: string[] = [];
      const start = frame(num(i.start, 'start', true) ?? projectDuration(p));
      project.apply((d) => (out = placeMedia(d, m, start, i.track_id)));
      ui.patch({ selection: out });
      return { clip_ids: out, start };
    }
    case 'split_clips': {
      const t = frame(num(i.time, 'time')!);
      let created: string[] = [];
      project.apply((d) => (created = splitAt(d, t, i.clip_ids ? idsOrThrow(i.clip_ids) : [])));
      if (!created.length) throw new Error(`No clip spans ${t}s${i.clip_ids ? ' among the given clips' : ''}`);
      return { new_clip_ids: created };
    }
    case 'delete_clips': {
      const list = idsOrThrow(i.clip_ids);
      project.apply((d) => deleteClips(d, list, !!i.ripple));
      ui.patch({ selection: [] });
      return { deleted: list.length };
    }
    case 'delete_range': {
      const a = frame(num(i.start, 'start')!), b = frame(num(i.end, 'end')!);
      if (b <= a) throw new Error('end must be after start');
      project.apply((d) => {
        splitAt(d, a, []);
        splitAt(d, b, []);
        const inside = d.clips.filter((c) => !getTrack(d, c.trackId)?.locked && c.start >= a - 1e-6 && clipEnd(c) <= b + 1e-6).map((c) => c.id);
        d.clips = d.clips.filter((c) => !inside.includes(c.id));
        if (i.ripple !== false) for (const c of d.clips) if (!getTrack(d, c.trackId)?.locked && c.start >= b - 1e-6) c.start -= b - a;
      });
      return { removed_seconds: r3(b - a) };
    }
    case 'trim_clip': {
      const c = clipOrThrow(p, i.clip_id);
      const ns = num(i.new_start, 'new_start', true), ne = num(i.new_end, 'new_end', true);
      project.apply((d) => {
        if (ns !== undefined) trimClip(d, c.id, 'start', frame(ns) - c.start);
        const cc = getClip(d, c.id)!;
        if (ne !== undefined) trimClip(d, c.id, 'end', frame(ne) - clipEnd(cc));
      });
      const after = getClip(project.get(), c.id)!;
      return { start: r3(after.start), end: r3(clipEnd(after)), note: 'Trims are limited by available source media and neighbouring clips.' };
    }
    case 'move_clip': {
      const c = clipOrThrow(p, i.clip_id);
      const start = frame(Math.max(0, num(i.start, 'start')!));
      let delta = 0;
      if (i.track_id) {
        const tr = getTrack(p, i.track_id);
        if (!tr) throw new Error('Unknown track_id');
        const cur = getTrack(p, c.trackId)!;
        if (tr.kind !== cur.kind) throw new Error(`Cannot move a ${cur.kind} clip to a ${tr.kind} track`);
        const same = displayTracks(p).filter((t) => t.kind === tr.kind);
        delta = same.indexOf(tr) - same.indexOf(cur);
      }
      project.apply((d) => moveClips(d, [c.id], start - c.start, delta));
      return { start };
    }
    case 'set_properties': {
      const list = idsOrThrow(i.clip_ids);
      const vals: { key: string; value: number }[] = i.values || [];
      for (const v of vals) if (!validProp(v.key)) throw new Error(`Unknown property "${v.key}"`);
      project.apply((d) => {
        for (const id of list) {
          const c = getClip(d, id)!;
          const targets = vals.some((v) => ['volume', 'pan', 'fadeIn', 'fadeOut'].includes(v.key)) && c.type === 'video' ? [c, ...linked(d, c).filter((l) => l.type === 'audio')] : [c];
          for (const t of targets)
            for (const v of vals) {
              if (t.type === 'audio' && !['volume', 'pan', 'fadeIn', 'fadeOut'].includes(v.key)) continue;
              if (t !== c && !['volume', 'pan', 'fadeIn', 'fadeOut'].includes(v.key)) continue;
              const def = propDef(v.key);
              delete t.kf[v.key];
              t.props[v.key] = Math.min(def.max, Math.max(def.min, Number(v.value)));
            }
        }
      });
      return { updated: list.length };
    }
    case 'animate_property': {
      const c = clipOrThrow(p, i.clip_id);
      const key = String(i.key);
      if (!validProp(key)) throw new Error(`Unknown property "${key}"`);
      const kfs = (i.keyframes || []) as { time: number; value: number; easing?: string }[];
      if (!kfs.length) throw new Error('keyframes must not be empty');
      const def = propDef(key);
      const target = ['volume', 'pan'].includes(key) && c.type === 'video' ? linked(p, c).find((l) => l.type === 'audio') ?? c : c;
      project.apply((d) => {
        const cc = getClip(d, target.id)!;
        cc.kf[key] = kfs
          .map((k) => ({ t: r3(Number(k.time) - cc.start), v: Math.min(def.max, Math.max(def.min, Number(k.value))), e: (EASINGS.includes(k.easing || '') ? k.easing : 'easeInOut') as Easing }))
          .sort((a, b) => a.t - b.t);
      });
      return { keyframes: kfs.length, clip_id: target.id };
    }
    case 'add_effect': {
      const list = idsOrThrow(i.clip_ids);
      const type = i.effect as EffectType;
      if (!EFFECTS[type]) throw new Error('Unknown effect');
      project.apply((d) => {
        for (const id of list) {
          const c = getClip(d, id)!;
          if (c.type === 'audio') continue;
          if (!c.effects.some((e) => e.type === type)) c.effects.push({ id: uid(), type, enabled: true });
          for (const prm of EFFECTS[type].params) {
            const given = (i.params || []).find((x: any) => x.key === prm.key);
            const k = fxKey(type, prm.key);
            if (given) { delete c.kf[k]; c.props[k] = Math.min(prm.max, Math.max(prm.min, Number(given.value))); }
            else if (c.props[k] === undefined) c.props[k] = prm.def;
          }
        }
      });
      return { effect: type, clips: list.length };
    }
    case 'remove_effect': {
      const list = idsOrThrow(i.clip_ids);
      project.apply((d) => list.forEach((id) => { const c = getClip(d, id)!; c.effects = c.effects.filter((e) => e.type !== i.effect); }));
      return { removed: i.effect };
    }
    case 'apply_look': {
      const list = idsOrThrow(i.clip_ids);
      const look = LOOKS.find((l) => l.name.toLowerCase() === String(i.look).toLowerCase());
      if (!look) throw new Error('Unknown look');
      project.apply((d) => list.forEach((id) => {
        const c = getClip(d, id)!;
        COLOR_KEYS.forEach((k) => { delete c.props[k]; delete c.kf[k]; });
        Object.assign(c.props, look.props);
      }));
      return { look: look.name };
    }
    case 'set_blend_mode': {
      const list = idsOrThrow(i.clip_ids);
      project.apply((d) => list.forEach((id) => (getClip(d, id)!.blend = i.mode)));
      return { mode: i.mode };
    }
    case 'set_transition': {
      const list = idsOrThrow(i.clip_ids);
      const dur = num(i.duration, 'duration', true) ?? 0.8;
      if (i.type !== 'none' && !TRANSITIONS.includes(i.type)) throw new Error('Unknown transition type');
      project.apply((d) => list.forEach((id) => {
        const c = getClip(d, id)!;
        if (c.type === 'audio') return;
        const t = i.type === 'none' ? undefined : { type: i.type as TransitionType, duration: Math.min(dur, c.duration / (i.position === 'both' ? 2 : 1)) };
        if (i.position !== 'out') t ? (c.transIn = t) : delete c.transIn;
        if (i.position !== 'in') t ? (c.transOut = { ...t }) : delete c.transOut;
      }));
      return { transition: i.type, position: i.position };
    }
    case 'add_text': {
      const start = frame(num(i.start, 'start', true) ?? time.get());
      const dur = num(i.duration, 'duration', true) ?? 4;
      let id = '';
      project.apply((d) => {
        const tr = findFreeTrack(d, 'video', start, start + dur, displayTracks(d).find((t) => t.kind === 'video' && !t.locked)?.id);
        const style = defaultTextStyle(textPatch(i));
        const c = makeClip({ trackId: tr.id, type: 'text', start, duration: dur, name: style.text.slice(0, 30), text: style, props: {} });
        if (i.x !== undefined) c.props.x = Number(i.x);
        if (i.y !== undefined) c.props.y = Number(i.y);
        d.clips.push(c);
        id = c.id;
      });
      ui.patch({ selection: [id] });
      return { clip_id: id };
    }
    case 'update_text': {
      const list = idsOrThrow(i.clip_ids);
      const patch = textPatch(i);
      project.apply((d) => list.forEach((id) => {
        const c = getClip(d, id)!;
        if (!c.text) return;
        Object.assign(c.text, patch);
        if (patch.text) c.name = patch.text.slice(0, 30);
      }));
      return { updated: list.length };
    }
    case 'add_generator': {
      const start = frame(num(i.start, 'start', true) ?? time.get());
      const dur = num(i.duration, 'duration', true) ?? 5;
      let id = '';
      project.apply((d) => {
        const tr = findFreeTrack(d, 'video', start, start + dur);
        const c = makeClip({ trackId: tr.id, type: i.kind, start, duration: dur, name: i.kind === 'solid' ? 'Color' : 'Adjustment Layer', solidColor: i.color || '#111827' });
        d.clips.push(c);
        id = c.id;
      });
      return { clip_id: id };
    }
    case 'set_speed': {
      const list = idsOrThrow(i.clip_ids);
      const sp = num(i.speed, 'speed', true);
      if (sp !== undefined && (sp < 0.1 || sp > 16)) throw new Error('speed must be between 0.1 and 16');
      project.apply((d) => {
        for (const id of list) {
          const c = getClip(d, id)!;
          if (sp !== undefined && (c.type === 'video' || c.type === 'audio')) setSpeed(d, id, sp);
          if (typeof i.reverse === 'boolean') [c, ...linked(d, c)].forEach((x) => (x.reverse = i.reverse));
        }
      });
      return { speed: sp, reverse: i.reverse };
    }
    case 'set_chroma_key': {
      const list = idsOrThrow(i.clip_ids);
      project.apply((d) => list.forEach((id) => {
        const c = getClip(d, id)!;
        c.props.chromaOn = i.enabled ? 1 : 0;
        if (i.color) c.chromaColor = i.color;
        if (i.similarity !== undefined) c.props.chromaSim = Number(i.similarity);
        if (i.smoothness !== undefined) c.props.chromaSmooth = Number(i.smoothness);
      }));
      return { enabled: i.enabled };
    }
    case 'set_background_removal': {
      const list = idsOrThrow(i.clip_ids);
      if (i.enabled) await loadSegmenter();
      project.apply((d) => list.forEach((id) => { const c = getClip(d, id)!; if (c.type === 'video') c.bgRemove = !!i.enabled; }));
      player.requestRender();
      return { enabled: i.enabled };
    }
    case 'set_track': {
      const tr = getTrack(p, i.track_id);
      if (!tr) throw new Error('Unknown track_id');
      project.apply((d) => {
        const t = getTrack(d, i.track_id)!;
        for (const k of ['muted', 'solo', 'locked', 'hidden'] as const) if (typeof i[k] === 'boolean') t[k] = i[k];
        if (i.volume !== undefined) t.volume = Math.max(0, Math.min(4, Number(i.volume)));
        if (i.name) t.name = i.name;
      });
      return { track: i.track_id };
    }
    case 'add_track': {
      let id = '';
      project.apply((d) => (id = addTrack(d, i.kind).id));
      return { track_id: id };
    }
    case 'set_project': {
      project.apply((d) => {
        if (i.name) d.name = i.name;
        if (i.width) d.width = Math.max(16, Math.round(i.width / 2) * 2);
        if (i.height) d.height = Math.max(16, Math.round(i.height / 2) * 2);
        if (i.fps) d.fps = Number(i.fps);
        if (i.background) d.bg = i.background;
        if ('in_point' in i) i.in_point === null ? delete d.inPoint : (d.inPoint = Number(i.in_point));
        if ('out_point' in i) i.out_point === null ? delete d.outPoint : (d.outPoint = Number(i.out_point));
      });
      const q = project.get();
      return { width: q.width, height: q.height, fps: q.fps };
    }
    case 'add_marker':
      project.apply((d) => d.markers.push({ id: uid(), t: frame(Number(i.time)), name: i.name || 'Marker', color: '#ffb020' }));
      return { ok: true };
    case 'set_playhead':
      player.pause();
      player.seek(Math.max(0, Number(i.time)));
      if (i.select_clip_ids) ui.patch({ selection: idsOrThrow(i.select_clip_ids) });
      return { playhead: Number(i.time) };
    case 'remove_silences': {
      const c = clipOrThrow(p, i.clip_id);
      const before = project.get().clips.length;
      removeSilences(c.id, num(i.threshold_db, 'threshold_db', true) ?? -40, num(i.min_silence, 'min_silence', true) ?? 0.6, num(i.padding, 'padding', true) ?? 0.12);
      return { clips_before: before, clips_after: project.get().clips.length, duration_now: r3(projectDuration(project.get())) };
    }
    case 'detect_scenes': {
      const c = clipOrThrow(p, i.clip_id);
      const n = await detectScenes(c.id, num(i.sensitivity, 'sensitivity', true) ?? 0.5);
      return { cuts_found: n };
    }
    case 'auto_captions': {
      const c = clipOrThrow(p, i.clip_id);
      const size = i.model || 'base';
      const lang = i.language || 'auto';
      const english = /^(en|english)$/i.test(lang) && !i.translate_to_english;
      await autoCaptions(c.id, {
        model: `onnx-community/whisper-${size}${english ? '.en' : ''}`,
        language: english ? 'english' : lang.toLowerCase(),
        task: i.translate_to_english ? 'translate' : 'transcribe',
        maxWords: num(i.words_per_caption, 'words_per_caption', true) ?? 6,
      });
      return { captions: project.get().clips.filter((x) => x.captionGroup).length };
    }
    case 'normalize_loudness':
      normalizeLoudness(idsOrThrow(i.clip_ids), num(i.target_db, 'target_db', true) ?? -16);
      return { ok: true };
    case 'beat_markers': {
      const before = p.markers.length;
      beatMarkers(clipOrThrow(p, i.clip_id).id, num(i.sensitivity, 'sensitivity', true) ?? 0.5);
      return { markers_added: project.get().markers.length - before };
    }
    case 'export_video': {
      const q = project.get();
      const dur = projectDuration(q);
      if (dur <= 0) throw new Error('The timeline is empty');
      const scale = num(i.scale, 'scale', true) ?? 1;
      const W = Math.round((q.width * scale) / 2) * 2, H = Math.round((q.height * scale) / 2) * 2;
      const bpp = { low: 0.05, medium: 0.1, high: 0.16, max: 0.3 }[(i.quality as 'low') || 'high'] ?? 0.16;
      const from = i.use_in_out ? q.inPoint ?? 0 : 0, to = i.use_in_out ? q.outPoint ?? dur : dur;
      const format = i.format === 'webm' ? 'webm' : 'mp4';
      ui.patch({ busy: { label: 'Exporting…', progress: 0 } });
      try {
        const blob = await exportVideo(q, {
          format, width: W, height: H, fps: q.fps, bitrate: Math.round(W * H * q.fps * bpp), audioBitrate: 192000, from, to, includeAudio: true,
          maskProvider: q.clips.some((c) => c.bgRemove) ? maskProvider : null,
          onProgress: (pp, info) => ui.patch({ busy: { label: `Exporting… ${info}`, progress: pp } }),
        });
        download(blob, `${q.name.replace(/[^\w\- ]+/g, '_') || 'export'}.${format}`);
        return { downloaded: true, bytes: blob.size, width: W, height: H };
      } finally {
        ui.patch({ busy: null });
      }
    }
  }
  throw new Error(`Unknown tool ${name}`);
}
