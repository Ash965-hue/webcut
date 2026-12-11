import { useRef, useState } from 'react';
import { project, toast, ui, useProject, useUI } from '../model/store';
import { projectDuration } from '../model/ops';
import { exportVideo, exportSupported } from '../engine/exporter';
import { renderMix, encodeWav } from '../engine/audio';
import { maskProvider } from '../ai/bgremove';
import { download, fmtTC, fmtBytes } from '../model/util';
import { player } from '../engine/player';
import * as A from '../actions';

export function ExportDialog() {
  const open = useUI((s) => s.exportOpen);
  const p = useProject((p) => p);
  const [format, setFormat] = useState<'mp4' | 'webm' | 'wav'>('mp4');
  const [res, setRes] = useState(1);
  const [fps, setFps] = useState(0);
  const [quality, setQuality] = useState<'low' | 'med' | 'high' | 'max'>('high');
  const [range, setRange] = useState<'all' | 'inout'>('all');
  const [audio, setAudio] = useState(true);
  const [prog, setProg] = useState<{ p: number; info: string } | null>(null);
  const [result, setResult] = useState<{ blob: Blob; name: string; secs: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  if (!open) return null;
  const dur = projectDuration(p);
  const hasIO = p.inPoint !== undefined || p.outPoint !== undefined;
  const from = range === 'inout' ? p.inPoint ?? 0 : 0;
  const to = range === 'inout' ? p.outPoint ?? dur : dur;
  const W = Math.round((p.width * res) / 2) * 2, H = Math.round((p.height * res) / 2) * 2;
  const rate = fps || p.fps;
  const bpp = { low: 0.05, med: 0.1, high: 0.16, max: 0.3 }[quality];
  const bitrate = Math.round(W * H * rate * bpp);
  const est = ((bitrate + 192000) / 8) * (to - from);
  const close = () => {
    if (prog) return;
    setResult(null);
    ui.patch({ exportOpen: false });
  };
  const safeName = p.name.replace(/[^\w\- ]+/g, '_') || 'export';

  const go = async () => {
    if (to - from <= 0) return toast('Nothing to export — the timeline is empty', 'error');
    player.pause();
    abort.current = new AbortController();
    setResult(null);
    const t0 = performance.now();
    try {
      let blob: Blob;
      if (format === 'wav') {
        setProg({ p: -1, info: 'Rendering audio…' });
        blob = encodeWav(await renderMix(p, from, to));
      } else {
        setProg({ p: 0, info: 'Starting…' });
        blob = await exportVideo(p, {
          format, width: W, height: H, fps: rate, bitrate, audioBitrate: 192000, from, to, includeAudio: audio,
          maskProvider: p.clips.some((c) => c.bgRemove) ? maskProvider : null,
          onProgress: (pp, info) => setProg({ p: pp, info }), signal: abort.current.signal,
        });
      }
      const name = `${safeName}.${format}`;
      setResult({ blob, name, secs: (performance.now() - t0) / 1000 });
      download(blob, name);
    } catch (e: any) {
      if (e?.name !== 'AbortError') toast('Export failed: ' + (e?.message || e), 'error');
      else toast('Export cancelled');
    } finally {
      setProg(null);
    }
  };

  return (
    <div className="modal-bg" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal">
        <div className="modal-h">Export<div className="spacer" /><button className="btn icon ghost" onClick={close} disabled={!!prog}>✕</button></div>
        <div className="modal-b">
          {!exportSupported() && format !== 'wav' && <div className="section" style={{ borderColor: 'var(--danger)' }}>Your browser lacks WebCodecs video encoding. Use a recent Chrome/Edge/Safari/Firefox, or export audio as WAV.</div>}
          <div className="field"><span>Format</span>
            <div className="seg">
              {(['mp4', 'webm', 'wav'] as const).map((f) => <button key={f} className={format === f ? 'on' : ''} onClick={() => setFormat(f)}>{f === 'mp4' ? 'MP4 (H.264)' : f === 'webm' ? 'WebM (VP9)' : 'Audio WAV'}</button>)}
            </div>
          </div>
          {format !== 'wav' && (
            <>
              <div className="field"><span>Resolution</span>
                <select value={res} onChange={(e) => setRes(+e.target.value)}>
                  {[2, 1, 0.75, 0.5, 0.25].map((r) => <option key={r} value={r}>{Math.round((p.width * r) / 2) * 2}×{Math.round((p.height * r) / 2) * 2}{r === 1 ? ' (project)' : r === 2 ? ' (upscale)' : ''}</option>)}
                </select>
              </div>
              <div className="field"><span>Frame rate</span>
                <select value={fps} onChange={(e) => setFps(+e.target.value)}>
                  <option value={0}>Project ({p.fps} fps)</option>
                  {[24, 25, 30, 50, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
                </select>
              </div>
              <div className="field"><span>Quality</span>
                <div className="seg">
                  {(['low', 'med', 'high', 'max'] as const).map((q) => <button key={q} className={quality === q ? 'on' : ''} onClick={() => setQuality(q)}>{q === 'med' ? 'Medium' : q[0].toUpperCase() + q.slice(1)}</button>)}
                </div>
              </div>
              <div className="field"><span>Audio</span><label className="row"><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} /> Include audio (AAC/Opus 192 kbps)</label></div>
            </>
          )}
          <div className="field"><span>Range</span>
            <select value={range} onChange={(e) => setRange(e.target.value as any)}>
              <option value="all">Entire timeline ({fmtTC(dur, p.fps)})</option>
              <option value="inout" disabled={!hasIO}>In → Out {hasIO ? `(${fmtTC(from, p.fps)} – ${fmtTC(to, p.fps)})` : '(set with I / O)'}</option>
            </select>
          </div>
          {format !== 'wav' && <div className="muted small">≈ {(bitrate / 1e6).toFixed(1)} Mbps · estimated size {fmtBytes(est)}</div>}
          {prog && (
            <div style={{ marginTop: 14 }}>
              <div className={`progress ${prog.p < 0 ? 'indet' : ''}`}><b style={{ width: `${Math.max(0, prog.p) * 100}%` }} /></div>
              <div className="small muted" style={{ marginTop: 6 }}>{prog.info}</div>
            </div>
          )}
          {result && (
            <div className="section" style={{ marginTop: 14, borderColor: 'var(--ok)' }}>
              ✅ Exported <b>{result.name}</b> ({fmtBytes(result.blob.size)}) in {result.secs.toFixed(1)}s.{' '}
              <a href="#" style={{ color: 'var(--accent2)' }} onClick={(e) => { e.preventDefault(); download(result.blob, result.name); }}>Download again</a>
            </div>
          )}
        </div>
        <div className="modal-f">
          {prog ? (
            <button className="btn danger" onClick={() => abort.current?.abort()}>Cancel</button>
          ) : (
            <>
              <button className="btn" onClick={close}>Close</button>
              <button className="btn primary" onClick={go} disabled={dur <= 0 || (format !== 'wav' && !exportSupported())}>Export</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'], ['J / K / L', 'Shuttle reverse / stop / forward'], ['← / →', 'Previous / next frame'], ['Shift + ← / →', 'Back / forward 1 second'],
  ['↑ / ↓', 'Previous / next edit point'], ['Home / End', 'Start / end of timeline'], ['S or Ctrl+K', 'Split at playhead'], ['Delete', 'Delete selected'],
  ['Shift + Delete', 'Ripple delete'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo'], ['Ctrl+C / X / V', 'Copy / cut / paste'], ['Ctrl+D', 'Duplicate'],
  ['Ctrl+A', 'Select all'], ['Ctrl+L', 'Link / unlink'], ['V / C / Y', 'Select / razor / slip tool'], ['N', 'Toggle snapping'],
  ['I / O', 'Mark in / out'], ['Alt+X', 'Clear in/out'], ['M', 'Add marker'], [', / .', 'Nudge clip left / right 1 frame'],
  ['+ / −', 'Zoom timeline'], ['\\', 'Zoom to fit'], ['Ctrl+Scroll', 'Zoom timeline at cursor'], ['Ctrl+I', 'Import media'],
  ['Ctrl+E', 'Export'], ['Ctrl+S', 'Save project file'], ['F', 'Fullscreen preview'], ['?', 'Show shortcuts'], ['Ctrl+/', 'Command bar (type edits in plain language)'],
];

export function ShortcutsDialog() {
  const open = useUI((s) => s.shortcutsOpen);
  if (!open) return null;
  return (
    <div className="modal-bg" onPointerDown={(e) => e.target === e.currentTarget && ui.patch({ shortcutsOpen: false })}>
      <div className="modal" style={{ width: 'min(720px, 94vw)' }}>
        <div className="modal-h">Keyboard shortcuts<div className="spacer" /><button className="btn icon ghost" onClick={() => ui.patch({ shortcutsOpen: false })}>✕</button></div>
        <div className="modal-b">
          <div className="shortcuts">{SHORTCUTS.map(([k, d]) => <div key={k}><span>{d}</span><kbd>{k}</kbd></div>)}</div>
          <p className="small muted">On macOS use ⌘ instead of Ctrl.</p>
        </div>
      </div>
    </div>
  );
}

export function BusyToast() {
  const busy = useUI((s) => s.busy);
  const t = useUI((s) => s.toast);
  return (
    <>
      {busy && (
        <div className="busy">
          <div className="small" style={{ marginBottom: 6 }}>{busy.label}</div>
          <div className={`progress ${busy.progress < 0 ? 'indet' : ''}`}><b style={{ width: `${Math.max(0, busy.progress) * 100}%` }} /></div>
        </div>
      )}
      {t && <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>}
    </>
  );
}

void A;
