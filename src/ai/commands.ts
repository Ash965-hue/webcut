/**
 * Natural-language command editing.
 * - With an Anthropic API key (stored only in this browser's localStorage, sent only to api.anthropic.com),
 *   commands go to Claude, which edits the project through the tools in ./tools.ts.
 * - Without a key (or with "Offline" chosen), a built-in pattern parser handles common commands.
 * Every command runs immediately and is squashed into a single undo step.
 */
import Anthropic from '@anthropic-ai/sdk';
import { project, time, ui, toast } from '../model/store';
import { player } from '../engine/player';
import { clipEnd, projectDuration, displayTracks } from '../model/ops';
import { LOOKS } from '../model/props';
import { TOOLS, runTool, stateSummary, isImage, IMAGE } from './tools';

export const MODEL = 'claude-opus-5-5';
const KEY = 'webcut.anthropicKey';
const MODE = 'webcut.aiMode';

export type Mode = 'claude' | 'desktop' | 'local' | 'offline';
export const getKey = () => localStorage.getItem(KEY) || '';
export const setKey = (k: string) => (k ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY));
export const getMode = (): Mode => (localStorage.getItem(MODE) as Mode) || (getKey() ? 'claude' : 'offline');
export const setMode = (m: Mode) => localStorage.setItem(MODE, m);

export type LogItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'step'; text: string; ok: boolean }
  | { kind: 'error'; text: string }
  | { kind: 'info'; text: string };

/* ---------------- log store ---------------- */
type L = () => void;
class ChatLog {
  items: LogItem[] = [];
  running = false;
  private ls = new Set<L>();
  subscribe = (l: L) => (this.ls.add(l), () => void this.ls.delete(l));
  push(i: LogItem) { this.items = [...this.items, i]; this.emit(); }
  setRunning(r: boolean) { this.running = r; this.emit(); }
  clear() { this.items = []; history = []; this.emit(); }
  emit() { this.ls.forEach((l) => l()); }
}
export const chat = new ChatLog();

/* ---------------- Claude ---------------- */
const SYSTEM = `You are the editing assistant built into WebCut, a browser-based professional video editor (multi-track timeline, keyframes, color grading, effects, text, audio mixing, AI tools).
The user types natural-language editing commands. Carry them out by calling the editing tools; every tool call changes the live project immediately, and the whole command is undone with one Ctrl+Z, so act rather than ask unless the request is truly ambiguous or destructive beyond what was asked.

How the timeline works:
- Times are in seconds on the timeline unless a tool says otherwise. "5s", "0:05" and "00:00:05:00" all mean 5 seconds.
- Video tracks stack: higher video tracks draw on top. Videos with sound have a linked audio clip on an audio track; split/move/trim/delete/speed changes carry linked clips along.
- Clip ids change after splits, silence removal and scene detection; call get_project_state again before referring to the new pieces.
- "the selected clip", "this clip" means the selection in <project_state>. "here"/"now" means the playhead. If nothing is selected and there is exactly one obvious target (e.g. a single video clip), use it.
- Pick sensible defaults for unstated values (e.g. a title for 4 seconds at the playhead, 0.8 s transitions, lower thirds at y ≈ height/3).

Each user message starts with a <project_state> JSON snapshot taken just before the command. After finishing, reply with one or two short sentences saying what you changed (no lists of ids). If something can't be done with the tools, say so briefly.`;

let history: Anthropic.Beta.BetaMessageParam[] = [];
let abort: AbortController | null = null;

export function stop() {
  abort?.abort();
  player.pause();
}

function describe(name: string, input: Record<string, any>) {
  const n = name.replace(/_/g, ' ');
  const bits: string[] = [];
  for (const k of ['time', 'start', 'effect', 'look', 'type', 'key', 'speed', 'text', 'kind', 'format']) if (input[k] !== undefined && typeof input[k] !== 'object') bits.push(String(input[k]).slice(0, 40));
  if (Array.isArray(input.clip_ids)) bits.push(`${input.clip_ids.length} clip${input.clip_ids.length > 1 ? 's' : ''}`);
  return bits.length ? `${n} · ${bits.join(' · ')}` : n;
}

