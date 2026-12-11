export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  duration: number; // seconds (images: 0)
  width: number;
  height: number;
  hasAudio: boolean;
  size: number;
  mime: string;
}

export type TrackKind = 'video' | 'audio';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  hidden: boolean;
  volume: number; // linear gain
}

export type ClipType = 'video' | 'audio' | 'image' | 'text' | 'solid' | 'adjustment';
export type Easing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold';

export interface Keyframe {
  t: number; // clip-local seconds
  v: number;
  e: Easing; // easing used from this keyframe to the next
}

export type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'add'
  | 'darken' | 'lighten' | 'difference' | 'softlight';

export type TransitionType =
  | 'fade' | 'wipeLeft' | 'wipeRight' | 'wipeUp' | 'wipeDown' | 'iris' | 'clock'
  | 'dissolve' | 'slideLeft' | 'slideRight' | 'slideUp' | 'slideDown' | 'zoom' | 'blur' | 'spin';

export interface Transition {
  type: TransitionType;
  duration: number;
}

export type EffectType =
  | 'blur' | 'sharpen' | 'vignette' | 'grain' | 'pixelate' | 'grayscale' | 'sepia'
  | 'invert' | 'rgbSplit' | 'posterize' | 'glow' | 'mirror' | 'flipV';

export interface Effect {
  id: string;
  type: EffectType;
  enabled: boolean;
}

export type TextAnim = 'none' | 'fade' | 'slideUp' | 'slideDown' | 'slideLeft' | 'pop' | 'typewriter' | 'blurIn';

export interface TextStyle {
  text: string;
  font: string;
  size: number; // px at project resolution
  weight: number;
  italic: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffset: number;
  bgColor: string;
  bgOpacity: number;
  bgPadding: number;
  bgRadius: number;
  lineHeight: number;
  letterSpacing: number;
  animIn: TextAnim;
  animOut: TextAnim;
  animDur: number;
}

export interface Clip {
  id: string;
  trackId: string;
  type: ClipType;
  name: string;
  mediaId?: string;
  start: number; // timeline seconds
  duration: number; // timeline seconds
  in: number; // source seconds
  speed: number;
  reverse: boolean;
  props: Record<string, number>; // static values (overrides defaults)
  kf: Record<string, Keyframe[]>; // animated values
  blend: BlendMode;
  effects: Effect[];
  chromaColor: string;
  lutId?: string;
  bgRemove: boolean;
  transIn?: Transition;
  transOut?: Transition;
  text?: TextStyle;
  solidColor?: string;
  link?: string; // linked A/V group id
  label?: string; // color label
  captionGroup?: string;
}

export interface Marker {
  id: string;
  t: number;
  name: string;
  color: string;
}

export interface Lut {
  id: string;
  name: string;
  size: number;
  data: number[]; // size^3 * 3 floats, r fastest
}

export interface Project {
  version: 1;
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  bg: string;
  tracks: Track[]; // index order: video tracks bottom→top layer, audio tracks top→bottom
  clips: Clip[];
  media: MediaItem[];
  markers: Marker[];
  luts: Lut[];
  inPoint?: number;
  outPoint?: number;
}
