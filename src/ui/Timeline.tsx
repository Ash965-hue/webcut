import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { project, time, ui, useProject, useUI, shallowArr } from '../model/store';
import type { Clip, Project, Track } from '../model/types';
import {
  clipEnd, closeGaps, displayTracks, getClip, moveClips, projectDuration, slipClip, sourceTime, trimClip, withLinked, addTrack,
} from '../model/ops';
import { runtime, thumbAt, onRuntimeChange, PEAKS_PER_SEC } from '../media/library';
import { player } from '../engine/player';
import * as A from '../actions';
import { Icon } from './Icon';
import { fmtTC } from '../model/util';
import { openContextMenu } from './ContextMenu';
import { clipMenu } from './clipMenu';

const RULER_H = 26;
const trackH = (t: Track) => (t.kind === 'video' ? 62 : 54);
const SNAP_PX = 8;

function useRuntimeVersion() {
  const [v, setV] = useState(0);
  useEffect(() => onRuntimeChange(() => setV((x) => x + 1)), []);
  return v;
}

function snapPoints(p: Project, exclude: Set<string>) {
  const pts: number[] = [0, time.get()];
  for (const c of p.clips) {
    if (exclude.has(c.id)) continue;
    pts.push(c.start, clipEnd(c));
  }
  for (const m of p.markers) pts.push(m.t);
  if (p.inPoint !== undefined) pts.push(p.inPoint);
  if (p.outPoint !== undefined) pts.push(p.outPoint);
  return pts;
}

function nearestSnap(pts: number[], vals: number[], zoom: number): { delta: number; at: number } | null {
  let best: { delta: number; at: number } | null = null;
  for (const v of vals)
    for (const s of pts) {
      const d = s - v;
      if (Math.abs(d) * zoom <= SNAP_PX && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, at: s };
    }
  return best;
}

/* ---------------- Ruler ---------------- */
function Ruler({ zoom, scrollX, width, fps }: { zoom: number; scrollX: number; width: number; fps: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = width * dpr;
    c.height = RULER_H * dpr;
    c.style.width = width + 'px';
    c.style.height = RULER_H + 'px';
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, RULER_H);
    const steps = [1 / fps, 2 / fps, 5 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    const major = steps.find((s) => s * zoom >= 90) ?? 3600;
    const minor = major / (major >= 1 ? (major % 5 === 0 ? 5 : 4) : 5);
    const t0 = scrollX / zoom, t1 = (scrollX + width) / zoom;
    ctx.strokeStyle = '#3a3f4c';
    ctx.fillStyle = '#8a90a0';
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.beginPath();
    for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) {
      const x = Math.round(t * zoom - scrollX) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, RULER_H - (isMajor ? 12 : 5));
      if (isMajor) {
        const label = major < 1 ? fmtTC(t, fps).slice(3) : fmtTC(t, fps).slice(0, 8).replace(/^00:/, '');
        ctx.fillText(label, x + 4, 11);
      }
    }
    ctx.stroke();
  }, [zoom, scrollX, width, fps]);
  return <canvas ref={ref} style={{ left: scrollX }} />;
}

/* ---------------- Waveform ---------------- */
function Waveform({ clip, width, height }: { clip: Clip; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rv = useRuntimeVersion();
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const peaks = runtime.get(clip.mediaId!)?.peaks;
    const w = Math.max(1, Math.min(8000, Math.round(width)));
    c.width = w;
    c.height = height;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, w, height);
    if (!peaks) return;
    ctx.fillStyle = clip.type === 'audio' ? 'rgba(160,255,215,.75)' : 'rgba(255,255,255,.5)';
    const mid = height / 2;
    const vol = clip.kf.volume?.length ? 1 : clip.props.volume ?? 1;
    for (let x = 0; x < w; x++) {
      const ta = clip.start + (x / w) * clip.duration, tb = clip.start + ((x + 1) / w) * clip.duration;
      let sa = sourceTime(clip, ta) * PEAKS_PER_SEC, sb = sourceTime(clip, tb) * PEAKS_PER_SEC;
      if (sa > sb) [sa, sb] = [sb, sa];
      let m = 0;
      for (let i = Math.floor(sa); i <= Math.ceil(sb) && i < peaks.length; i++) m = Math.max(m, peaks[i] || 0);
      const h = Math.min(1, m * vol) * mid * 0.95;
      ctx.fillRect(x, mid - h, 1, h * 2 || 1);
    }
  }, [clip.mediaId, clip.in, clip.duration, clip.speed, clip.reverse, clip.props.volume, width, height, rv]);
  return <canvas className="wave" ref={ref} />;
}