async function runClaude(text: string) {
  const apiKey = getKey();
  if (!apiKey) throw new Error('Add your Anthropic API key in the command settings, or switch to Offline mode.');
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
  const userMsg: Anthropic.Beta.BetaMessageParam = {
    role: 'user',
    content: `<project_state>\n${JSON.stringify(stateSummary())}\n</project_state>\n\n${text}`,
  };
  const messages = [...history, userMsg];
  abort = new AbortController();

  for (let turn = 0; turn < 40; turn++) {
    const res = await client.beta.messages.create(
      {
        model: MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        cache_control: { type: 'ephemeral' },
        system: SYSTEM,
        tools: TOOLS as Anthropic.Beta.BetaTool[],
        messages,
      },
      { signal: abort.signal },
    );
    messages.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] });

    for (const b of res.content) if (b.type === 'text' && b.text.trim()) chat.push({ kind: 'assistant', text: b.text.trim() });

    if (res.stop_reason === 'refusal') {
      const cat = (res as any).stop_details?.category;
      chat.push({ kind: 'error', text: `Claude declined this request${cat ? ` (${cat})` : ''}.` });
      break;
    }
    if (res.stop_reason === 'max_tokens') {
      chat.push({ kind: 'error', text: 'The response was cut off (output limit reached).' });
      break;
    }
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (res.stop_reason !== 'tool_use' || !calls.length) break;

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      const input = (call.input ?? {}) as Record<string, any>;
      try {
        const out = await runTool(call.name, input);
        if (isImage(out))
          results.push({
            type: 'tool_result', tool_use_id: call.id,
            content: [
              { type: 'image', source: { type: 'base64', media_type: out.mediaType, data: out[IMAGE] } },
              { type: 'text', text: `Frame at ${out.time}s (${out.width}x${out.height})` },
            ],
          });
        else results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(out ?? { ok: true }) });
        if (call.name !== 'get_project_state') chat.push({ kind: 'step', text: describe(call.name, input), ok: true });
      } catch (e: any) {
        results.push({ type: 'tool_result', tool_use_id: call.id, content: String(e?.message || e), is_error: true });
        chat.push({ kind: 'step', text: `${describe(call.name, input)} — ${e?.message || e}`, ok: false });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  // keep the conversation for follow-ups ("make it bigger"), trimmed to the last ~20 turns
  history = messages;
  if (history.length > 40) {
    let i = history.length - 40;
    while (i < history.length && !(history[i].role === 'user' && typeof history[i].content === 'string')) i++;
    history = history.slice(i);
  }
}

function explainError(e: any): string {
  if (e?.name === 'AbortError' || e instanceof Anthropic.APIUserAbortError) return 'Stopped.';
  if (e instanceof Anthropic.AuthenticationError) return 'Your Anthropic API key was rejected. Check it in the command settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key does not have access to the model.';
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by the Anthropic API — wait a moment and try again.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach api.anthropic.com. Check your connection, or switch to Offline mode.';
  if (e instanceof Anthropic.APIError) return `Anthropic API error ${e.status ?? ''}: ${e.message}`;
  return String(e?.message || e);
}

/* ---------------- entry point ---------------- */
export async function runCommand(text: string, mode: Mode = getMode()) {
  text = text.trim();
  if (!text || chat.running) return;
  chat.push({ kind: 'user', text });
  chat.setRunning(true);
  const mark = project.mark();
  try {
    if (mode === 'claude') await runClaude(text);
    else if (mode === 'local') await (await import('./local')).runLocal(text);
    else if (mode === 'desktop') await runOffline(text, 'For anything else, type the command in Claude Desktop: it edits this project directly.');
    else await runOffline(text, 'Choose Claude Desktop or In-browser AI in ⚙ to use any command.');
  } catch (e: any) {
    chat.push({ kind: 'error', text: mode === 'claude' ? explainError(e) : String(e?.message || e) });
  } finally {
    project.squash(mark);
    abort = null;
    chat.setRunning(false);
  }
}

