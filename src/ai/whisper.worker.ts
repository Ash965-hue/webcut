/// <reference lib="webworker" />
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;

let asr: any = null;
let loadedModel = '';

self.onmessage = async (e: MessageEvent) => {
  const { audio, model, language, task } = e.data as { audio: Float32Array; model: string; language: string; task: string };
  try {
    if (!asr || loadedModel !== model) {
      let hasGPU = false;
      try {
        hasGPU = !!(await (self.navigator as any).gpu?.requestAdapter());
      } catch {}
      const progress_callback = (p: any) => {
        if (p.status === 'progress' && p.total) self.postMessage({ type: 'load', progress: p.loaded / p.total, file: p.file });
      };
      try {
        asr = await pipeline('automatic-speech-recognition', model, { device: hasGPU ? 'webgpu' : 'wasm', dtype: hasGPU ? 'fp32' : 'q8', progress_callback } as any);
      } catch {
        asr = await pipeline('automatic-speech-recognition', model, { device: 'wasm', dtype: 'q8', progress_callback } as any);
      }
      loadedModel = model;
    }
    self.postMessage({ type: 'status', msg: 'Transcribing…' });
    const opts: any = { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 };
    if (!model.endsWith('.en')) {
      if (language && language !== 'auto') opts.language = language;
      opts.task = task || 'transcribe';
    }
    const out = await asr(audio, opts);
    self.postMessage({ type: 'done', chunks: out.chunks || [{ text: out.text, timestamp: [0, audio.length / 16000] }] });
  } catch (err: any) {
    self.postMessage({ type: 'error', msg: err?.message || String(err) });
  }
};
