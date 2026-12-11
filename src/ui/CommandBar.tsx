import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { chat, runCommand, stop, getKey, setKey, getMode, setMode, MODEL, OFFLINE_EXAMPLES, CLAUDE_EXAMPLES, type Mode } from '../ai/commands';
import { Icon } from './Icon';

const useChat = () => useSyncExternalStore(chat.subscribe, () => chat.items);
const useRunning = () => useSyncExternalStore(chat.subscribe, () => chat.running);

export function CommandBar() {
  const items = useChat();
  const running = useRunning();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [mode, setModeS] = useState<Mode>(getMode());
  const [key, setKeyS] = useState(getKey());
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === '/' || e.key === 'j')) {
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

  const submit = (t = text) => {
    if (!t.trim() || running) return;
    setHist((h) => [t, ...h.filter((x) => x !== t)].slice(0, 50));
    setHi(-1);
    setText('');
    setOpen(true);
    runCommand(t, mode);
  };
  const chooseMode = (m: Mode) => { setMode(m); setModeS(m); };
  const examples = mode === 'claude' ? CLAUDE_EXAMPLES : OFFLINE_EXAMPLES;

  return (
    <div className="cmdbar" ref={root}>
      <div className={'cmd-input' + (running ? ' running' : '')}>
        <Icon n="ai" s={14} />
        <input
          ref={input}
          value={text}
          placeholder={mode === 'claude' ? 'Ask WebCut AI to edit… e.g. "cut the pauses and add a title"' : 'Type a command… e.g. "split at 5s", "slow motion"'}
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
        <span className={'cmd-mode ' + mode} title={mode === 'claude' ? `Commands go to Claude (${MODEL})` : 'Built-in offline parser'} onClick={() => { setSettings(true); setOpen(true); }}>
          {mode === 'claude' ? 'Claude' : 'Offline'}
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
                <button className={mode === 'claude' ? 'on' : ''} onClick={() => chooseMode('claude')}>Claude (any command)</button>
                <button className={mode === 'offline' ? 'on' : ''} onClick={() => chooseMode('offline')}>Offline (common commands)</button>
              </div>
              <label className="small">Anthropic API key</label>
              <div className="row">
                <input type="password" value={key} placeholder="sk-ant-…" onChange={(e) => setKeyS(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ flex: 1 }} />
                <button className="btn sm" onClick={() => { setKey(key); if (key) chooseMode('claude'); setSettings(false); }}>Save</button>
                {getKey() && <button className="btn ghost sm" onClick={() => { setKey(''); setKeyS(''); chooseMode('offline'); }}>Remove</button>}
              </div>
              <p className="small muted">
                The key is stored only in this browser (localStorage) and sent only to api.anthropic.com. Each command sends a summary of your timeline
                (clip names, timings and settings — never the media itself). Get a key at console.anthropic.com. Usage is billed to your Anthropic account.
              </p>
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
            {running && <div className="cmd-item info"><span className="dots">Working</span></div>}
          </div>
        </div>
      )}
    </div>
  );
}