/* ---------------- Clip ---------------- */
interface ClipProps {
  clip: Clip;
  zoom: number;
  selected: boolean;
  h: number;
  onDown: (e: React.PointerEvent, clip: Clip, part: 'body' | 'l' | 'r') => void;
}

const ClipView = memo(
  function ClipView({ clip, zoom, selected, h, onDown }: ClipProps) {
    useRuntimeVersion();
    const w = Math.max(2, clip.duration * zoom);
    const left = clip.start * zoom;
    const stripH = h - 4 - 16;
    const thumbs = useMemo(() => {
      if (!(clip.type === 'video' || clip.type === 'image') || w < 20) return [];
      const m = project.get().media.find((x) => x.id === clip.mediaId);
      const aspect = m && m.height ? m.width / m.height : 16 / 9;
      let tw = Math.max(24, stripH * aspect);
      let n = Math.ceil(w / tw);
      if (n > 60) {
        n = 60;
        tw = w / n;
      }
      const out: { url?: string; w: number }[] = [];
      for (let i = 0; i < n; i++) {
        const t = clip.start + ((i + 0.5) * tw) / zoom;
        out.push({ url: thumbAt(clip.mediaId!, clip.type === 'image' ? 0 : sourceTime(clip, t)), w: tw });
      }
      return out;
    }, [clip.mediaId, clip.in, clip.start, clip.duration, clip.speed, clip.reverse, zoom, stripH, runtime.get(clip.mediaId || '')?.thumbs.length]);
    const kfTimes = useMemo(() => {
      const s = new Set<number>();
      for (const k of Object.keys(clip.kf)) for (const f of clip.kf[k]) if (f.t >= 0 && f.t <= clip.duration) s.add(Math.round(f.t * 100) / 100);
      return [...s];
    }, [clip.kf, clip.duration]);
    const fi = clip.props.fadeIn || 0, fo = clip.props.fadeOut || 0;
    return (
      <div
        className={`clip ${clip.type} ${selected ? 'sel' : ''}`}
        style={{ left, width: w, ...(clip.label ? { background: clip.label } : {}) }}
        onPointerDown={(e) => onDown(e, clip, 'body')}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!ui.get().selection.includes(clip.id)) ui.patch({ selection: [clip.id] });
          openContextMenu(e.clientX, e.clientY, clipMenu(clip));
        }}
        title={`${clip.name}\n${fmtTC(clip.start, project.get().fps)} – ${fmtTC(clipEnd(clip), project.get().fps)}`}
      >
        <div className="ch">
          {clip.link && <Icon n="link" s={10} />}
          <span>{clip.type === 'text' ? '𝐓 ' + (clip.text?.text || '') : clip.name}</span>
          {clip.speed !== 1 && <span className="tag">{clip.speed.toFixed(2).replace(/\.?0+$/, '')}×</span>}
          {clip.reverse && <span className="tag">REV</span>}
          {clip.effects.length > 0 && <span className="tag">fx{clip.effects.length}</span>}
          {clip.bgRemove && <span className="tag">AI BG</span>}
          {(clip.props.chromaOn ?? 0) > 0 && <span className="tag">KEY</span>}
        </div>
        <div className="strip">
          {thumbs.map((t, i) => (t.url ? <img key={i} src={t.url} style={{ width: t.w }} draggable={false} /> : <div key={i} style={{ width: t.w }} />))}
          {clip.type === 'audio' && <Waveform clip={clip} width={w} height={stripH} />}
          {clip.type === 'solid' && <div style={{ flex: 1, background: clip.solidColor, opacity: 0.8 }} />}
        </div>
        {clip.transIn && <div className="trans" style={{ left: 0, width: clip.transIn.duration * zoom }} title={`In: ${clip.transIn.type}`} />}
        {clip.transOut && <div className="trans out" style={{ right: 0, width: clip.transOut.duration * zoom }} title={`Out: ${clip.transOut.type}`} />}
        {fi > 0 && <svg className="fade" style={{ left: 0, width: fi * zoom, height: stripH }} viewBox="0 0 10 10" preserveAspectRatio="none"><path d="M0 10 L10 0 L0 0Z" fill="rgba(0,0,0,.4)" /></svg>}
        {fo > 0 && <svg className="fade" style={{ right: 0, width: fo * zoom, height: stripH }} viewBox="0 0 10 10" preserveAspectRatio="none"><path d="M0 0 L10 10 L10 0Z" fill="rgba(0,0,0,.4)" /></svg>}
        {kfTimes.map((t) => <div key={t} className="kfdot" style={{ left: t * zoom }} />)}
        <div className="edge l" onPointerDown={(e) => onDown(e, clip, 'l')} />
        <div className="edge r" onPointerDown={(e) => onDown(e, clip, 'r')} />
      </div>
    );
  },
  (a, b) => a.zoom === b.zoom && a.selected === b.selected && a.h === b.h && (a.clip === b.clip || JSON.stringify(a.clip) === JSON.stringify(b.clip)),
);

