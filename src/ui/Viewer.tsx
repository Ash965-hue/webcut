import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { project, time, ui, useProject, useTime, useUI, toast } from '../model/store';
import { Engine } from '../engine/compositor';
import { player } from '../engine/player';
import { clipEnd, getClip, getMedia, projectDuration } from '../model/ops';
import { pv, setProp } from '../model/props';
import { renderText } from '../engine/text';
import { fmtTC, download } from '../model/util';
import { maskProvider } from '../ai/bgremove';
import { snapshotPNG } from '../engine/exporter';
import * as A from '../actions';
import { Icon } from './Icon';

let engineRef: Engine | null = null;
export const previewEngine = () => engineRef;

function usePlaying() {
  const [p, setP] = useState(player.playing);
  useEffect(() => player.onState(() => setP(player.playing)), []);
  return p;
}

function Meters() {
  const l = useRef<HTMLElement>(null), r = useRef<HTMLElement>(null);
  useEffect(() => {
    let raf = 0;
    const peak = [0, 0];
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const m = player.meters();
      [l, r].forEach((ref, i) => {
        peak[i] = Math.max(m[i], peak[i] * 0.92);
        const db = 20 * Math.log10(peak[i] + 1e-6);
        const h = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
        if (ref.current) ref.current.style.height = h + '%';
      });
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="row" style={{ gap: 2 }} title="Audio levels (L/R)">
      <div className="meter"><b ref={l} /></div>
      <div className="meter"><b ref={r} /></div>
    </div>
  );
}

function Scopes() {
  const wf = useRef<HTMLCanvasElement>(null), vs = useRef<HTMLCanvasElement>(null), hg = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let n = 0;
    const W = 192, H = 108;
    const draw = () => {
      if (n++ % 4 !== 0 || !engineRef) return;
      const px = engineRef.readSmall(W, H);
      // waveform (luma)
      const w = wf.current!.getContext('2d')!;
      const wi = w.createImageData(W, 100);
      const acc = new Uint16Array(W * 100);
      // histogram
      const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
      // vectorscope
      const v = vs.current!.getContext('2d')!;
      const vi = v.createImageData(100, 100);
      const vacc = new Uint16Array(100 * 100);
      for (let i = 0; i < W * H; i++) {
        const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
        const x = i % W;
        const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        acc[Math.min(99, Math.floor(99 - (L / 255) * 99)) * W + x]++;
        hist[0][r]++; hist[1][g]++; hist[2][b]++;
        const cb = -0.1687 * r - 0.3313 * g + 0.5 * b, cr = 0.5 * r - 0.4187 * g - 0.0813 * b;
        const vx = Math.round(50 + (cb / 128) * 48), vy = Math.round(50 - (cr / 128) * 48);
        if (vx >= 0 && vx < 100 && vy >= 0 && vy < 100) vacc[vy * 100 + vx]++;
      }
      for (let i = 0; i < acc.length; i++) {
        const a = Math.min(255, acc[i] * 40);
        wi.data[i * 4] = 120; wi.data[i * 4 + 1] = 255; wi.data[i * 4 + 2] = 160; wi.data[i * 4 + 3] = a;
      }
      w.clearRect(0, 0, W, 100);
      w.putImageData(wi, 0, 0);
      w.strokeStyle = 'rgba(255,255,255,.15)';
      for (const y of [0, 25, 50, 75, 99]) { w.beginPath(); w.moveTo(0, y + 0.5); w.lineTo(W, y + 0.5); w.stroke(); }
      for (let i = 0; i < vacc.length; i++) {
        const a = Math.min(255, vacc[i] * 30);
        vi.data[i * 4] = 255; vi.data[i * 4 + 1] = 230; vi.data[i * 4 + 2] = 120; vi.data[i * 4 + 3] = a;
      }
      v.clearRect(0, 0, 100, 100);
      v.strokeStyle = 'rgba(255,255,255,.2)';
      v.beginPath(); v.arc(50, 50, 48, 0, Math.PI * 2); v.moveTo(50, 2); v.lineTo(50, 98); v.moveTo(2, 50); v.lineTo(98, 50); v.stroke();
      v.putImageData(vi, 0, 0);
      const h = hg.current!.getContext('2d')!;
      h.clearRect(0, 0, 128, 100);
      const max = Math.max(...hist.map((a) => Math.max(...Array.from(a.slice(2, 254)))), 1);
      ['rgba(255,80,80,.7)', 'rgba(80,255,120,.6)', 'rgba(90,140,255,.7)'].forEach((col, ci) => {
        h.fillStyle = col;
        for (let i = 0; i < 128; i++) {
          const val = (hist[ci][i * 2] + hist[ci][i * 2 + 1]) / 2 / max;
          h.fillRect(i, 100 - val * 100, 1, val * 100);
        }
      });
    };
    player.afterRender = draw;
    player.requestRender();
    return () => {
      player.afterRender = null;
    };
  }, []);
  return (
    <div className="scopes">
      <canvas ref={wf} width={192} height={100} title="Luma waveform" />
      <canvas ref={vs} width={100} height={100} title="Vectorscope" />
      <canvas ref={hg} width={128} height={100} title="RGB histogram" />
    </div>
  );
}