/* ---------------- offline parser ---------------- */
export function parseTime(s: string): number | null {
  s = s.trim().toLowerCase();
  let m;
  if ((m = s.match(/^(\d+):(\d{1,2}):(\d{1,2})[:;](\d{1,2})$/))) return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / project.get().fps;
  if ((m = s.match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/))) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  if ((m = s.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/))) return +m[1] * 60 + +m[2];
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(ms|milliseconds?)$/))) return +m[1] / 1000;
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?)$/))) return +m[1] * 60;
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?)?$/))) return +m[1];
  if ((m = s.match(/^(\d+)\s*m(?:in)?\s*(\d+(?:\.\d+)?)\s*s(?:ec)?$/))) return +m[1] * 60 + +m[2];
  if (s === 'start' || s === 'beginning') return 0;
  if (s === 'end') return projectDuration(project.get());
  if (s === 'here' || s === 'now' || s === 'playhead') return time.get();
  return null;
}
const T = String.raw`(\d+:\d+(?::\d+)?(?:[:;]\d+)?|\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds?|m|min|mins|minutes?)?|start|beginning|end|here|now|playhead)`;

function targets(text: string): string[] {
  const p = project.get();
  const selected = ui.get().selection.filter((id) => p.clips.some((c) => c.id === id));
  if (/\b(all|every|everything|whole)\b/.test(text)) return p.clips.filter((c) => c.type !== 'audio').map((c) => c.id);
  if (selected.length) return selected;
  const t = time.get();
  const vt = displayTracks(p).filter((tr) => tr.kind === 'video').map((tr) => tr.id);
  const rank = (c: { type: string }) => (c.type === 'video' || c.type === 'image' ? 0 : 1);
  const under = p.clips
    .filter((c) => c.type !== 'audio' && c.start <= t + 1e-6 && clipEnd(c) > t)
    .sort((a, b) => rank(a) - rank(b) || vt.indexOf(a.trackId) - vt.indexOf(b.trackId));
  if (under.length) return [under[0].id];
  const vis = p.clips.filter((c) => c.type === 'video' || c.type === 'image');
  if (vis.length === 1) return [vis[0].id];
  throw new Error('Select a clip first (or put the playhead over one).');
}
const audioTargets = (text: string) => {
  const p = project.get();
  if (/\b(all|every|everything|whole)\b/.test(text)) return p.clips.filter((c) => c.type === 'audio' || c.type === 'video').map((c) => c.id);
  const ids = ui.get().selection.filter((id) => p.clips.some((c) => c.id === id));
  if (ids.length) return ids;
  const a = p.clips.filter((c) => c.type === 'audio' || c.type === 'video');
  if (a.length === 1) return [a[0].id];
  return targets(text);
};
const firstAudio = () => {
  const p = project.get();
  const ids = ui.get().selection;
  const c = p.clips.find((c) => ids.includes(c.id) && (c.type === 'audio' || c.type === 'video')) ?? p.clips.find((c) => c.type === 'audio') ?? p.clips.find((c) => c.type === 'video');
  if (!c) throw new Error('There is no clip with audio on the timeline.');
  return c.id;
};
const firstVideo = () => {
  const p = project.get();
  const ids = ui.get().selection;
  const c = p.clips.find((c) => ids.includes(c.id) && c.type === 'video') ?? p.clips.find((c) => c.type === 'video');
  if (!c) throw new Error('There is no video clip on the timeline.');
  return c.id;
};

