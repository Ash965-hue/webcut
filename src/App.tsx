import { useEffect, useRef, useState } from 'react';
import { project, time, ui, useProject, useUI, toast } from './model/store';
import { player } from './engine/player';
import { projectDuration } from './model/ops';
import * as A from './actions';
import { Timeline } from './ui/Timeline';
import { Viewer } from './ui/Viewer';
import { Inspector } from './ui/Inspector';
import { LeftPanel } from './ui/LeftPanel';
import { ExportDialog, ShortcutsDialog, BusyToast } from './ui/Dialogs';
import { ContextMenuHost } from './ui/ContextMenu';
import { Icon } from './ui/Icon';
import { CommandBar } from './ui/CommandBar';
import { parseCube } from './engine/lut';

function useHistoryState() {
  const [, setV] = useState(0);
  useEffect(() => project.subscribe(() => setV((x) => x + 1)), []);
  return { canUndo: project.canUndo, canRedo: project.canRedo };
}

function TopBar() {
  const name = useProject((p) => p.name);
  const { canUndo, canRedo } = useHistoryState();
  return (
    <div className="topbar">
      <div className="logo"><i><Icon n="play" s={12} /></i>WebCut</div>
      <input className="projname" value={name} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => project.apply((p) => (p.name = e.target.value))} title="Project name" />
      <div className="sep" />
      <button className="btn ghost sm" onClick={A.newProjectAction} title="New project"><Icon n="file" s={14} /> New</button>
      <button className="btn ghost sm" onClick={() => document.getElementById('file-input')?.click()} title="Import media or open a .webcut project (Ctrl+I)"><Icon n="folder" s={14} /> Open / Import</button>
      <button className="btn ghost sm" onClick={A.saveBundle} title="Download project with media as a .webcut file (Ctrl+S)"><Icon n="save" s={14} /> Save</button>
      <div className="sep" />
      <button className="btn icon ghost" disabled={!canUndo} onClick={() => project.undo()} title="Undo (Ctrl+Z)"><Icon n="undo" /></button>
      <button className="btn icon ghost" disabled={!canRedo} onClick={() => project.redo()} title="Redo (Ctrl+Shift+Z)"><Icon n="redo" /></button>
      <div className="spacer" />
      <CommandBar />
      <div className="spacer" />
      <span className="small muted">Autosaved locally</span>
      <button className="btn icon ghost" onClick={() => ui.patch({ shortcutsOpen: true })} title="Keyboard shortcuts (?)"><Icon n="keyboard" /></button>
      <button className="btn icon ghost" onClick={() => ui.patch({ selection: [] })} title="Project settings"><Icon n="gear" /></button>
      <button className="btn primary" onClick={() => ui.patch({ exportOpen: true })} title="Export (Ctrl+E)"><Icon n="download" s={14} /> Export</button>
    </div>
  );
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  return t && (t.tagName === 'INPUT' && !['range', 'checkbox', 'color'].includes((t as HTMLInputElement).type) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

function useShortcuts() {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      if (ui.get().exportOpen) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key;
      const fps = project.get().fps;
      const handled = () => e.preventDefault();
      if (mod) {
        switch (k.toLowerCase()) {
          case 'z': e.shiftKey ? project.redo() : project.undo(); return handled();
          case 'y': project.redo(); return handled();
          case 'c': A.copy(); return handled();
          case 'x': A.cut(); return handled();
          case 'v': A.paste(); return handled();
          case 'd': A.duplicate(); return handled();
          case 'a': A.selectAll(); return handled();
          case 'k': A.split(); return handled();
          case 'l': A.toggleLink(); return handled();
          case 'e': ui.patch({ exportOpen: true }); return handled();
          case 'i': document.getElementById('file-input')?.click(); return handled();
          case 's': A.saveBundle(); return handled();
          case '=': case '+': A.zoomBy(1.4); return handled();
          case '-': A.zoomBy(1 / 1.4); return handled();
        }
        return;
      }
      if (e.altKey && k.toLowerCase() === 'x') { A.setInOut('clear'); return handled(); }
      switch (k) {
        case ' ': player.toggle(); return handled();
        case 'j': case 'J': player.shuttle(-1); return handled();
        case 'k': case 'K': player.shuttle(0); return handled();
        case 'l': case 'L': player.shuttle(1); return handled();
        case 'ArrowLeft': e.shiftKey ? (player.pause(), player.seek(Math.max(0, time.get() - 1))) : player.step(-1); return handled();
        case 'ArrowRight': e.shiftKey ? (player.pause(), player.seek(time.get() + 1)) : player.step(1); return handled();
        case 'ArrowUp': A.jumpEdit(-1); return handled();
        case 'ArrowDown': A.jumpEdit(1); return handled();
        case 'Home': player.pause(); player.seek(0); return handled();
        case 'End': player.pause(); player.seek(projectDuration(project.get())); return handled();
        case 's': case 'S': A.split(); return handled();
        case 'Delete': case 'Backspace': A.del(e.shiftKey); return handled();
        case 'v': case 'V': ui.patch({ tool: 'select' }); return handled();
        case 'c': case 'C': ui.patch({ tool: 'razor' }); return handled();
        case 'y': case 'Y': ui.patch({ tool: 'slip' }); return handled();
        case 'n': case 'N': ui.patch({ snap: !ui.get().snap }); toast(`Snapping ${ui.get().snap ? 'on' : 'off'}`); return handled();
        case 'i': case 'I': A.setInOut('in'); return handled();
        case 'o': case 'O': A.setInOut('out'); return handled();
        case 'm': case 'M': A.addMarker(); return handled();
        case ',': A.nudge(-1); return handled();
        case '.': A.nudge(1); return handled();
        case '=': case '+': A.zoomBy(1.4); return handled();
        case '-': A.zoomBy(1 / 1.4); return handled();
        case '\\': A.zoomToFit(); return handled();
        case 'f': case 'F': (document.querySelector('.viewer-stage') as HTMLElement)?.requestFullscreen?.(); return handled();
        case '?': ui.patch({ shortcutsOpen: true }); return handled();
        case 'Escape': ui.patch({ selection: [], shortcutsOpen: false }); return;
      }
      void fps;
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);
}