/** On-canvas transform handles for the selected visual clip. */
function Gizmo({ disp }: { disp: { w: number; h: number } }) {
  const t = useTime();
  const sel = useUI((s) => s.selection);
  const p = useProject((p) => p);
  const c = sel.length === 1 ? getClip(p, sel[0]) : undefined;
  if (!c || c.type === 'audio' || c.type === 'adjustment' || t < c.start || t >= clipEnd(c)) return null;
  const lt = t - c.start;
  const k = disp.w / p.width;
  let lw = p.width, lh = p.height;
  if (c.type === 'video' || c.type === 'image') {
    const m = getMedia(p, c.mediaId);
    if (m?.width) {
      const s = Math.min(p.width / m.width, p.height / m.height);
      lw = m.width * s;
      lh = m.height * s;
    }
  } else if (c.type === 'text' && c.text) {
    const cv = renderText(c.text);
    lw = cv.width;
    lh = cv.height;
  }
  const sc = pv(c, 'scale', lt);
  const w = lw * sc * pv(c, 'scaleX', lt) * k, h = lh * sc * pv(c, 'scaleY', lt) * k;
  const cx = (p.width / 2 + pv(c, 'x', lt)) * k, cy = (p.height / 2 + pv(c, 'y', lt)) * k;
  const rot = pv(c, 'rotation', lt);

  const startDrag = (e: React.PointerEvent, mode: 'move' | 'scale') => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    const ox = pv(c, 'x', lt), oy = pv(c, 'y', lt), os = sc;
    const r0 = Math.hypot(x0 - (e.currentTarget.closest('.overlay') as HTMLElement).getBoundingClientRect().left - cx, y0 - (e.currentTarget.closest('.overlay') as HTMLElement).getBoundingClientRect().top - cy);
    project.begin();
    const move = (ev: PointerEvent) => {
      project.live((d) => {
        const cc = getClip(d, c.id)!;
        if (mode === 'move') {
          let nx = ox + (ev.clientX - x0) / k, ny = oy + (ev.clientY - y0) / k;
          if (!ev.altKey) {
            if (Math.abs(nx) < 12 / k) nx = 0;
            if (Math.abs(ny) < 12 / k) ny = 0;
          }
          setProp(cc, 'x', Math.round(nx), lt);
          setProp(cc, 'y', Math.round(ny), lt);
        } else {
          const ov = document.querySelector('.viewer-stage .overlay')!.getBoundingClientRect();
          const r = Math.hypot(ev.clientX - ov.left - cx, ev.clientY - ov.top - cy);
          setProp(cc, 'scale', Math.max(0.01, Math.round((os * r) / Math.max(1, r0) * 1000) / 1000), lt);
        }
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => {
      window.removeEventListener('pointermove', move);
      project.commit();
    }, { once: true });
  };
  return (
    <div
      className="handle-box"
      style={{ left: cx - w / 2, top: cy - h / 2, width: w, height: h, transform: `rotate(${rot}deg)` }}
      onPointerDown={(e) => startDrag(e, 'move')}
      title="Drag to move · drag corners to scale · Alt disables centre snapping"
    >
      {[[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => (
        <i key={`${x}${y}`} style={{ left: x ? 'calc(100% - 5px)' : -5, top: y ? 'calc(100% - 5px)' : -5, cursor: x === y ? 'nwse-resize' : 'nesw-resize' }} onPointerDown={(e) => startDrag(e, 'scale')} />
      ))}
    </div>
  );
}

function TimeDisplay() {
  const t = useTime();
  const fps = useProject((p) => p.fps);
  const d = useProject((p) => projectDuration(p));
  return (
    <>
      <span className="tc">{fmtTC(t, fps)}</span>
      <span className="tc dim">/ {fmtTC(d, fps)}</span>
    </>
  );
}

export function Viewer() {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [disp, setDisp] = useState({ w: 640, h: 360 });
  const pw = useProject((p) => p.width), ph = useProject((p) => p.height);
  const scale = useUI((s) => s.previewScale);
  const showSafe = useUI((s) => s.showSafe), showGrid = useUI((s) => s.showGrid), showScopes = useUI((s) => s.showScopes);
  const loop = useUI((s) => s.loop);
  const shuttle = useUI((s) => s.shuttle);
  const playing = usePlaying();

  useEffect(() => {
    try {
      const e = new Engine(canvas.current!);
      e.maskProvider = maskProvider;
      engineRef = e;
      player.attach(e);
      return () => {
        player.detach(e);
        e.dispose();
        engineRef = null;
      };
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }, []);

  useLayoutEffect(() => {
    const el = stage.current!;
    const fit = () => {
      const W = el.clientWidth - 24, H = el.clientHeight - 24;
      const a = pw / ph;
      let w = W, h = W / a;
      if (h > H) { h = H; w = H * a; }
      setDisp({ w: Math.max(10, Math.floor(w)), h: Math.max(10, Math.floor(h)) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pw, ph]);

  useEffect(() => {
    if (!engineRef) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.min(pw * scale, disp.w * dpr * 1.25);
    engineRef.setSize(w, (w * ph) / pw);
    player.requestRender();
  }, [disp, pw, ph, scale]);

  const snapshot = async () => {
    try {
      const b = await snapshotPNG(project.get(), time.get(), maskProvider);
      download(b, `frame-${fmtTC(time.get(), project.get().fps).replace(/:/g, '-')}.png`);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  return (
    <div className="viewer">
      <div className="viewer-stage" ref={stage} onDoubleClick={() => stage.current?.requestFullscreen?.()}>
        <canvas className="main" ref={canvas} style={{ width: disp.w, height: disp.h }} onPointerDown={() => ui.patch({ selection: [] })} />
        <div className={`overlay ${showSafe ? 'safe' : ''} ${showGrid ? 'grid' : ''}`} style={{ width: disp.w, height: disp.h }}>
          <Gizmo disp={disp} />
        </div>
        {showScopes && <Scopes />}
        {shuttle !== 0 && shuttle !== 1 && (
          <div style={{ position: 'absolute', left: 12, top: 10, background: 'rgba(0,0,0,.7)', padding: '2px 8px', borderRadius: 4 }}>
            {shuttle > 0 ? '▶▶' : '◀◀'} {Math.abs(shuttle)}×
          </div>
        )}
      </div>
      <div className="transport">
        <TimeDisplay />
        <div className="spacer" />
        <button className="btn icon ghost" title="Go to start (Home)" onClick={() => { player.pause(); player.seek(0); }}><Icon n="prev" /></button>
        <button className="btn icon ghost" title="Previous edit (↑)" onClick={() => A.jumpEdit(-1)}><Icon n="stepb" /></button>
        <button className="btn icon ghost" title="Previous frame (←)" onClick={() => player.step(-1)}><Icon n="stepb" s={12} /></button>
        <button className="btn icon primary" style={{ width: 40, height: 32, borderRadius: 16 }} title="Play/Pause (Space)" onClick={() => player.toggle()}>
          <Icon n={playing ? 'pause' : 'play'} s={18} />
        </button>
        <button className="btn icon ghost" title="Next frame (→)" onClick={() => player.step(1)}><Icon n="stepf" s={12} /></button>
        <button className="btn icon ghost" title="Next edit (↓)" onClick={() => A.jumpEdit(1)}><Icon n="stepf" /></button>
        <button className="btn icon ghost" title="Go to end (End)" onClick={() => { player.pause(); player.seek(projectDuration(project.get())); }}><Icon n="next" /></button>
        <button className={`btn icon ${loop ? 'on' : 'ghost'}`} title="Loop playback (in/out range if set)" onClick={() => ui.patch({ loop: !loop })}><Icon n="loop" /></button>
        <div className="spacer" />
        <button className={`btn icon sm ${showSafe ? 'on' : 'ghost'}`} title="Title/action safe guides" onClick={() => ui.patch({ showSafe: !showSafe })}><Icon n="safe" s={14} /></button>
        <button className={`btn icon sm ${showGrid ? 'on' : 'ghost'}`} title="Rule-of-thirds grid" onClick={() => ui.patch({ showGrid: !showGrid })}><Icon n="grid" s={14} /></button>
        <button className={`btn icon sm ${showScopes ? 'on' : 'ghost'}`} title="Video scopes (waveform, vectorscope, histogram)" onClick={() => ui.patch({ showScopes: !showScopes })}><Icon n="scope" s={14} /></button>
        <select value={scale} onChange={(e) => ui.patch({ previewScale: +e.target.value })} title="Preview resolution" style={{ height: 24 }}>
          <option value={1}>Full</option>
          <option value={0.5}>1/2</option>
          <option value={0.25}>1/4</option>
        </select>
        <button className="btn icon sm ghost" title="Export current frame as PNG" onClick={snapshot}><Icon n="camera" s={14} /></button>
        <button className="btn icon sm ghost" title="Fullscreen preview" onClick={() => stage.current?.requestFullscreen?.()}><Icon n="full" s={14} /></button>
        <Meters />
      </div>
    </div>
  );
}