const EFFECT_WORDS: [RegExp, string][] = [
  [/black (and|&) white|b ?& ?w|grayscale|greyscale|monochrome/, 'grayscale'], [/sepia/, 'sepia'],
  [/\bblur\b/, 'blur'], [/sharpen/, 'sharpen'], [/vignette/, 'vignette'], [/(film )?grain|noise/, 'grain'], [/glitch|rgb split|chromatic/, 'rgbSplit'],
  [/pixel|mosaic|censor/, 'pixelate'], [/flip vertical|upside down/, 'flipV'], [/mirror|flip horizontal/, 'mirror'], [/glow|bloom/, 'glow'], [/posteri/, 'posterize'],
  [/invert|negative/, 'invert'],
];
const LOOK_WORDS: [RegExp, string][] = [
  [/teal (and|&) orange/, 'Teal & Orange'], [/cinematic|film look|movie look/, 'Cinematic'], [/vintage|retro|old film/, 'Vintage'],
  [/warm|sunset|golden/, 'Warm Sunset'], [/\bcool\b|\bcold\b|blue look/, 'Cool Blue'], [/moody|dark look/, 'Moody'], [/punchy|vivid|vibrant/, 'Vibrant'],
  [/bleach/, 'Bleach Bypass'], [/noir/, 'Noir'], [/faded|matte look/, 'Faded Film'], [/matrix/, 'Matrix'],
];

type Step = [string, Record<string, unknown>];

async function exec(steps: Step[]) {
  for (const [name, input] of steps) {
    try {
      await runTool(name, input);
      chat.push({ kind: 'step', text: describe(name, input as any), ok: true });
    } catch (e: any) {
      chat.push({ kind: 'step', text: `${describe(name, input as any)} — ${e.message}`, ok: false });
      throw new Error(e.message);
    }
  }
}

async function runOffline(raw: string, hint = '') {
  for (const part of splitParts(raw)) {
    try {
      await offlineOne(part);
    } catch (e) {
      if (e instanceof NotUnderstood && hint) throw new Error(e.message + ' ' + hint);
      throw e;
    }
  }
}