function useSplitter(varName: string, axis: 'x' | 'y', invert = false, min = 160, max = 900) {
  return (e: React.PointerEvent) => {
    const root = document.documentElement;
    const start = axis === 'x' ? e.clientX : e.clientY;
    const el = (e.currentTarget as HTMLElement).parentElement!;
    const cur = parseFloat(getComputedStyle(root).getPropertyValue(varName)) || 0;
    const isPct = getComputedStyle(root).getPropertyValue(varName).trim().endsWith('%');
    const base = isPct ? (cur / 100) * el.clientHeight : cur;
    const mv = (ev: PointerEvent) => {
      const d = ((axis === 'x' ? ev.clientX : ev.clientY) - start) * (invert ? -1 : 1);
      root.style.setProperty(varName, Math.min(max, Math.max(min, base + d)) + 'px');
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true });
  };
}

export default function App() {
  useShortcuts();
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const vSplit = useSplitter('--top-h', 'y', false, 200, window.innerHeight - 160);
  const lSplit = useSplitter('--left-w', 'x', false, 220, 640);
  const rSplit = useSplitter('--right-w', 'x', true, 260, 640);

  return (
    <div
      className="app"
      onDragEnter={(e) => { if (e.dataTransfer.types.includes('Files')) { depth.current++; setDragging(true); } }}
      onDragLeave={() => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false); }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setDragging(false);
        if (e.dataTransfer.files.length) A.importFiles(e.dataTransfer.files);
      }}
      onContextMenu={(e) => { if (!(e.target as HTMLElement).closest('input,textarea')) e.preventDefault(); }}
    >
      <TopBar />
      <div className="main">
        <div className="upper">
          <div className="panel" style={{ position: 'relative' }}>
            <LeftPanel />
            <div onPointerDown={lSplit} style={{ position: 'absolute', right: -3, top: 0, bottom: 0, width: 6, cursor: 'col-resize', zIndex: 5 }} />
          </div>
          <Viewer />
          <div className="panel right" style={{ position: 'relative' }}>
            <div onPointerDown={rSplit} style={{ position: 'absolute', left: -3, top: 0, bottom: 0, width: 6, cursor: 'col-resize', zIndex: 5 }} />
            <Inspector />
          </div>
        </div>
        <div className="hsplit" onPointerDown={vSplit} />
        <Timeline />
      </div>
      <input id="file-input" type="file" multiple hidden accept="video/*,audio/*,image/*,.srt,.vtt,.cube,.webcut,.mkv,.mov"
        onChange={(e) => { if (e.target.files?.length) A.importFiles(e.target.files); e.target.value = ''; }} />
      <input id="lut-input" type="file" hidden accept=".cube"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            const lut = parseCube(await f.text(), f.name);
            project.apply((p) => {
              p.luts.push(lut);
              for (const id of ui.get().selection) { const c = p.clips.find((c) => c.id === id); if (c && c.type !== 'audio') c.lutId = lut.id; }
            });
            toast(`LUT "${lut.name}" applied`, 'ok');
          } catch (err: any) { toast(err.message, 'error'); }
        }} />
      <ExportDialog />
      <ShortcutsDialog />
      <BusyToast />
      <ContextMenuHost />
      {dragging && <div className="dropveil">Drop files to import</div>}
    </div>
  );
}
