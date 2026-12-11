import { project, ui } from '../model/store';
import { getClip, linked, sourceTime, clipEnd } from '../model/ops';
import { runtime } from '../media/library';
import { addCaptionClips } from '../actions';

/** Resample the clip's audio range to 16 kHz mono for Whisper. */
async function clipAudio16k(clipId: string): Promise<{ audio: Float32Array; offset: number; span: number }> {
  const p = project.get();
  const c = getClip(p, clipId)!;
  const ac = c.type === 'audio' ? c : linked(p, c).find((l) => l.type === 'audio');
  if (!ac) throw new Error('This clip has no audio to transcribe');
  if (ac.reverse) throw new Error('Cannot transcribe reversed audio');
  const buf = runtime.get(ac.mediaId!)?.buffer;
  if (!buf) throw new Error('Audio not decoded yet');
  const s = sourceTime(ac, ac.start), e = sourceTime(ac, clipEnd(ac));
  const len = Math.ceil((e - s) * 16000);
  const off = new OfflineAudioContext(1, Math.max(1, len), 16000);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start(0, s, e - s);
  const r = await off.startRendering();
  return { audio: r.getChannelData(0), offset: ac.start, span: ac.speed };
}

export interface CaptionOptions {
  model: string;
  language: string;
  task: 'transcribe' | 'translate';
  maxWords: number;
}

export async function autoCaptions(clipId: string, o: CaptionOptions) {
  const { audio, offset, span } = await clipAudio16k(clipId);
  ui.patch({ busy: { label: 'Loading speech model (first time downloads it)…', progress: 0 } });
  const worker = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
  try {
    const chunks = await new Promise<{ text: string; timestamp: [number, number | null] }[]>((res, rej) => {
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'load') ui.patch({ busy: { label: `Downloading model… ${m.file ?? ''}`, progress: m.progress } });
        else if (m.type === 'status') ui.patch({ busy: { label: m.msg, progress: -1 } });
        else if (m.type === 'done') res(m.chunks);
        else if (m.type === 'error') rej(new Error(m.msg));
      };
      worker.onerror = (e) => rej(new Error(e.message || 'Speech worker failed'));
      worker.postMessage({ audio, model: o.model, language: o.language, task: o.task }, [audio.buffer]);
    });
    // split long segments into readable captions
    const cues: { s: number; e: number; text: string }[] = [];
    const total = audio.length / 16000;
    for (const ch of chunks) {
      const text = ch.text.trim();
      if (!text) continue;
      const a = ch.timestamp[0] ?? 0;
      const b = ch.timestamp[1] ?? Math.min(total, a + 5);
      const words = text.split(/\s+/);
      const groups = Math.max(1, Math.ceil(words.length / o.maxWords));
      for (let g = 0; g < groups; g++) {
        const ws = words.slice(g * o.maxWords, (g + 1) * o.maxWords);
        const ga = a + ((b - a) * (g * o.maxWords)) / words.length;
        const gb = a + ((b - a) * Math.min(words.length, (g + 1) * o.maxWords)) / words.length;
        cues.push({ s: offset + ga / span, e: offset + gb / span, text: ws.join(' ') });
      }
    }
    if (!cues.length) throw new Error('No speech detected');
    addCaptionClips(cues);
  } finally {
    worker.terminate();
    ui.patch({ busy: null });
  }
}