async function offlineOne(raw: string) {
  const s = raw.toLowerCase().trim().replace(/[.!]+$/, '');
  let m: RegExpMatchArray | null;
  const p = project.get();
  const t = (x: string) => {
    const v = parseTime(x);
    if (v === null) throw new Error(`I couldn't read the time "${x}".`);
    return v;
  };
  const done = (msg: string) => chat.push({ kind: 'assistant', text: msg });

  // history / transport
  if (/^(undo)( that| last)?$/.test(s)) { project.undo(); return done('Undone.'); }
  if (/^(redo)$/.test(s)) { project.redo(); return done('Redone.'); }
  if (/^(play|resume)$/.test(s)) { player.play(); return; }
  if (/^(pause|stop)$/.test(s)) { player.pause(); return; }
  if ((m = s.match(new RegExp(`^(?:go to|goto|jump to|seek to|move (?:the )?playhead to)\\s+${T}$`)))) {
    await exec([['set_playhead', { time: t(m[1]) }]]);
    return;
  }

  // splitting / deleting
  if ((m = s.match(new RegExp(`^(?:split|cut|razor)(?: (?:the )?(?:clip|video|timeline))?(?: at ${T})?$`)))) {
    await exec([['split_clips', { time: m[1] ? t(m[1]) : time.get() }]]);
    return done('Split.');
  }
  if ((m = s.match(new RegExp(`^(?:split|cut)(?: (?:the )?(?:clip|video))? (?:every|each) ${T}$`)))) {
    const step = t(m[1]);
    if (step < 0.2) throw new Error('Interval too short.');
    const end = projectDuration(p);
    const steps: Step[] = [];
    for (let x = step; x < end - 0.05; x += step) steps.push(['split_clips', { time: x }]);
    await exec(steps);
    return done(`Split every ${step}s (${steps.length} cuts).`);
  }
  if ((m = s.match(new RegExp(`^(?:delete|remove|cut out|trim out)\\s+(?:from\\s+)?${T}\\s*(?:to|-|until|through)\\s*${T}$`)))) {
    await exec([['delete_range', { start: t(m[1]), end: t(m[2]), ripple: true }]]);
    return done(`Removed ${m[1]} – ${m[2]} and closed the gap.`);
  }
  if ((m = s.match(new RegExp(`^(?:trim|cut|keep)(?: (?:the )?(?:video|timeline|project))? (?:to|first) ${T}$`)))) {
    const end = projectDuration(p);
    const at = t(m[1]);
    if (at < end) await exec([['delete_range', { start: at, end, ripple: true }]]);
    return done(`Trimmed the timeline to ${at}s.`);
  }
  if ((m = s.match(/^(ripple )?(?:delete|remove)(?: the)?(?: selected| this)? clips?( and close (?:the )?gap)?$/))) {
    await exec([['delete_clips', { clip_ids: targets(s), ripple: !!(m[1] || m[2]) }]]);
    return;
  }

  // silences, scenes, captions, beats, loudness
  if (/(remove|cut|delete|trim)( the)? (silence|silences|pauses|dead air|gaps in speech)/.test(s)) {
    await exec([['remove_silences', { clip_id: firstAudio() }]]);
    return done('Removed silent parts.');
  }
  if (/(detect|find|split( at| by)?) ?(the )?(scenes?|cuts|shots?)/.test(s) || /scene detection/.test(s)) {
    await exec([['detect_scenes', { clip_id: firstVideo() }]]);
    return done('Split at scene changes.');
  }
  if (/(caption|subtitle|transcri)/.test(s)) {
    const lang = s.match(/\bin (english|spanish|french|german|hindi|italian|portuguese|japanese|chinese|korean|russian|arabic)\b/)?.[1];
    await exec([['auto_captions', { clip_id: firstAudio(), language: lang || 'auto', translate_to_english: /translat/.test(s) }]]);
    return done('Captions added.');
  }
  if (/beat/.test(s) && /(marker|detect|find|mark)/.test(s)) {
    await exec([['beat_markers', { clip_id: firstAudio() }]]);
    return done('Beat markers added.');
  }
  if (/normali[sz]e|even out (the )?(volume|audio)|loudness/.test(s)) {
    await exec([['normalize_loudness', { clip_ids: audioTargets(s) }]]);
    return done('Loudness normalized.');
  }
  if (/(remove|delete|erase) (the )?background|green ?screen off|cut ?out (the )?person/.test(s)) {
    await exec([['set_background_removal', { clip_ids: targets(s), enabled: true }]]);
    return done('Background removed.');
  }
  if (/(key out|chroma ?key|remove) (the )?green( screen)?/.test(s) || /^green ?screen$/.test(s)) {
    await exec([['set_chroma_key', { clip_ids: targets(s), enabled: true, color: '#00ff00' }]]);
    return done('Green screen keyed.');
  }

  // text
  if ((m = raw.match(/^(?:(?:add|insert|put|create|make)\s+)?(?:a\s+)?(title|text|caption|heading|lower third|subtitle)?\s*(?:that says|saying|with|:)?\s*["“'](.+?)["”'](.*)$/i))) {
    const rest = m[3].toLowerCase();
    const at = rest.match(new RegExp(`at ${T}`));
    const dur = rest.match(new RegExp(`for ${T}`));
    const lower = /lower third/i.test(m[1] || '') || /bottom|lower/.test(rest);
    const top = /\btop\b/.test(rest);
    const color = rest.match(/\b(red|yellow|blue|green|white|black|orange|pink|purple)\b/)?.[1];
    const colors: Record<string, string> = { red: '#ff3b3b', yellow: '#ffd400', blue: '#3b82f6', green: '#22c55e', white: '#ffffff', black: '#000000', orange: '#ff8a00', pink: '#ff4fa3', purple: '#8b5cf6' };
    await exec([['add_text', {
      text: m[2], start: at ? t(at[1]) : time.get(), duration: dur ? t(dur[1]) : 4,
      ...(lower ? { y: Math.round(p.height * 0.33), size: Math.round(p.height * 0.05), background_opacity: 0.55, background_color: '#000000' } : top ? { y: -Math.round(p.height * 0.33) } : {}),
      ...(color ? { color: colors[color] } : {}),
      ...(/big|large|huge/.test(rest) ? { size: Math.round(p.height * 0.14) } : /small/.test(rest) ? { size: Math.round(p.height * 0.045) } : {}),
      ...(/typewriter|typing/.test(rest) ? { anim_in: 'typewriter' } : /pop/.test(rest) ? { anim_in: 'pop' } : {}),
    }]]);
    return done(`Added text "${m[2]}".`);
  }
  if ((m = raw.match(/^(?:change|set|edit)\s+(?:the\s+)?(?:title|text)\s+to\s+["“'](.+?)["”']$/i))) {
    await exec([['update_text', { clip_ids: targets(s), text: m[1] }]]);
    return;
  }

  // speed
  if ((m = s.match(/(?:speed(?: it)?(?: up)?|make it|play(?: it)? at|set speed to)\s*(?:to\s*)?(\d+(?:\.\d+)?)\s*(x|%)/))) {
    const v = m[2] === '%' ? +m[1] / 100 : +m[1];
    await exec([['set_speed', { clip_ids: targets(s), speed: v }]]);
    return done(`Speed set to ${v}×.`);
  }
  if (/slow ?(mo|motion)|slow (it )?down/.test(s)) {
    await exec([['set_speed', { clip_ids: targets(s), speed: /super|very|extreme/.test(s) ? 0.25 : 0.5 }]]);
    return done('Slow motion applied.');
  }
  if (/speed (it )?up|fast ?forward|timelapse|time-lapse/.test(s)) {
    await exec([['set_speed', { clip_ids: targets(s), speed: /timelapse|time-lapse/.test(s) ? 8 : 2 }]]);
    return done('Sped up.');
  }
  if (/^(reverse|play (it )?backwards?|rewind effect)/.test(s)) {
    await exec([['set_speed', { clip_ids: targets(s), reverse: true }]]);
    return done('Reversed.');
  }
  if (/(normal|regular|reset) speed/.test(s)) {
    await exec([['set_speed', { clip_ids: targets(s), speed: 1, reverse: false }]]);
    return;
  }

  // fades & transitions
  if ((m = s.match(/fade (in and out|in\/out|in|out)(?: (?:over|for) (\d+(?:\.\d+)?)\s*s?)?/))) {
    const d = m[2] ? +m[2] : 1;
    const ids = targets(s);
    const pos = m[1] === 'in' ? 'in' : m[1] === 'out' ? 'out' : 'both';
    await exec([
      ['set_transition', { clip_ids: ids, position: pos, type: 'fade', duration: d }],
      ['set_properties', { clip_ids: audioTargets(s).filter((id) => ids.includes(id) || !ids.length), values: [...(pos !== 'out' ? [{ key: 'fadeIn', value: d }] : []), ...(pos !== 'in' ? [{ key: 'fadeOut', value: d }] : [])] }],
    ]);
    return done(`Fade ${m[1]} added.`);
  }
  if ((m = s.match(/(cross ?fade|crossfade|dissolve|wipe(?: left| right| up| down)?|iris|clock|slide(?: left| right| up| down)?|zoom|spin|blur) transition/)) || (m = s.match(/transition(?:s)? (?:to |with |using )?(cross ?fade|dissolve|wipe|iris|clock|slide|zoom|spin|blur)/))) {
    const map: Record<string, string> = { crossfade: 'dissolve', 'cross fade': 'dissolve', dissolve: 'dissolve', wipe: 'wipeLeft', 'wipe left': 'wipeLeft', 'wipe right': 'wipeRight', 'wipe up': 'wipeUp', 'wipe down': 'wipeDown', iris: 'iris', clock: 'clock', slide: 'slideLeft', 'slide left': 'slideLeft', 'slide right': 'slideRight', 'slide up': 'slideUp', 'slide down': 'slideDown', zoom: 'zoom', spin: 'spin', blur: 'blur' };
    const type = map[m[1]] || 'dissolve';
    const all = /\b(all|every|between)\b/.test(s);
    const ids = all ? p.clips.filter((c) => c.type === 'video' || c.type === 'image').filter((c) => p.clips.some((o) => o !== c && o.trackId === c.trackId && Math.abs(clipEnd(o) - c.start) < 0.03)).map((c) => c.id) : targets(s);
    if (!ids.length) throw new Error('No adjacent clips to transition between — split the clip first.');
    await exec([['set_transition', { clip_ids: ids, position: 'in', type, duration: 0.8 }]]);
    return done(`${type} transition added.`);
  }
  if (/remove (the )?transitions?/.test(s)) {
    await exec([['set_transition', { clip_ids: targets(s), position: 'both', type: 'none' }]]);
    return;
  }

  // looks & effects
  for (const [re, fx] of EFFECT_WORDS)
    if (re.test(s)) {
      if (/remove|turn off|disable|no /.test(s)) await exec([['remove_effect', { clip_ids: targets(s), effect: fx }]]);
      else await exec([['add_effect', { clip_ids: targets(s), effect: fx }]]);
      return;
    }
  for (const [re, look] of LOOK_WORDS)
    if (re.test(s) && !/remove|turn off|disable/.test(s) && LOOKS.some((l) => l.name === look)) {
      await exec([['apply_look', { clip_ids: targets(s), look }]]);
      return done(`${look} look applied.`);
    }
  if ((m = s.match(/(?:apply|use|add) (?:the )?(.+?) look/))) {
    const look = LOOKS.find((l) => l.name.toLowerCase() === m![1]);
    if (look) { await exec([['apply_look', { clip_ids: targets(s), look: look.name }]]); return; }
  }
  if ((m = s.match(/(brighter|darker|brighten|darken|more contrast|less contrast|more saturat\w*|less saturat\w*|desaturate)/))) {
    const vals: Record<string, [string, number]> = { brighter: ['exposure', 0.5], brighten: ['exposure', 0.5], darker: ['exposure', -0.5], darken: ['exposure', -0.5], 'more contrast': ['contrast', 0.3], 'less contrast': ['contrast', -0.3], desaturate: ['saturation', 0.5] };
    const [key, value] = vals[m[1]] ?? (m[1].startsWith('more') ? ['saturation', 1.4] : ['saturation', 0.6]);
    await exec([['set_properties', { clip_ids: targets(s), values: [{ key, value }] }]]);
    return;
  }

  // transform
  if (/ken ?burns|slow zoom|zoom in slowly|push in/.test(s) || /^zoom (in|out)$/.test(s)) {
    const id = targets(s)[0];
    const c = p.clips.find((x) => x.id === id)!;
    const out = /zoom out/.test(s);
    await exec([['animate_property', { clip_id: id, key: 'scale', keyframes: [{ time: c.start, value: out ? 1.2 : 1, easing: 'easeInOut' }, { time: clipEnd(c), value: out ? 1 : 1.2 }] }]]);
    return done('Slow zoom added.');
  }
  if ((m = s.match(/(?:scale|zoom|resize)(?: it)?(?: to)? (\d+(?:\.\d+)?)\s*%/))) {
    await exec([['set_properties', { clip_ids: targets(s), values: [{ key: 'scale', value: +m[1] / 100 }] }]]);
    return;
  }
  if ((m = s.match(/rotate(?: it)?(?: by)? (-?\d+(?:\.\d+)?)/))) {
    await exec([['set_properties', { clip_ids: targets(s), values: [{ key: 'rotation', value: +m[1] }] }]]);
    return;
  }
  if ((m = s.match(/(?:opacity|transparency)(?: to)? (\d+(?:\.\d+)?)\s*%/))) {
    await exec([['set_properties', { clip_ids: targets(s), values: [{ key: 'opacity', value: +m[1] / 100 }] }]]);
    return;
  }

  // audio
  if (/^(mute|silence)( the)?( audio| clip| it| all)?$/.test(s)) {
    await exec([['set_properties', { clip_ids: audioTargets(s), values: [{ key: 'volume', value: 0 }] }]]);
    return done('Muted.');
  }
  if ((m = s.match(/(?:volume|audio|sound)(?: to)? (\d+(?:\.\d+)?)\s*%/)) || (m = s.match(/(?:set|turn) (?:the )?volume (?:to )?(\d+(?:\.\d+)?)\s*%/))) {
    await exec([['set_properties', { clip_ids: audioTargets(s), values: [{ key: 'volume', value: +m[1] / 100 }] }]]);
    return done(`Volume ${m[1]}%.`);
  }
  if (/(louder|turn (it )?up|increase (the )?volume)/.test(s)) {
    await exec([['set_properties', { clip_ids: audioTargets(s), values: [{ key: 'volume', value: 1.5 }] }]]);
    return;
  }
  if (/(quieter|softer|turn (it )?down|lower (the )?volume|decrease (the )?volume)/.test(s)) {
    await exec([['set_properties', { clip_ids: audioTargets(s), values: [{ key: 'volume', value: 0.5 }] }]]);
    return;
  }

  // project
  if (/vertical|9:16|portrait|tiktok|reels|shorts/.test(s) && /(make|convert|change|set|format)/.test(s)) {
    await exec([['set_project', { width: 1080, height: 1920 }]]);
    return done('Project is now 1080×1920 (vertical).');
  }
  if (/square|1:1|instagram post/.test(s) && /(make|convert|change|set|format)/.test(s)) {
    await exec([['set_project', { width: 1080, height: 1080 }]]);
    return;
  }
  if (/(widescreen|16:9|landscape|youtube)/.test(s) && /(make|convert|change|set|format)/.test(s)) {
    await exec([['set_project', { width: 1920, height: 1080 }]]);
    return;
  }
  if ((m = s.match(/(?:add )?(?:a )?marker(?: at ${T})?(?: (?:called|named) (.+))?$/.source.replace('${T}', T)))) {
    await exec([['add_marker', { time: m[1] ? t(m[1]) : time.get(), name: m[2] || 'Marker' }]]);
    return;
  }
  if ((m = s.match(/^(?:export|render|download)(?: (?:as|to|in))?(?: (mp4|webm))?(?: (?:at|in) (720p|1080p|4k|2160p))?/))) {
    const res = m[2];
    const scale = res ? { '720p': 720, '1080p': 1080, '4k': 2160, '2160p': 2160 }[res]! / Math.min(p.width, p.height) : 1;
    await exec([['export_video', { format: m[1] || 'mp4', scale }]]);
    return done('Exported.');
  }

  throw new NotUnderstood(raw);
}

export class NotUnderstood extends Error {
  constructor(public command: string) {
    super(`The built-in parser didn't understand "${command}". Try e.g. "split at 5s", "delete 0:10 to 0:15", "add title \"Hello\"", "black and white", "slow motion", "fade in and out", "remove silences", "add captions", "export mp4".`);
  }
}
export const splitParts = (raw: string) => raw.split(/\s*(?:;|\bthen\b|,?\s+and then\s+|\.\s+)\s*/i).filter(Boolean);
export { offlineOne };

export const OFFLINE_EXAMPLES = [
  'split at 5s', 'delete 0:10 to 0:15', 'add title "My Trip" at 0s for 3s', 'black and white', 'slow motion', 'speed up 2x', 'fade in and out',
  'crossfade transition between all clips', 'remove silences', 'add captions', 'detect scenes', 'ken burns', 'volume 50%', 'make it vertical', 'export mp4',
];
export const CLAUDE_EXAMPLES = [
  'Cut out every pause longer than half a second and add a fade at the start',
  'Add a lower third "Jane Doe — Product Designer" for 4 seconds after the intro',
  'Make the whole video look cinematic and add a subtle vignette',
  'Turn this into a 15-second vertical teaser with a title at the start',
  'Duck the music under the voiceover by 60%',
];

void toast;