/* ---------------- Track head ---------------- */
function TrackHead({ t }: { t: Track }) {
  const set = (fn: (tr: Track) => void) => project.apply((p) => fn(p.tracks.find((x) => x.id === t.id)!));
  const [editing, setEditing] = useState(false);
  return (
    <div
      className={`track-head ${t.kind === 'video' ? 'v' : 'a'}`}
      style={{ ['--th' as any]: trackH(t) + 'px' }}
      onContextMenu={(e) => {
        e.preventDefault();
        openContextMenu(e.clientX, e.clientY, [
          { label: 'Rename track', action: () => setEditing(true) },
          { label: `Add ${t.kind} track`, action: () => project.apply((p) => addTrack(p, t.kind)) },
          {
            label: 'Delete track',
            danger: true,
            disabled: project.get().tracks.filter((x) => x.kind === t.kind).length <= 1,
            action: () => project.apply((p) => {
              p.clips = p.clips.filter((c) => c.trackId !== t.id);
              p.tracks = p.tracks.filter((x) => x.id !== t.id);
            }),
          },
          { label: 'Close gaps on track', action: () => project.apply((p) => closeGaps(p, t.id)) },
        ]);
      }}
    >
      {editing ? (
        <input
          autoFocus
          type="text"
          defaultValue={t.name}
          style={{ width: 70, height: 20 }}
          onBlur={(e) => { set((tr) => (tr.name = e.target.value || tr.name)); setEditing(false); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); e.stopPropagation(); }}
        />
      ) : (
        <span className="tn" onDoubleClick={() => setEditing(true)}>{t.name}</span>
      )}
      {t.kind === 'video' ? (
        <button className={`tb ${t.hidden ? 'on' : ''}`} title="Toggle track output" onClick={() => set((tr) => (tr.hidden = !tr.hidden))}>
          <Icon n={t.hidden ? 'eyeoff' : 'eye'} s={13} />
        </button>
      ) : (
        <>
          <button className={`tb mute ${t.muted ? 'on' : ''}`} title="Mute" onClick={() => set((tr) => (tr.muted = !tr.muted))}>
            <Icon n={t.muted ? 'mute' : 'vol'} s={13} />
          </button>
          <button className={`tb ${t.solo ? 'on' : ''}`} title="Solo" onClick={() => set((tr) => (tr.solo = !tr.solo))} style={{ fontWeight: 800, fontSize: 10 }}>
            S
          </button>
        </>
      )}
      <button className={`tb ${t.locked ? 'on' : ''}`} title="Lock" onClick={() => set((tr) => (tr.locked = !tr.locked))}>
        <Icon n={t.locked ? 'lock' : 'unlock'} s={13} />
      </button>
      {t.kind === 'audio' && (
        <input
          type="range" min={0} max={2} step={0.01} value={t.volume} title={`Track volume ${Math.round(t.volume * 100)}%`}
          style={{ width: 40, flex: 'none' }}
          onPointerDown={() => project.begin()}
          onChange={(e) => project.live((p) => (p.tracks.find((x) => x.id === t.id)!.volume = +e.target.value))}
          onPointerUp={() => project.commit()}
        />
      )}
    </div>
  );
}

