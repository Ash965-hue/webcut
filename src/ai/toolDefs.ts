/**
 * Editing tool definitions (JSON schemas). Shared by the in-app assistant and the Claude Desktop helper (mcp/),
 * so this module must stay free of browser APIs.
 */
import { EFFECTS, LOOKS, PROPS } from '../model/props';
import type { EffectType, TransitionType } from '../model/types';

export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
}

export const EFFECT_TYPES = Object.keys(EFFECTS) as EffectType[];
export const TRANSITIONS: TransitionType[] = ['fade', 'dissolve', 'wipeLeft', 'wipeRight', 'wipeUp', 'wipeDown', 'iris', 'clock', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'zoom', 'blur', 'spin'];
export const TEXT_ANIMS = ['none', 'fade', 'slideUp', 'slideDown', 'slideLeft', 'pop', 'typewriter', 'blurIn'];
export const EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'];
export const PROP_KEYS = Object.keys(PROPS);
export const validProp = (k: string) => PROP_KEYS.includes(k) || /^fx\.\w+\.\w+$/.test(k);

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

export const TOOLS: ToolDef[] = [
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
  { name: 'get_preview_image', description: 'Render the frame at a timeline time and return it as an image, to check how the edit looks (composition, text placement, colors).', input_schema: S({ time: { type: 'number', description: 'Timeline seconds; defaults to the playhead' } }) },
  { name: 'export_video', description: 'Render and download the timeline. Only call when the user asks to export/render/download.', input_schema: S({ format: { type: 'string', enum: ['mp4', 'webm'] }, scale: { type: 'number', description: 'Resolution multiplier, 1 = project size' }, quality: { type: 'string', enum: ['low', 'medium', 'high', 'max'] }, use_in_out: { type: 'boolean' } }) },
];

