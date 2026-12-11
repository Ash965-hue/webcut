import type { Project } from '../model/types';
import { project, toast } from '../model/store';
import { registerMedia, releaseAll, runtime } from '../media/library';

const DB = 'webcut';
let dbp: Promise<IDBDatabase> | null = null;

function db() {
  if (!dbp)
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('projects');
        r.result.createObjectStore('media');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  return dbp;
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const r = fn(t.objectStore(store));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export const putMediaBlob = (id: string, blob: Blob) => tx('media', 'readwrite', (s) => s.put(blob, id));
export const getMediaBlob = (id: string) => tx<Blob | undefined>('media', 'readonly', (s) => s.get(id));
export const delMediaBlob = (id: string) => tx('media', 'readwrite', (s) => s.delete(id));

export async function saveProject(p: Project) {
  await tx('projects', 'readwrite', (s) => s.put(p, 'current'));
}

let saveTimer = 0;
let firstPending = 0;
const PENDING = 'webcut.pendingProject';
export function startAutosave() {
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = 0;
    firstPending = 0;
    saveProject(project.get())
      .then(() => localStorage.removeItem(PENDING))
      .catch((e) => console.warn('Autosave failed', e));
  };
  project.subscribe(() => {
    clearTimeout(saveTimer);
    const now = Date.now();
    if (!firstPending) firstPending = now;
    // debounce 800 ms, but never postpone a save for more than 3 s during continuous editing
    saveTimer = window.setTimeout(save, now - firstPending > 3000 ? 0 : 800);
  });
  // IndexedDB writes can be cut off when the tab closes; keep a synchronous copy as a fallback
  const flush = () => {
    if (!saveTimer) return;
    try { localStorage.setItem(PENDING, JSON.stringify(project.get())); } catch { /* quota */ }
    save();
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
}

/** Restore the last session from IndexedDB. */
export async function restore(): Promise<boolean> {
  try {
    let p = await tx<Project | undefined>('projects', 'readonly', (s) => s.get('current'));
    const pending = localStorage.getItem(PENDING);
    if (pending) {
      try { p = JSON.parse(pending); } catch { /* ignore */ }
      localStorage.removeItem(PENDING);
    }
    if (!p || p.version !== 1) return false;
    await hydrateMedia(p, async (id) => getMediaBlob(id));
    project.load(p);
    return true;
  } catch (e) {
    console.warn('Restore failed', e);
    return false;
  }
}

async function hydrateMedia(p: Project, getBlob: (id: string) => Promise<Blob | undefined>) {
  const missing: string[] = [];
  for (const m of p.media) {
    const blob = await getBlob(m.id);
    if (!blob) {
      missing.push(m.name);
      continue;
    }
    await registerMedia(blob, m.name, m);
  }
  if (missing.length) toast(`Missing media: ${missing.join(', ')}`, 'error');
}

/* ---------- .webcut bundle: [u32 headerLen][header JSON][blobs...] ---------- */

export async function exportBundle(p: Project): Promise<Blob> {
  const parts: Blob[] = [];
  const index: { id: string; offset: number; size: number; type: string }[] = [];
  let offset = 0;
  for (const m of p.media) {
    const b = runtime.get(m.id)?.blob;
    if (!b) continue;
    index.push({ id: m.id, offset, size: b.size, type: b.type });
    parts.push(b);
    offset += b.size;
  }
  const header = new TextEncoder().encode(JSON.stringify({ magic: 'webcut', project: p, index }));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, header.length, true);
  return new Blob([len, header, ...parts], { type: 'application/octet-stream' });
}

export async function importBundle(file: Blob) {
  const len = new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(await file.slice(4, 4 + len).arrayBuffer()));
  if (header.magic !== 'webcut') throw new Error('Not a WebCut project file');
  const p: Project = header.project;
  const base = 4 + len;
  const blobs = new Map<string, Blob>();
  for (const e of header.index) {
    const b = file.slice(base + e.offset, base + e.offset + e.size, e.type);
    blobs.set(e.id, b);
  }
  releaseAll();
  await tx('media', 'readwrite', (s) => s.clear());
  for (const [id, b] of blobs) await putMediaBlob(id, b);
  await hydrateMedia(p, async (id) => blobs.get(id));
  project.load(p);
}

export async function resetStorage() {
  releaseAll();
  await tx('media', 'readwrite', (s) => s.clear());
  await tx('projects', 'readwrite', (s) => s.clear());
}