/* ---------------- Playhead ---------------- */
function Playhead({ zoom, scroller }: { zoom: number; scroller: React.RefObject<HTMLDivElement> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const upd = () => {
      const t = time.get();
      const x = t * zoom;
      if (ref.current) ref.current.style.transform = `translateX(${x}px)`;
      const s = scroller.current;
      if (s && player.playing) {
        const vw = s.clientWidth;
        if (x > s.scrollLeft + vw - 40) s.scrollLeft = x - 60;
        else if (x < s.scrollLeft) s.scrollLeft = Math.max(0, x - 60);
      }
    };
    upd();
    return time.subscribe(upd);
  }, [zoom]);
  return <div className="playhead" ref={ref} style={{ left: 0 }} />;
}

/* ---------------- Timeline ---------------- */
type Drag =
  | { kind: 'move'; x0: number; y0: number; ids: string[]; anchor: string; row0: number; moved: boolean }
  | { kind: 'trim'; x0: number; id: string; edge: 'start' | 'end'; ripple: boolean }
  | { kind: 'slip'; x0: number; id: string }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; add: boolean; base: string[] }
  | { kind: 'scrub' };

export function Timeline() {
  const tracks = useProject((p) => displayTracks(p), shallowArr);
  const clips = useProject((p) => p.clips);
  const markers = useProject((p) => p.markers);
  const fps = useProject((p) => p.fps);
  const inP = useProject((p) => p.inPoint);
  const outP = useProject((p) => p.outPoint);
  const duration = useProject((p) => projectDuration(p));
  const zoom = useUI((s) => s.zoom);
  const selection = useUI((s) => s.selection);
  const tool = useUI((s) => s.tool);
  const snap = useUI((s) => s.snap);
  const scroller = useRef<HTMLDivElement>(null);
  const heads = useRef<HTMLDivElement>(null);
  const [scrollX, setScrollX] = useState(0);
  const [vw, setVw] = useState(800);
  const [snapAt, setSnapAt] = useState<number | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dropRow, setDropRow] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);

  const selSet = useMemo(() => new Set(selection), [selection]);
  const rowsY = useMemo(() => {
    let y = RULER_H;
    return tracks.map((t) => {
      const r = { t, y, h: trackH(t) };
      y += r.h;
      return r;
    });
  }, [tracks]);
  const totalH = rowsY.length ? rowsY[rowsY.length - 1].y + rowsY[rowsY.length - 1].h : RULER_H;
  const contentW = Math.max(vw, (duration + 60) * zoom);

  useLayoutEffect(() => {
    const s = scroller.current!;
    const ro = new ResizeObserver(() => setVw(s.clientWidth));
    ro.observe(s);
    return () => ro.disconnect();
  }, []);

  // keep scrollX in UI store in sync for zoom-to-cursor
  useEffect(() => {
    const s = scroller.current!;
    if (Math.abs(s.scrollLeft - ui.get().scrollX) > 1) s.scrollLeft = ui.get().scrollX;
  }, [zoom]);

  const onScroll = () => {
    const s = scroller.current!;
    setScrollX(s.scrollLeft);
    ui.get().scrollX = s.scrollLeft;
    if (heads.current) heads.current.scrollTop = s.scrollTop;
  };

  const localXY = (e: { clientX: number; clientY: number }) => {
    const s = scroller.current!;
    const r = s.getBoundingClientRect();
    return { x: e.clientX - r.left + s.scrollLeft, y: e.clientY - r.top + s.scrollTop };
  };
  const rowAtY = (y: number) => rowsY.find((r) => y >= r.y && y < r.y + r.h);

  const rowsRef = useRef(rowsY);
  rowsRef.current = rowsY;
  const Z = () => ui.get().zoom;
  const rowAtYLive = (y: number) => rowsRef.current.find((r) => y >= r.y && y < r.y + r.h);

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const s = scroller.current!;
      const { x } = localXY(e);
      const t = x / zoom;
      const nz = Math.min(2000, Math.max(1, zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      const sx = Math.max(0, t * nz - (e.clientX - s.getBoundingClientRect().left));
      ui.patch({ zoom: nz, scrollX: sx });
    }
  };

  useEffect(() => {
    const el = scroller.current!;
    const prevent = (e: WheelEvent) => (e.ctrlKey || e.metaKey) && e.preventDefault();
    el.addEventListener('wheel', prevent, { passive: false });
    return () => el.removeEventListener('wheel', prevent);
  }, []);

  const onClipDown = (e: React.PointerEvent, clip: Clip, part: 'body' | 'l' | 'r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = project.get();
    const track = p.tracks.find((t) => t.id === clip.trackId);
    if (track?.locked) return;
    const { x, y } = localXY(e);
    if (ui.get().tool === 'razor') {
      let t = x / Z();
      if (ui.get().snap) {
        const s = nearestSnap(snapPoints(p, new Set()), [t], Z());
        if (s) t = s.at;
      }
      A.splitAtTime(Math.round(t * project.get().fps) / project.get().fps, clip.id);
      return;
    }
    let sel = ui.get().selection;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      sel = sel.includes(clip.id) ? sel.filter((i) => i !== clip.id) : [...sel, clip.id];
      ui.patch({ selection: sel });
      if (!sel.includes(clip.id)) return;
    } else if (!sel.includes(clip.id)) {
      sel = [clip.id];
      ui.patch({ selection: sel });
    }
    project.begin();
    if (ui.get().tool === 'slip' && part === 'body') drag.current = { kind: 'slip', x0: x, id: clip.id };
    else if (part === 'l' || part === 'r') drag.current = { kind: 'trim', x0: x, id: clip.id, edge: part === 'l' ? 'start' : 'end', ripple: e.altKey };
    else drag.current = { kind: 'move', x0: x, y0: y, ids: sel, anchor: clip.id, row0: rowsRef.current.findIndex((r) => r.t.id === clip.trackId), moved: false };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const onBgDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const { x, y } = localXY(e);
    if (y - scroller.current!.scrollTop < RULER_H) {
      player.pause();
      drag.current = { kind: 'scrub' };
      player.seek(Math.max(0, x / Z()));
    } else {
      const add = e.shiftKey || e.metaKey || e.ctrlKey;
      drag.current = { kind: 'marquee', x0: x, y0: y, x1: x, y1: y, add, base: add ? ui.get().selection : [] };
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const { x, y } = localXY(e);
    const p0 = project.get();
    if (d.kind === 'scrub') {
      player.seek(Math.max(0, x / Z()));
      return;
    }
    if (d.kind === 'marquee') {
      d.x1 = x;
      d.y1 = y;
      const rx = Math.min(d.x0, x), ry = Math.min(d.y0, y), rw = Math.abs(x - d.x0), rh = Math.abs(y - d.y0);
      if (rw < 3 && rh < 3) return;
      setMarquee({ x: rx, y: ry, w: rw, h: rh });
      const t0 = rx / Z(), t1 = (rx + rw) / Z();
      const rows = rowsRef.current.filter((r) => r.y + r.h > ry && r.y < ry + rh).map((r) => r.t.id);
      const hit = p0.clips.filter((c) => rows.includes(c.trackId) && c.start < t1 && clipEnd(c) > t0).map((c) => c.id);
      ui.patch({ selection: [...new Set([...d.base, ...hit])] });
      return;
    }
    let dt = (x - d.x0) / Z();
    if (d.kind === 'move') {
      if (!d.moved && Math.abs(x - d.x0) < 3 && Math.abs(y - d.y0) < 3) return;
      d.moved = true;
      const row = rowAtYLive(y);
      const anchorTrack = rowsRef.current[d.row0]?.t;
      let trackDelta = 0;
      if (row && anchorTrack && row.t.kind === anchorTrack.kind) {
        const same = rowsRef.current.filter((r) => r.t.kind === anchorTrack.kind);
        trackDelta = same.findIndex((r) => r.t.id === row.t.id) - same.findIndex((r) => r.t.id === anchorTrack.id);
      }
      let snapped: number | null = null;
      if (ui.get().snap && !e.altKey) {
        // ui.get().snap using the origin state
        const origin = project.origin();
        const moving = new Set(withLinked(origin, d.ids));
        const grp = [...moving].map((id) => getClip(origin, id)!).filter(Boolean);
        const vals = grp.flatMap((c) => [c.start + dt, clipEnd(c) + dt]);
        const s = nearestSnap(snapPoints(origin, moving), vals, Z());
        if (s) {
          dt += s.delta;
          snapped = s.at;
        }
      }
      setSnapAt(snapped);
      project.liveFromOrigin((p) => moveClips(p, d.ids, dt, trackDelta));
    } else if (d.kind === 'trim') {
      let snapped: number | null = null;
      if (ui.get().snap && !e.altKey) {
        const origin = project.origin();
        const c = getClip(origin, d.id)!;
        const edgeT = d.edge === 'start' ? c.start : clipEnd(c);
        const s = nearestSnap(snapPoints(origin, new Set(withLinked(origin, [d.id]))), [edgeT + dt], Z());
        if (s) {
          dt += s.delta;
          snapped = s.at;
        }
      }
      setSnapAt(snapped);
      project.liveFromOrigin((p) => trimClip(p, d.id, d.edge, dt, d.ripple));
    } else if (d.kind === 'slip') {
      project.liveFromOrigin((p) => {
        const c = getClip(p, d.id)!;
        slipClip(p, d.id, -dt * c.speed);
      });
      const c = getClip(project.get(), d.id);
      if (c && c.type === 'video') {
        player.pause();
        time.set(Math.min(Math.max(time.get(), c.start), clipEnd(c) - 1 / project.get().fps));
      }
    }
  };

  const onUp = (e: PointerEvent) => {
    window.removeEventListener('pointermove', onMove);
    const d = drag.current;
    drag.current = null;
    setSnapAt(null);
    if (!d) return;
    if (d.kind === 'marquee') {
      setMarquee(null);
      if (Math.abs(d.x1 - d.x0) < 3 && Math.abs(d.y1 - d.y0) < 3) {
        if (!d.add) ui.patch({ selection: [] });
        player.pause();
        player.seek(Math.max(0, d.x0 / Z()));
      }
      return;
    }
    if (d.kind === 'scrub') return;
    project.commit();
    void e;
  };

  // ---- drag & drop from panels / OS ----
  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    const { y } = localXY(e);
    const r = rowAtY(y);
    setDropRow(r?.t.id ?? null);
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropRow(null);
    const { x, y } = localXY(e);
    let t = Math.max(0, x / zoom);
    const p = project.get();
    if (snap) {
      const s = nearestSnap(snapPoints(p, new Set()), [t], zoom);
      if (s) t = s.at;
    }
    t = Math.round(t * fps) / fps;
    const row = rowAtY(y);
    const dt = e.dataTransfer;
    const mediaId = dt.getData('application/x-webcut-media');
    const fx = dt.getData('application/x-webcut-effect');
    const tr = dt.getData('application/x-webcut-transition');
    const txt = dt.getData('application/x-webcut-text');
    const clipUnder = row && p.clips.find((c) => c.trackId === row.t.id && t >= c.start && t < clipEnd(c));
    if (mediaId) A.addMediaToTimeline(mediaId, t, row?.t.id);
    else if (fx && clipUnder) A.applyEffect(fx as any, [clipUnder.id]);
    else if (tr && clipUnder) {
      const where = t - clipUnder.start < clipUnder.duration / 2 ? 'in' : 'out';
      A.applyTransition(tr as any, where, 0.8, [clipUnder.id]);
    } else if (txt) {
      time.set(t);
      const preset = JSON.parse(txt);
      A.addText(preset.style, preset.props);
    } else if (dt.files.length) await A.importFiles(dt.files, { t, trackId: row?.t.id });
  };

  const fpsLocal = fps;
  return (
    <div className="timeline">
      <TimelineToolbar />
      <div className="tl-body">
        <div className="tl-heads" ref={heads}>
          <div className="tl-headspacer" style={{ position: 'sticky', top: 0, background: 'var(--bg1)', zIndex: 2 }}>
            <button className="btn sm ghost" title="Add video track" onClick={() => project.apply((p) => addTrack(p, 'video'))}>
              <Icon n="plus" s={12} />V
            </button>
            <button className="btn sm ghost" title="Add audio track" onClick={() => project.apply((p) => addTrack(p, 'audio'))}>
              <Icon n="plus" s={12} />A
            </button>
          </div>
          {tracks.map((t) => <TrackHead key={t.id} t={t} />)}
          <div style={{ height: 200 }} />
        </div>
        <div
          className="tl-scroll"
          ref={scroller}
          onScroll={onScroll}
          onWheel={onWheel}
          onPointerDown={onBgDown}
          onDragOver={onDragOver}
          onDragLeave={() => setDropRow(null)}
          onDrop={onDrop}
          style={{ cursor: tool === 'razor' ? 'crosshair' : undefined }}
        >
          <div style={{ width: contentW, height: totalH + 200, position: 'relative' }}>
            <div className="tl-ruler" style={{ width: contentW }}>
              <Ruler zoom={zoom} scrollX={scrollX} width={vw} fps={fpsLocal} />
              {inP !== undefined || outP !== undefined ? (
                <div className="inout" style={{ left: (inP ?? 0) * zoom, width: ((outP ?? duration) - (inP ?? 0)) * zoom }} />
              ) : null}
              {markers.map((m) => (
                <div
                  key={m.id}
                  className="marker"
                  style={{ left: m.t * zoom, background: m.color }}
                  title={`${m.name} (${fmtTC(m.t, fps)}) — double-click to rename, right-click to delete`}
                  onPointerDown={(e) => { e.stopPropagation(); player.pause(); player.seek(m.t); }}
                  onDoubleClick={() => {
                    const n = prompt('Marker name', m.name);
                    if (n !== null) project.apply((p) => (p.markers.find((x) => x.id === m.id)!.name = n));
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    project.apply((p) => (p.markers = p.markers.filter((x) => x.id !== m.id)));
                  }}
                />
              ))}
            </div>
            {rowsY.map(({ t, h }) => (
              <div
                key={t.id}
                className={`track-row ${t.locked ? 'locked' : ''} ${dropRow === t.id ? 'droptarget' : ''}`}
                style={{ ['--th' as any]: h + 'px', opacity: t.hidden || t.muted ? 0.55 : 1 }}
              >
                {clips.filter((c) => c.trackId === t.id).map((c) => (
                  <ClipView key={c.id} clip={c} zoom={zoom} selected={selSet.has(c.id)} h={h} onDown={onClipDown} />
                ))}
              </div>
            ))}
            {markers.map((m) => (
              <div key={m.id} style={{ position: 'absolute', left: m.t * zoom, top: RULER_H, bottom: 0, width: 1, background: m.color, opacity: 0.35, pointerEvents: 'none' }} />
            ))}
            <Playhead zoom={zoom} scroller={scroller} />
            {snapAt !== null && <div className="snapline" style={{ left: snapAt * zoom }} />}
            {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function TimelineToolbar() {
  const tool = useUI((s) => s.tool);
  const snap = useUI((s) => s.snap);
  const zoom = useUI((s) => s.zoom);
  const hasSel = useUI((s) => s.selection.length > 0);
  const tb = (n: string, title: string, onClick: () => void, on = false, disabled = false) => (
    <button className={`btn icon sm ${on ? 'on' : 'ghost'}`} title={title} onClick={onClick} disabled={disabled}>
      <Icon n={n} s={14} />
    </button>
  );
  return (
    <div className="tl-toolbar">
      {tb('cursor', 'Selection tool (V)', () => ui.patch({ tool: 'select' }), tool === 'select')}
      {tb('scissors', 'Razor tool (C) — click a clip to cut', () => ui.patch({ tool: 'razor' }), tool === 'razor')}
      {tb('slip', 'Slip tool (Y) — drag to change the source in-point', () => ui.patch({ tool: 'slip' }), tool === 'slip')}
      <div className="sep" />
      <button className="btn sm ghost" title="Split at playhead (S / Ctrl+K)" onClick={A.split}>
        <Icon n="scissors" s={13} /> Split
      </button>
      {tb('trash', 'Delete (Del)', () => A.del(false), false, !hasSel)}
      <button className="btn sm ghost" title="Ripple delete — remove and close the gap (Shift+Del)" onClick={() => A.del(true)} disabled={!hasSel}>
        Ripple Delete
      </button>
      <button className="btn sm ghost" title="Close gaps on selected (or all) tracks" onClick={A.closeGapsSelected}>
        Close Gaps
      </button>
      {tb('link', 'Link / unlink audio & video (Ctrl+L)', A.toggleLink, false, !hasSel)}
      {tb('copy', 'Duplicate (Ctrl+D)', A.duplicate, false, !hasSel)}
      <div className="sep" />
      {tb('magnet', 'Snapping (N)', () => ui.patch({ snap: !snap }), snap)}
      {tb('marker', 'Add marker (M)', A.addMarker)}
      {tb('inmark', 'Mark in (I)', () => A.setInOut('in'))}
      {tb('outmark', 'Mark out (O)', () => A.setInOut('out'))}
      <div className="spacer" />
      <span className="muted small">Alt-drag: no snap · Alt-trim: ripple</span>
      <div className="sep" />
      {tb('zoomout', 'Zoom out (-)', () => A.zoomBy(1 / 1.4))}
      <input type="range" min={0} max={1} step={0.001} style={{ width: 110, flex: 'none' }}
        value={Math.log(zoom) / Math.log(2000)}
        onChange={(e) => ui.patch({ zoom: Math.max(1, Math.pow(2000, +e.target.value)) })} />
      {tb('zoomin', 'Zoom in (+)', () => A.zoomBy(1.4))}
      {tb('fit', 'Zoom to fit (\\)', A.zoomToFit)}
    </div>
  );
}
