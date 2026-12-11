import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { chat, runCommand, stop, getKey, setKey, getMode, setMode, MODEL, OFFLINE_EXAMPLES, CLAUDE_EXAMPLES, type Mode } from '../ai/commands';
import { bridge } from '../ai/bridge';
import { local, LOCAL_MODELS, getLocalModel, setLocalModel, loadModel, isDownloaded, webgpuAvailable } from '../ai/local';
import { Icon } from './Icon';

const useChat = () => useSyncExternalStore(chat.subscribe, () => chat.items);
const useRunning = () => useSyncExternalStore(chat.subscribe, () => chat.running);
const useBridge = () => useSyncExternalStore(bridge.subscribe, () => bridge.status);
const useLocal = () => {
  useSyncExternalStore(local.subscribe, () => local.status + local.progress + local.text);
  return local;
};

const MODES: { id: Mode; label: string; badge: string }[] = [
  { id: 'desktop', label: 'Claude Desktop', badge: 'Claude Desktop' },
  { id: 'local', label: 'In-browser AI', badge: 'Local AI' },
  { id: 'claude', label: 'API key', badge: 'Claude API' },
  { id: 'offline', label: 'Basic', badge: 'Basic' },
];

const PLACEHOLDER: Record<Mode, string> = {
  desktop: 'Quick command (e.g. "split at 5s") — or type anything in Claude Desktop',
  local: 'Tell the in-browser AI what to edit… e.g. "add a title and make it warmer"',
  claude: 'Ask WebCut AI to edit… e.g. "cut the pauses and add a title"',
  offline: 'Type a command… e.g. "split at 5s", "slow motion"',
};

export function CommandBar() {
  const items = useChat();
  const running = useRunning();
  const bstatus = useBridge();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [mode, setModeS] = useState<Mode>(getMode());
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault();
        input.current?.focus();
        setOpen(true);
      }
    };
    const click = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) { setOpen(false); setSettings(false); } };
    window.addEventListener('keydown', k);
    window.addEventListener('pointerdown', click);
    return () => { window.removeEventListener('keydown', k); window.removeEventListener('pointerdown', click); };
  }, []);
  useEffect(() => { logRef.current?.scrollTo(0, 1e9); }, [items, open]);
  useEffect(() => { mode === 'desktop' ? bridge.start() : bridge.stop(); }, [mode]);

  const submit = (t = text) => {
    if (!t.trim() || running) return;
    setHist((h) => [t, ...h.filter((x) => x !== t)].slice(0, 50));
    setHi(-1);
    setText('');
    setOpen(true);
    runCommand(t, mode);
  };
  const chooseMode = (m: Mode) => { setMode(m); setModeS(m); };
  const examples = mode === 'offline' || mode === 'desktop' ? OFFLINE_EXAMPLES : CLAUDE_EXAMPLES;
  const badge = MODES.find((m) => m.id === mode)!.badge;

  return (
    <div className="cmdbar" ref={root}>
      <div className={'cmd-input' + (running ? ' running' : '')}>
        <Icon n="ai" s={14} />
        <input
          ref={input}
          value={text}
          placeholder={PLACEHOLDER[mode]}
          onFocus={() => setOpen(true)}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') submit();
            else if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
            else if (e.key === 'ArrowUp' && hist.length) { e.preventDefault(); const n = Math.min(hist.length - 1, hi + 1); setHi(n); setText(hist[n]); }
            else if (e.key === 'ArrowDown' && hi >= 0) { e.preventDefault(); const n = hi - 1; setHi(n); setText(n < 0 ? '' : hist[n]); }
          }}
        />
        <span className={'cmd-mode ' + mode} title="Change how commands are understood" onClick={() => { setSettings(true); setOpen(true); }}>
          {mode === 'desktop' && <i className={'dot ' + bstatus} />}
          {badge}
        </span>
        {running ? (
          <button className="btn icon ghost sm" title="Stop" onClick={stop}><Icon n="stop" s={12} /></button>
        ) : (
          <button className="btn icon ghost sm" title="Run (Enter)" onClick={() => submit()} disabled={!text.trim()}><Icon n="send" s={13} /></button>
        )}
      </div>
      {open && (
        <div className="cmd-pop">
          <div className="cmd-head">
            <b>Command editing</b>
            <span className="small muted">Runs immediately · one Ctrl+Z undoes a whole command</span>
            <div className="spacer" />
            <button className="btn ghost sm" onClick={() => chat.clear()} title="Clear the conversation">New chat</button>
            <button className={'btn icon ghost sm' + (settings ? ' on' : '')} onClick={() => setSettings(!settings)} title="AI settings"><Icon n="gear" s={14} /></button>
          </div>
          {settings && (
            <div className="cmd-settings">
              <div className="seg">
                {MODES.map((m) => (
                  <button key={m.id} className={mode === m.id ? 'on' : ''} onClick={() => chooseMode(m.id)}>{m.label}</button>
                ))}
              </div>
              {mode === 'desktop' && <DesktopSettings status={bstatus} />}
              {mode === 'local' && <LocalSettings />}
              {mode === 'claude' && <KeySettings onSaved={() => setSettings(false)} />}
              {mode === 'offline' && (
                <p className="small muted">The built-in parser understands common commands instantly, without any AI. Choose Claude Desktop or In-browser AI to use any instruction.</p>
              )}
            </div>
          )}
          <div className="cmd-log" ref={logRef}>
            {!items.length && (
              <div className="cmd-empty">
                <div className="small muted">Try:</div>
                {examples.map((x) => (
                  <button key={x} className="chip" onClick={() => submit(x)}>{x}</button>
                ))}
              </div>
            )}
            {items.map((it, i) => (
              <div key={i} className={'cmd-item ' + it.kind + (it.kind === 'step' && !it.ok ? ' bad' : '')}>
                {it.kind === 'step' && <Icon n={it.ok ? 'check' : 'x'} s={11} />}
                {it.text}
              </div>
            ))}
            {running && <LocalProgress />}
          </div>
        </div>
      )}
    </div>
  );
}

