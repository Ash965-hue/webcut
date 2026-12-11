/**
 * In-browser AI: a small open model (WebLLM, WebGPU) turns commands into editing-tool calls.
 * Free, private and offline after the one-time model download. Simple commands go to the
 * built-in parser first (instant); everything else goes to the model.
 */
import type { MLCEngineInterface, InitProgressReport } from '@mlc-ai/web-llm';
import { project, time, ui } from '../model/store';
import { clipEnd, displayTracks, getTrack, projectDuration } from '../model/ops';
import { LOOKS, EFFECTS } from '../model/props';
import { chat, offlineOne, NotUnderstood, splitParts } from './commands';
import { runTool, isImage } from './tools';
import { TOOLS, TRANSITIONS, TEXT_ANIMS } from './toolDefs';

export const LOCAL_MODELS = [
  { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', label: 'Fast — 1 GB download (most laptops)', mb: 1630 },
  { id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC', label: 'Smarter — 2 GB download (recommended)', mb: 2500 },
  { id: 'Qwen2.5-7B-Instruct-q4f16_1-MLC', label: 'Best — 4.5 GB download (needs a strong graphics card)', mb: 5100 },
];
const MODEL_KEY = 'webcut.localModel';
export const getLocalModel = () => localStorage.getItem(MODEL_KEY) || LOCAL_MODELS[1].id;
export const setLocalModel = (id: string) => localStorage.setItem(MODEL_KEY, id);

/* ---------------- engine lifecycle ---------------- */
type L = () => void;
class LocalState {
  status: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  progress = 0;
  text = '';
  model = '';
  private ls = new Set<L>();
  subscribe = (l: L) => (this.ls.add(l), () => void this.ls.delete(l));
  set(p: Partial<LocalState>) { Object.assign(this, p); this.ls.forEach((l) => l()); }
}
export const local = new LocalState();

let engine: MLCEngineInterface | null = null;
let loading: Promise<MLCEngineInterface> | null = null;

let gpuInfo: Promise<{ ok: boolean; f16: boolean }> | null = null;
function probeGpu() {
  return (gpuInfo ??= (async () => {
    try {
      const a = await (navigator as any).gpu?.requestAdapter();
      return { ok: !!a, f16: !!a?.features?.has('shader-f16') };
    } catch {
      return { ok: false, f16: false };
    }
  })());
}
export const webgpuAvailable = async () => (await probeGpu()).ok;
/** Graphics chips without 16-bit shader support get the 32-bit build of the same model. */
async function resolveId(id: string) {
  return (await probeGpu()).f16 ? id : id.replace('q4f16_1', 'q4f32_1');
}

export async function isDownloaded(id = getLocalModel()) {
  const { hasModelInCache } = await import('@mlc-ai/web-llm');
  return hasModelInCache(await resolveId(id)).catch(() => false);
}

export function loadModel(choice = getLocalModel()): Promise<MLCEngineInterface> {
  const id = choice;
  if (engine && local.model === id) return Promise.resolve(engine);
  if (loading && local.model === id) return loading;
  loading = (async () => {
    if (!(await webgpuAvailable()))
      throw new Error('In-browser AI needs WebGPU. Use the latest Chrome or Edge on a computer with a graphics chip (most Windows laptops have one), and make sure hardware acceleration is on.');
    const web = await import('@mlc-ai/web-llm');
    const real = await resolveId(id);
    if (engine) { await engine.unload().catch(() => {}); engine = null; }
    local.set({ status: 'loading', progress: 0, text: 'Starting…', model: id });
    const worker = new Worker(new URL('./llm.worker.ts', import.meta.url), { type: 'module' });
    const e = await web.CreateWebWorkerMLCEngine(worker, real, {
      initProgressCallback: (r: InitProgressReport) => local.set({ progress: r.progress, text: r.text }),
    });
    engine = e;
    local.set({ status: 'ready', progress: 1, text: 'Ready' });
    return e;
  })();
  loading.catch((err) => { loading = null; local.set({ status: 'error', text: String(err?.message || err) }); });
  return loading;
}

/* ---------------- prompt ---------------- */
// A compact cheat-sheet of the editing tools: the models have a 4k-token context.
const SHEET = `split_clips{time,clip_ids?} cut at a time (all clips there if no ids)
delete_clips{clip_ids,ripple?} | delete_range{start,end,ripple?} remove a time span from the timeline
trim_clip{clip_id,new_start?,new_end?} | move_clip{clip_id,start,track_id?}
set_properties{clip_ids,values:[{key,value}]} keys: x,y (px from centre, +y down), scale (1=100%), rotation (deg), opacity (0-1), exposure (-3..3), contrast, saturation (1=normal), temperature, tint, volume (1=100%, 0=mute), pan, fadeIn, fadeOut (seconds)
animate_property{clip_id,key,keyframes:[{time,value,easing?}]} keyframe animation at timeline times
add_effect{clip_ids,effect,params?:[{key,value}]} effects: ${Object.keys(EFFECTS).join(',')} | remove_effect{clip_ids,effect}
apply_look{clip_ids,look} looks: ${LOOKS.filter((l) => l.name !== 'None').map((l) => l.name).join(',')}
set_transition{clip_ids,position:in|out|both,type,duration?} types: none,${TRANSITIONS.join(',')}
add_text{text,start?,duration?,x?,y?,size?,color?,background_opacity?,anim_in?,anim_out?} anims: ${TEXT_ANIMS.join(',')}
update_text{clip_ids,text?,size?,color?,...}
add_generator{kind:solid|adjustment,start?,duration?,color?}
add_media_to_timeline{media_id,start?,track_id?} put an imported file on the timeline
set_speed{clip_ids,speed?,reverse?} | set_chroma_key{clip_ids,enabled,color?} | set_background_removal{clip_ids,enabled}
set_track{track_id,muted?,hidden?,locked?,volume?} | add_track{kind:video|audio}
set_project{width?,height?,fps?,background?} | add_marker{time,name?} | set_playhead{time}
remove_silences{clip_id} | detect_scenes{clip_id} | auto_captions{clip_id,language?} | normalize_loudness{clip_ids} | beat_markers{clip_id}
export_video{format?:mp4|webm,scale?} only when asked to export`;

const SYSTEM = `You control WebCut, a video editor. Turn the user's command into a JSON plan of tool calls.
Tools (name{arguments}):
${SHEET}
Rules: times are seconds; use clip ids, media ids and track ids exactly as given in STATE; "selected"/"this" = selection, "here"/"now" = playhead; if no clip is named use the selected clips, else the video clip under the playhead; pick sensible defaults. Reply only with JSON: {"steps":[{"tool":"name","args":{...}}],"reply":"short summary"}. If the command is impossible, return no steps and explain in reply.
Example: "make the second clip black and white and add a title Hello at 2s" -> {"steps":[{"tool":"add_effect","args":{"clip_ids":["c2"],"effect":"grayscale"}},{"tool":"add_text","args":{"text":"Hello","start":2}}],"reply":"Made clip 2 black and white and added a title."}`;

const r2 = (n: number) => Math.round(n * 100) / 100;
function compactState() {
  const p = project.get();
  const tracks = displayTracks(p);
  const clips = [...p.clips].sort((a, b) => a.start - b.start).slice(0, 40).map((c) => {
    let s = `${c.id} ${c.type} "${(c.text?.text ?? c.name).slice(0, 24)}" track=${c.trackId}(${getTrack(p, c.trackId)?.name}) ${r2(c.start)}-${r2(clipEnd(c))}s`;
    if (c.speed !== 1) s += ` speed=${c.speed}`;
    if (c.effects.length) s += ` fx=${c.effects.map((e) => e.type).join('+')}`;
    return s;
  });
  return [
    `project ${p.width}x${p.height} ${p.fps}fps duration=${r2(projectDuration(p))}s playhead=${r2(time.get())}s selected=[${ui.get().selection.join(',')}]`,
    `tracks: ${tracks.map((t) => `${t.id}(${t.name},${t.kind})`).join(' ')}`,
    `media: ${p.media.map((m) => `${m.id} ${m.kind} "${m.name}" ${r2(m.duration)}s`).join('; ') || 'none'}`,
    `clips:\n${clips.join('\n') || 'none'}`,
  ].join('\n');
}

const PLAN_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: { tool: { type: 'string', enum: TOOLS.filter((t) => t.name !== 'get_preview_image' && t.name !== 'get_project_state').map((t) => t.name) }, args: { type: 'object' } },
        required: ['tool', 'args'],
      },
    },
    reply: { type: 'string' },
  },
  required: ['steps', 'reply'],
});

