import { useSyncExternalStore, useRef } from 'react';
import type { Project, Track } from './types';
import { uid } from './util';

type Listener = () => void;

class Emitter<T> {
  protected listeners = new Set<Listener>();
  constructor(protected state: T) {}
  get = () => this.state;
  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  protected emit() {
    for (const l of [...this.listeners]) l();
  }
  set(s: T) {
    this.state = s;
    this.emit();
  }
}

export function newTrack(kind: 'video' | 'audio', name: string): Track {
  return { id: uid(), kind, name, muted: false, solo: false, locked: false, hidden: false, volume: 1 };
}

export function newProject(name = 'Untitled Project', width = 1920, height = 1080, fps = 30): Project {
  return {
    version: 1,
    id: uid(),
    name,
    width,
    height,
    fps,
    bg: '#000000',
    tracks: [newTrack('video', 'V1'), newTrack('video', 'V2'), newTrack('audio', 'A1'), newTrack('audio', 'A2')],
    clips: [],
    media: [],
    markers: [],
    luts: [],
  };
}

/** Project store with snapshot-based undo/redo. Projects are treated as immutable values. */
class ProjectStore extends Emitter<Project> {
  private undoStack: Project[] = [];
  private redoStack: Project[] = [];
  private pending: Project | null = null;
  version = 0;

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  set(p: Project) {
    this.version++;
    super.set(p);
  }

  /** Replace project entirely (load/new) and clear history. */
  load(p: Project) {
    this.undoStack = [];
    this.redoStack = [];
    this.pending = null;
    this.set(p);
  }

  /** Apply a mutation to a draft copy and record an undo step. */
  apply(fn: (draft: Project) => void) {
    const prev = this.state;
    const draft = structuredClone(prev);
    fn(draft);
    this.undoStack.push(prev);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
    this.set(draft);
  }

  /** Begin an interactive gesture: subsequent `live` updates are merged into one undo step on `commit`. */
  begin() {
    if (!this.pending) this.pending = this.state;
  }
  live(fn: (draft: Project) => void) {
    if (!this.pending) this.begin();
    const draft = structuredClone(this.state);
    fn(draft);
    this.set(draft);
  }
  /** Mutate based on the snapshot taken at `begin` (useful for drags computed from origin). */
  liveFromOrigin(fn: (draft: Project) => void) {
    if (!this.pending) this.begin();
    const draft = structuredClone(this.pending!);
    fn(draft);
    this.set(draft);
  }
  /** State at the start of the current gesture (or the current state). */
  origin() {
    return this.pending ?? this.state;
  }
  commit() {
    if (!this.pending) return;
    if (this.pending !== this.state) {
      this.undoStack.push(this.pending);
      this.redoStack = [];
    }
    this.pending = null;
  }
  cancel() {
    if (!this.pending) return;
    const p = this.pending;
    this.pending = null;
    this.set(p);
  }

  /** Mark the history position; later `squash(mark)` merges everything since into one undo step. */
  mark() {
    return { len: this.undoStack.length, state: this.state };
  }
  squash(m: { len: number; state: Project }) {
    if (this.state === m.state) return;
    this.undoStack.length = Math.min(this.undoStack.length, m.len);
    this.undoStack.push(m.state);
    this.redoStack = [];
    this.set(this.state);
  }

  undo() {
    const p = this.undoStack.pop();
    if (!p) return;
    this.redoStack.push(this.state);
    this.set(p);
  }
  redo() {
    const p = this.redoStack.pop();
    if (!p) return;
    this.undoStack.push(this.state);
    this.set(p);
  }
}

export const project = new ProjectStore(newProject());

export type Tool = 'select' | 'razor' | 'slip';
export type LeftTab = 'media' | 'text' | 'effects' | 'transitions' | 'color' | 'audio' | 'ai' | 'generators';

export interface UIState {
  selection: string[];
  zoom: number; // px per second
  scrollX: number;
  tool: Tool;
  snap: boolean;
  leftTab: LeftTab;
  loop: boolean;
  showSafe: boolean;
  showGrid: boolean;
  showScopes: boolean;
  previewScale: number; // 1 = full res, 0.5 = half
  exportOpen: boolean;
  shortcutsOpen: boolean;
  settingsOpen: boolean;
  toast: { id: number; msg: string; kind: 'info' | 'error' | 'ok' } | null;
  busy: { label: string; progress: number } | null;
  shuttle: number;
  inspectorTab: string;
}

class UIStore extends Emitter<UIState> {
  patch(p: Partial<UIState>) {
    this.set({ ...this.state, ...p });
  }
}

export const ui = new UIStore({
  selection: [],
  zoom: 60,
  scrollX: 0,
  tool: 'select',
  snap: true,
  leftTab: 'media',
  loop: false,
  showSafe: false,
  showGrid: false,
  showScopes: false,
  previewScale: 1,
  exportOpen: false,
  shortcutsOpen: false,
  settingsOpen: false,
  toast: null,
  busy: null,
  shuttle: 0,
  inspectorTab: 'video',
});

/** Playhead time lives in its own store because it changes every frame. */
class TimeStore extends Emitter<number> {}
export const time = new TimeStore(0);

let toastId = 0;
export function toast(msg: string, kind: 'info' | 'error' | 'ok' = 'info') {
  const id = ++toastId;
  ui.patch({ toast: { id, msg, kind } });
  setTimeout(() => {
    if (ui.get().toast?.id === id) ui.patch({ toast: null });
  }, kind === 'error' ? 6000 : 3000);
}

function useSel<T, S>(store: Emitter<T>, sel: (s: T) => S, eq: (a: S, b: S) => boolean = Object.is): S {
  const cache = useRef<{ v: S } | null>(null);
  return useSyncExternalStore(store.subscribe, () => {
    const v = sel(store.get());
    if (cache.current && eq(cache.current.v, v)) return cache.current.v;
    cache.current = { v };
    return v;
  });
}

export const shallowArr = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export const useProject = <S,>(sel: (p: Project) => S, eq?: (a: S, b: S) => boolean) => useSel(project, sel, eq);
export const useUI = <S,>(sel: (s: UIState) => S, eq?: (a: S, b: S) => boolean) => useSel(ui, sel, eq);
export const useTime = () => useSyncExternalStore(time.subscribe, time.get);