function DesktopSettings({ status }: { status: string }) {
  return (
    <div className="cmd-guide">
      <div className="row">
        <i className={'dot ' + status} />
        <b className="small">{status === 'connected' ? 'Connected to Claude Desktop' : 'Waiting for Claude Desktop…'}</b>
      </div>
      {status !== 'connected' && (
        <>
          <p className="small muted">Type your edits in the Claude Desktop app and they happen here live, using your Claude plan; no API key needed. One-time setup:</p>
          <ol className="small">
            <li>Install <a href="https://claude.ai/download" target="_blank" rel="noreferrer">Claude Desktop</a> and sign in.</li>
            <li><a href="./webcut-claude.mcpb" download>Download the WebCut helper</a>, then double-click the file (or drag it into Claude Desktop → Settings → Extensions) and click <b>Install</b>.</li>
            <li>Keep this tab open. If the browser asks to let this site connect to apps on your device, click <b>Allow</b>.</li>
            <li>In Claude Desktop, start a chat and type e.g. <i>"In WebCut, cut the first 3 seconds and add a title 'Day One'"</i>.</li>
          </ol>
        </>
      )}
      {status === 'connected' && <p className="small muted">Type your edits in Claude Desktop, e.g. <i>"In WebCut, put my photos side by side over the video and fade them in"</i>. Each reply's edits undo together with Ctrl+Z. Simple commands also work in the box above.</p>}
    </div>
  );
}

function LocalSettings() {
  const st = useLocal();
  const [model, setModel] = useState(getLocalModel());
  const [gpu, setGpu] = useState<boolean | null>(null);
  const [cached, setCached] = useState<boolean | null>(null);
  useEffect(() => { webgpuAvailable().then(setGpu); }, []);
  useEffect(() => { setCached(null); isDownloaded(model).then(setCached); }, [model, st.status]);
  const ready = st.status === 'ready' && st.model === model;
  return (
    <div className="cmd-guide">
      <p className="small muted">A free AI model runs inside this browser on your computer: private, no account or key, and it works offline once downloaded. It understands most everyday editing commands, but is less capable than Claude.</p>
      {gpu === false && <p className="small" style={{ color: 'var(--danger)' }}>This browser has no WebGPU. Use the latest Chrome or Edge, and turn on "Use graphics acceleration" in the browser settings.</p>}
      <label className="small">Model</label>
      <select value={model} onChange={(e) => { setModel(e.target.value); setLocalModel(e.target.value); }} disabled={st.status === 'loading'}>
        {LOCAL_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
      <div className="row">
        <button className="btn sm primary" disabled={st.status === 'loading' || ready || gpu === false} onClick={() => loadModel(model).catch(() => {})}>
          {ready ? 'Ready' : st.status === 'loading' ? 'Loading…' : cached ? 'Load model' : 'Download model'}
        </button>
        <span className="small muted">{cached ? 'Saved in this browser' : cached === false ? 'Not downloaded yet (it also downloads on your first command)' : ''}</span>
      </div>
      {st.status === 'loading' && <Progress />}
      {st.status === 'error' && <p className="small" style={{ color: 'var(--danger)' }}>{st.text}</p>}
    </div>
  );
}

function Progress() {
  const st = useLocal();
  return (
    <div>
      <div className="pbar"><b style={{ width: `${Math.round(st.progress * 100)}%` }} /></div>
      <div className="small muted" style={{ marginTop: 3 }}>{st.text.replace(/\[.*?\]\s*/, '').slice(0, 120)}</div>
    </div>
  );
}

function LocalProgress() {
  const st = useLocal();
  if (st.status === 'loading') return <div className="cmd-item info"><Progress /></div>;
  return <div className="cmd-item info"><span className="dots">Working</span></div>;
}

function KeySettings({ onSaved }: { onSaved: () => void }) {
  const [key, setKeyS] = useState(getKey());
  return (
    <>
      <label className="small">Anthropic API key</label>
      <div className="row">
        <input type="password" value={key} placeholder="sk-ant-…" onChange={(e) => setKeyS(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => { setKey(key); onSaved(); }}>Save</button>
        {getKey() && <button className="btn ghost sm" onClick={() => { setKey(''); setKeyS(''); }}>Remove</button>}
      </div>
      <p className="small muted">
        Uses Claude ({MODEL}) through the Anthropic API, billed to your Anthropic Console account. The key is stored only in this browser and sent only to
        api.anthropic.com. Each command sends a summary of your timeline (never the media itself).
      </p>
    </>
  );
}