async function plan(e: MLCEngineInterface, messages: { role: 'system' | 'user' | 'assistant'; content: string }[]) {
  const res = await e.chat.completions.create({
    messages,
    temperature: 0,
    max_tokens: 700,
    response_format: { type: 'json_object', schema: PLAN_SCHEMA },
  });
  const raw = res.choices[0]?.message?.content ?? '';
  try {
    return { raw, plan: JSON.parse(raw) as { steps: { tool: string; args: Record<string, unknown> }[]; reply: string } };
  } catch {
    throw new Error('The in-browser AI returned an unreadable answer. Try rephrasing, or pick a larger model in ⚙.');
  }
}

async function askModel(command: string) {
  const id = getLocalModel();
  if (local.status !== 'ready' || local.model !== id) {
    const cached = await isDownloaded(id);
    chat.push({ kind: 'info', text: cached ? 'Loading the in-browser AI…' : 'Downloading the in-browser AI model (one time only, it is saved in this browser)…' });
  }
  const e = await loadModel(id);
  const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `STATE:\n${compactState()}\n\nCOMMAND: ${command}` },
  ];
  // one repair round: if a step fails, show the model the error and let it fix the remaining plan
  for (let round = 0; round < 2; round++) {
    const { raw, plan: pl } = await plan(e, messages);
    const steps = Array.isArray(pl.steps) ? pl.steps.slice(0, 20) : [];
    let failed = '';
    for (const st of steps) {
      try {
        const out = await runTool(st.tool, st.args ?? {});
        if (!isImage(out)) chat.push({ kind: 'step', text: `${st.tool.replace(/_/g, ' ')}`, ok: true });
      } catch (err: any) {
        failed = `${st.tool} failed: ${err?.message || err}`;
        chat.push({ kind: 'step', text: `${st.tool.replace(/_/g, ' ')} — ${err?.message || err}`, ok: false });
        break;
      }
    }
    if (!failed) {
      chat.push({ kind: 'assistant', text: pl.reply?.trim() || (steps.length ? 'Done.' : "I couldn't work out how to do that.") });
      return;
    }
    messages.push({ role: 'assistant', content: raw }, { role: 'user', content: `${failed}\nSTATE now:\n${compactState()}\nReturn a corrected plan for what is still left to do.` });
  }
  throw new Error("The in-browser AI couldn't complete this command. Try simpler steps, or choose a larger model in ⚙.");
}

const GPU_LOST = /device was lost|disposed|instance dropped|external instance|mapasync|out of memory|gpudevice/i;

/** Forget a crashed engine so the next command reloads it, and explain the crash in plain words. */
async function recover(err: any): Promise<never> {
  const msg = String(err?.message || err);
  if (GPU_LOST.test(msg)) {
    const e = engine;
    engine = null;
    loading = null;
    local.set({ status: 'idle', progress: 0, text: '' });
    e?.unload().catch(() => {});
    throw new Error('The graphics chip ran out of memory or was reset, so the in-browser AI stopped. Close other heavy tabs and try again, or choose the "Fast" model in ⚙.');
  }
  throw err;
}

export async function runLocal(text: string) {
  const parts = splitParts(text);
  for (let i = 0; i < parts.length; i++) {
    try {
      if (parts[i].split(/\s+/).length > 6) throw new NotUnderstood(parts[i]);
      await offlineOne(parts[i]);
    } catch (e) {
      if (!(e instanceof NotUnderstood)) throw e;
      await askModel(parts.slice(i).join('; ')).catch(recover);
      return;
    }
  }
}
