import type { MaskProvider } from '../engine/compositor';

const VERSION = '1.3.0';
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';

let segmenter: any = null;
let loading: Promise<void> | null = null;
let lastTs = 0;
let failed = '';

export function bgRemovalStatus() {
  return segmenter ? 'ready' : failed ? 'error: ' + failed : loading ? 'loading' : 'idle';
}

export function loadSegmenter(): Promise<void> {
  if (segmenter) return Promise.resolve();
  if (!loading)
    loading = (async () => {
      const { ImageSegmenter, FilesetResolver } = await import('@mediapipe/tasks-vision');
      const files = await FilesetResolver.forVisionTasks(WASM);
      const make = (delegate: 'GPU' | 'CPU') =>
        ImageSegmenter.createFromOptions(files, {
          baseOptions: { modelAssetPath: MODEL, delegate },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        });
      try {
        segmenter = await make('GPU');
      } catch {
        segmenter = await make('CPU');
      }
    })().catch((e) => {
      failed = e?.message || String(e);
      loading = null;
      throw e;
    });
  return loading;
}

const cache = new WeakMap<HTMLVideoElement, { t: number; m: { data: Uint8Array; w: number; h: number } }>();

/** Person segmentation mask for the current frame of a video element. */
export const maskProvider: MaskProvider = (_clip, video) => {
  if (!segmenter) {
    loadSegmenter().catch(() => {});
    return null;
  }
  const hit = cache.get(video);
  if (hit && Math.abs(hit.t - video.currentTime) < 1e-4) return hit.m;
  lastTs = Math.max(lastTs + 1, performance.now());
  let out: { data: Uint8Array; w: number; h: number } | null = null;
  try {
    segmenter.segmentForVideo(video, lastTs, (res: any) => {
      const masks = res.confidenceMasks;
      if (!masks?.length) return;
      const mk = masks[masks.length - 1];
      const f: Float32Array = mk.getAsFloat32Array();
      const data = new Uint8Array(f.length);
      for (let i = 0; i < f.length; i++) data[i] = Math.min(255, Math.max(0, (f[i] - 0.15) * 1.4 * 255));
      out = { data, w: mk.width, h: mk.height };
    });
  } catch (e) {
    console.warn('segmentation failed', e);
  }
  if (out) cache.set(video, { t: video.currentTime, m: out });
  return out;
};
