import type { Clip, EffectType, Easing, Keyframe } from './types';

export interface PropDef {
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  /** display multiplier (e.g. 100 for percent) */
  disp?: number;
  unit?: string;
  animatable?: boolean;
}

export const PROPS: Record<string, PropDef> = {
  // transform
  x: { label: 'Position X', min: -4000, max: 4000, step: 1, def: 0, unit: 'px', animatable: true },
  y: { label: 'Position Y', min: -4000, max: 4000, step: 1, def: 0, unit: 'px', animatable: true },
  scale: { label: 'Scale', min: 0, max: 10, step: 0.01, def: 1, disp: 100, unit: '%', animatable: true },
  scaleX: { label: 'Stretch X', min: 0, max: 5, step: 0.01, def: 1, disp: 100, unit: '%', animatable: true },
  scaleY: { label: 'Stretch Y', min: 0, max: 5, step: 0.01, def: 1, disp: 100, unit: '%', animatable: true },
  rotation: { label: 'Rotation', min: -720, max: 720, step: 0.1, def: 0, unit: '°', animatable: true },
  opacity: { label: 'Opacity', min: 0, max: 1, step: 0.01, def: 1, disp: 100, unit: '%', animatable: true },
  cropL: { label: 'Crop Left', min: 0, max: 1, step: 0.005, def: 0, disp: 100, unit: '%', animatable: true },
  cropR: { label: 'Crop Right', min: 0, max: 1, step: 0.005, def: 0, disp: 100, unit: '%', animatable: true },
  cropT: { label: 'Crop Top', min: 0, max: 1, step: 0.005, def: 0, disp: 100, unit: '%', animatable: true },
  cropB: { label: 'Crop Bottom', min: 0, max: 1, step: 0.005, def: 0, disp: 100, unit: '%', animatable: true },
  // color
  exposure: { label: 'Exposure', min: -3, max: 3, step: 0.01, def: 0, unit: 'EV', animatable: true },
  contrast: { label: 'Contrast', min: -1, max: 1, step: 0.01, def: 0, disp: 100, animatable: true },
  highlights: { label: 'Highlights', min: -1, max: 1, step: 0.01, def: 0, disp: 100, animatable: true },
  shadows: { label: 'Shadows', min: -1, max: 1, step: 0.01, def: 0, disp: 100, animatable: true },
  saturation: { label: 'Saturation', min: 0, max: 3, step: 0.01, def: 1, disp: 100, unit: '%', animatable: true },
  vibrance: { label: 'Vibrance', min: -1, max: 1, step: 0.01, def: 0, disp: 100, animatable: true },
  temperature: { label: 'Temperature', min: -1, max: 1, step: 0.01, def: 0, disp: 100, animatable: true },
  tint: { label: 'Tint', min: -1, max: 1, step: 0.01, def: 0, disp: 100, animatable: true },
  hue: { label: 'Hue', min: -180, max: 180, step: 0.5, def: 0, unit: '°', animatable: true },
  lutMix: { label: 'LUT Intensity', min: 0, max: 1, step: 0.01, def: 1, disp: 100, unit: '%', animatable: true },
  liftR: { label: 'Lift R', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  liftG: { label: 'Lift G', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  liftB: { label: 'Lift B', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  gammaR: { label: 'Gamma R', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  gammaG: { label: 'Gamma G', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  gammaB: { label: 'Gamma B', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  gainR: { label: 'Gain R', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  gainG: { label: 'Gain G', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  gainB: { label: 'Gain B', min: -0.5, max: 0.5, step: 0.005, def: 0 },
  // keying
  chromaOn: { label: 'Chroma Key', min: 0, max: 1, step: 1, def: 0 },
  chromaSim: { label: 'Similarity', min: 0, max: 1, step: 0.005, def: 0.35, disp: 100, animatable: true },
  chromaSmooth: { label: 'Smoothness', min: 0, max: 1, step: 0.005, def: 0.08, disp: 100, animatable: true },
  chromaSpill: { label: 'Spill Reduction', min: 0, max: 1, step: 0.005, def: 0.5, disp: 100, animatable: true },
  // audio
  volume: { label: 'Volume', min: 0, max: 4, step: 0.01, def: 1, disp: 100, unit: '%', animatable: true },
  pan: { label: 'Pan', min: -1, max: 1, step: 0.01, def: 0, disp: 100, animatable: true },
  fadeIn: { label: 'Fade In', min: 0, max: 30, step: 0.05, def: 0, unit: 's' },
  fadeOut: { label: 'Fade Out', min: 0, max: 30, step: 0.05, def: 0, unit: 's' },
};

export interface EffectDef {
  label: string;
  icon: string;
  params: { key: string; label: string; min: number; max: number; step: number; def: number }[];
}

export const EFFECTS: Record<EffectType, EffectDef> = {
  blur: { label: 'Gaussian Blur', icon: '◌', params: [{ key: 'amount', label: 'Radius', min: 0, max: 100, step: 0.5, def: 12 }] },
  sharpen: { label: 'Sharpen', icon: '◆', params: [{ key: 'amount', label: 'Amount', min: 0, max: 3, step: 0.01, def: 0.8 }] },
  vignette: {
    label: 'Vignette', icon: '◎', params: [
      { key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, def: 0.5 },
      { key: 'softness', label: 'Softness', min: 0.05, max: 1, step: 0.01, def: 0.5 },
    ],
  },
  grain: { label: 'Film Grain', icon: '░', params: [{ key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, def: 0.15 }] },
  pixelate: { label: 'Pixelate / Mosaic', icon: '▦', params: [{ key: 'amount', label: 'Block size', min: 1, max: 200, step: 1, def: 16 }] },
  grayscale: { label: 'Black & White', icon: '◐', params: [{ key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, def: 1 }] },
  sepia: { label: 'Sepia', icon: '◑', params: [{ key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, def: 1 }] },
  invert: { label: 'Invert', icon: '◧', params: [{ key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, def: 1 }] },
  rgbSplit: { label: 'RGB Split / Glitch', icon: '≋', params: [{ key: 'amount', label: 'Offset', min: 0, max: 60, step: 0.5, def: 8 }] },
  posterize: { label: 'Posterize', icon: '▤', params: [{ key: 'amount', label: 'Levels', min: 2, max: 32, step: 1, def: 6 }] },
  glow: {
    label: 'Glow / Bloom', icon: '✺', params: [
      { key: 'amount', label: 'Intensity', min: 0, max: 3, step: 0.01, def: 0.8 },
      { key: 'radius', label: 'Radius', min: 1, max: 60, step: 0.5, def: 16 },
    ],
  },
  mirror: { label: 'Flip Horizontal', icon: '⇋', params: [] },
  flipV: { label: 'Flip Vertical', icon: '⇵', params: [] },
};

export const fxKey = (type: EffectType, param: string) => `fx.${type}.${param}`;

export function propDef(key: string): PropDef {
  const d = PROPS[key];
  if (d) return d;
  const m = /^fx\.(\w+)\.(\w+)$/.exec(key);
  if (m) {
    const ed = EFFECTS[m[1] as EffectType];
    const p = ed?.params.find((p) => p.key === m[2]);
    if (p) return { label: p.label, min: p.min, max: p.max, step: p.step, def: p.def, animatable: true };
  }
  return { label: key, min: -1e6, max: 1e6, step: 0.01, def: 0 };
}

export function ease(e: Easing, x: number): number {
  switch (e) {
    case 'easeIn': return x * x * x;
    case 'easeOut': return 1 - Math.pow(1 - x, 3);
    case 'easeInOut': return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'hold': return 0;
    default: return x;
  }
}

export function evalKeyframes(kfs: Keyframe[], t: number): number {
  if (kfs.length === 1 || t <= kfs[0].t) return kfs[0].v;
  const last = kfs[kfs.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i], b = kfs[i + 1];
    if (t >= a.t && t <= b.t) {
      const x = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      return a.v + (b.v - a.v) * ease(a.e, x);
    }
  }
  return last.v;
}

/** Value of a property at clip-local time `lt`. */
export function pv(clip: Clip, key: string, lt: number): number {
  const kfs = clip.kf[key];
  if (kfs && kfs.length) return evalKeyframes(kfs, lt);
  const v = clip.props[key];
  return v !== undefined ? v : propDef(key).def;
}

export function hasKf(clip: Clip, key: string) {
  return !!clip.kf[key]?.length;
}

export function kfAt(clip: Clip, key: string, lt: number, eps = 1 / 120): Keyframe | undefined {
  return clip.kf[key]?.find((k) => Math.abs(k.t - lt) < eps);
}

/** Set a property, writing a keyframe if the property is animated. Mutates clip. */
export function setProp(clip: Clip, key: string, v: number, lt: number) {
  const kfs = clip.kf[key];
  if (kfs && kfs.length) {
    const ex = kfAt(clip, key, lt);
    if (ex) ex.v = v;
    else {
      kfs.push({ t: lt, v, e: 'linear' });
      kfs.sort((a, b) => a.t - b.t);
    }
  } else {
    clip.props[key] = v;
  }
}

export function toggleKeyframe(clip: Clip, key: string, lt: number) {
  const kfs = clip.kf[key] || (clip.kf[key] = []);
  const ex = kfAt(clip, key, lt);
  if (ex) {
    kfs.splice(kfs.indexOf(ex), 1);
    if (!kfs.length) {
      clip.props[key] = ex.v;
      delete clip.kf[key];
    }
  } else {
    const cur = pv(clip, key, lt);
    kfs.push({ t: lt, v: cur, e: 'linear' });
    kfs.sort((a, b) => a.t - b.t);
  }
}

export function clearKeyframes(clip: Clip, key: string, lt: number) {
  const v = pv(clip, key, lt);
  delete clip.kf[key];
  clip.props[key] = v;
}

export const LOOKS: { name: string; props: Record<string, number> }[] = [
  { name: 'None', props: {} },
  { name: 'Cinematic', props: { contrast: 0.18, saturation: 0.9, temperature: 0.05, liftB: 0.04, liftG: 0.01, gainR: 0.04, gainB: -0.03, shadows: -0.05 } },
  { name: 'Teal & Orange', props: { contrast: 0.15, saturation: 1.15, liftB: 0.06, liftG: 0.03, gainR: 0.07, gainG: 0.02, gainB: -0.06 } },
  { name: 'Vintage', props: { contrast: -0.12, saturation: 0.7, temperature: 0.25, liftR: 0.05, liftG: 0.04, liftB: 0.02, highlights: -0.1 } },
  { name: 'Warm Sunset', props: { temperature: 0.45, tint: 0.08, saturation: 1.2, exposure: 0.1 } },
  { name: 'Cool Blue', props: { temperature: -0.45, saturation: 0.95, contrast: 0.08 } },
  { name: 'Moody', props: { exposure: -0.25, contrast: 0.25, saturation: 0.75, shadows: -0.15, liftB: 0.03 } },
  { name: 'Vibrant', props: { saturation: 1.4, vibrance: 0.4, contrast: 0.12 } },
  { name: 'Bleach Bypass', props: { saturation: 0.45, contrast: 0.4, highlights: 0.1 } },
  { name: 'Noir', props: { saturation: 0, contrast: 0.45, shadows: -0.2 } },
  { name: 'Faded Film', props: { contrast: -0.25, liftR: 0.06, liftG: 0.06, liftB: 0.08, saturation: 0.85 } },
  { name: 'Matrix', props: { tint: -0.5, saturation: 0.8, contrast: 0.2, gainG: 0.05 } },
];

export const COLOR_KEYS = [
  'exposure', 'contrast', 'highlights', 'shadows', 'saturation', 'vibrance', 'temperature', 'tint', 'hue',
  'liftR', 'liftG', 'liftB', 'gammaR', 'gammaG', 'gammaB', 'gainR', 'gainG', 'gainB',
];
