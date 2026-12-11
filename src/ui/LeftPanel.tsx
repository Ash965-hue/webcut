import { useEffect, useRef, useState } from 'react';
import { project, time, toast, ui, useProject, useUI, type LeftTab } from '../model/store';
import type { EffectType, MediaItem, TextStyle } from '../model/types';
import { EFFECTS } from '../model/props';
import { runtime, onRuntimeChange } from '../media/library';
import { getClip } from '../model/ops';
import { fmtTime, fmtBytes } from '../model/util';
import * as A from '../actions';
import { Icon } from './Icon';
import { TRANSITIONS, TRANSITION_LABEL } from './Inspector';
import { removeSilences, detectScenes, normalizeLoudness, beatMarkers } from '../ai/analysis';
import { autoCaptions } from '../ai/captions';
import { loadSegmenter } from '../ai/bgremove';

function MediaCard({ m }: { m: MediaItem }) {
  const [, setV] = useState(0);
  useEffect(() => onRuntimeChange(() => setV((x) => x + 1)), []);
  const rt = runtime.get(m.id);
  const thumb = rt?.thumbs[Math.min(rt.thumbs.length - 1, Math.floor(rt.thumbs.length / 3))]?.url;
  return (
    <div
      className="media-item"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-webcut-media', m.id);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDoubleClick={() => A.addMediaToTimeline(m.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        if (confirm(`Remove "${m.name}" from the project?`)) A.removeMedia(m.id);
      }}
      title={`${m.name}\n${m.width ? `${m.width}×${m.height} · ` : ''}${fmtBytes(m.size)}\nDouble-click or drag to timeline · right-click to remove`}
    >
      <div className="thumb" style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}>
        {!thumb && <Icon n={m.kind === 'audio' ? 'music' : m.kind === 'image' ? 'image' : 'film'} s={26} />}
        <span className="kind">{m.kind}</span>
        {m.kind !== 'image' && <span className="badge">{fmtTime(m.duration)}</span>}
        <button className="btn icon sm add primary" title="Add at playhead" onClick={(e) => { e.stopPropagation(); A.addMediaToTimeline(m.id); }}>
          <Icon n="plus" s={12} />
        </button>
        {rt?.status === 'loading' && <div className="spin small">Processing…</div>}
        {rt?.status === 'error' && <div className="spin small" style={{ color: 'var(--danger)' }}>Error</div>}
      </div>
      <div className="meta"><div className="name">{m.name}</div></div>
    </div>
  );
}

function MediaTab() {
  const media = useProject((p) => p.media);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'video' | 'audio' | 'image'>('all');
  const list = media.filter((m) => (filter === 'all' || m.kind === filter) && m.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="panel-body">
      <div className="dropzone" onClick={() => document.getElementById('file-input')?.click()}>
        <Icon n="upload" s={22} />
        <div style={{ marginTop: 6, fontWeight: 600 }}>Import media</div>
        <div className="small muted">Click or drop video, audio, images, .srt, .cube or .webcut files</div>
      </div>
      <div className="row" style={{ marginBottom: 8 }}>
        <input type="text" placeholder="Search media…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ flex: 1 }} />
        <select value={filter} onChange={(e) => setFilter(e.target.value as any)}>
          <option value="all">All</option><option value="video">Video</option><option value="audio">Audio</option><option value="image">Images</option>
        </select>
      </div>
      {list.length ? (
        <div className="media-grid">{list.map((m) => <MediaCard key={m.id} m={m} />)}</div>
      ) : (
        <div className="empty">{media.length ? 'No matches' : 'Your media library is empty.\nImport files to get started.'}</div>
      )}
    </div>
  );
}

const TEXT_PRESETS: { name: string; style: Partial<TextStyle>; props?: Record<string, number>; preview: React.CSSProperties }[] = [
  { name: 'Title', style: { text: 'Big Title', size: 140, weight: 900 }, preview: { fontWeight: 900, fontSize: 20 } },
  { name: 'Subtitle', style: { text: 'Subtitle text', size: 60, weight: 500, animIn: 'fade' }, preview: { fontSize: 13 } },
  { name: 'Lower Third', style: { text: 'Jane Doe\nDirector of Photography', size: 46, weight: 700, align: 'left', bgOpacity: 0.75, bgColor: '#6d5cff', bgPadding: 22, bgRadius: 6, animIn: 'slideLeft', animOut: 'fade', shadowBlur: 0, shadowOffset: 0 }, props: { x: -560, y: 340 }, preview: { fontSize: 11, background: '#6d5cff', padding: '3px 6px', textAlign: 'left' } },
  { name: 'Caption', style: { text: 'Caption text', size: 54, weight: 700, bgOpacity: 0.6, bgColor: '#000000', bgPadding: 16, bgRadius: 10, shadowBlur: 0, shadowOffset: 0, animIn: 'none', animOut: 'none' }, props: { y: 400 }, preview: { fontSize: 12, background: 'rgba(0,0,0,.7)', padding: '2px 6px' } },
  { name: 'Outline', style: { text: 'OUTLINE', size: 130, weight: 900, color: '#ffffff', strokeColor: '#000000', strokeWidth: 8, shadowBlur: 0, shadowOffset: 0, animIn: 'pop' }, preview: { fontWeight: 900, fontSize: 18, WebkitTextStroke: '1px #000' } },
  { name: 'Neon', style: { text: 'NEON', size: 130, weight: 800, color: '#ffffff', shadowColor: '#ff2bd6', shadowBlur: 40, shadowOffset: 0, animIn: 'blurIn' }, preview: { fontWeight: 800, fontSize: 18, textShadow: '0 0 8px #ff2bd6' } },
  { name: 'Typewriter', style: { text: 'Once upon a time…', size: 70, weight: 400, font: '"Courier New", monospace', animIn: 'typewriter', animDur: 1.5, shadowBlur: 0, shadowOffset: 0 }, preview: { fontFamily: 'Courier New, monospace', fontSize: 12 } },
  { name: 'Cinematic', style: { text: 'C H A P T E R  O N E', size: 64, weight: 300, letterSpacing: 12, font: 'Georgia, serif', animIn: 'fade', animDur: 1.2, animOut: 'fade' }, preview: { fontFamily: 'Georgia, serif', letterSpacing: 3, fontSize: 11 } },
  { name: 'Social Pop', style: { text: 'WAIT FOR IT', size: 110, weight: 900, color: '#ffe600', strokeColor: '#000', strokeWidth: 10, animIn: 'pop', shadowBlur: 0, shadowOffset: 6 }, preview: { fontWeight: 900, fontSize: 16, color: '#ffe600', WebkitTextStroke: '1px #000' } },
  { name: 'Quote', style: { text: '“Make it simple,\nbut significant.”', size: 72, weight: 400, italic: true, font: 'Georgia, serif', animIn: 'slideUp' }, preview: { fontStyle: 'italic', fontFamily: 'Georgia, serif', fontSize: 12 } },
];

function TextTabPanel() {
  return (
    <div className="panel-body">
      <h4>Text presets</h4>
      <div className="grid2">
        {TEXT_PRESETS.map((t) => (
          <div key={t.name} className="text-preset" draggable
            onDragStart={(e) => e.dataTransfer.setData('application/x-webcut-text', JSON.stringify({ style: t.style, props: t.props ?? {} }))}
            onClick={() => A.addText(t.style, t.props)} title={`Add "${t.name}" at playhead (or drag to timeline)`}>
            <span style={{ color: '#fff', whiteSpace: 'nowrap', ...t.preview }}>{t.name}</span>
          </div>
        ))}
      </div>
      <h4>Subtitles</h4>
      <div className="col">
        <button className="btn" onClick={() => document.getElementById('file-input')?.click()}>Import .srt / .vtt subtitles</button>
        <div className="row">
          <button className="btn" style={{ flex: 1 }} onClick={() => A.exportSubtitles('srt')}>Export .srt</button>
          <button className="btn" style={{ flex: 1 }} onClick={() => A.exportSubtitles('vtt')}>Export .vtt</button>
        </div>
        <button className="btn" onClick={() => ui.patch({ leftTab: 'ai' })}><Icon n="ai" s={14} /> Auto-generate captions with AI</button>
      </div>
    </div>
  );
}

function EffectsPanel() {
  return (
    <div className="panel-body">
      <h4>Video effects</h4>
      <p className="small muted" style={{ marginTop: -4 }}>Click to apply to selected clips, or drag onto a clip.</p>
      <div className="card-grid">
        {(Object.keys(EFFECTS) as EffectType[]).map((t) => (
          <div key={t} className="card" draggable onDragStart={(e) => e.dataTransfer.setData('application/x-webcut-effect', t)} onClick={() => A.applyEffect(t)}>
            <div className="ic">{EFFECTS[t].icon}</div>
            <div className="lb">{EFFECTS[t].label}</div>
          </div>
        ))}
      </div>
      <h4>Adjustment & generators</h4>
      <div className="card-grid">
        <div className="card" onClick={() => A.addGenerator('adjustment')}><div className="ic"><Icon n="layers" s={20} /></div><div className="lb">Adjustment Layer</div></div>
        <div className="card" onClick={() => A.addGenerator('solid', '#111827')}><div className="ic"><Icon n="shapes" s={20} /></div><div className="lb">Color Matte</div></div>
      </div>
      <p className="small muted">Adjustment layers apply their color grade and effects to every track below them.</p>
    </div>
  );
}

function TransitionsPanel() {
  const [dur, setDur] = useState(0.8);
  return (
    <div className="panel-body">
      <h4>Transitions</h4>
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="muted">Duration</span>
        <input type="range" min={0.1} max={3} step={0.05} value={dur} onChange={(e) => setDur(+e.target.value)} />
        <span style={{ width: 36 }}>{dur.toFixed(2)}s</span>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>Click: apply as <b>in</b> transition on selected clips. Shift-click: <b>out</b>. Alt-click: both. Or drag onto the start/end of a clip.</p>
      <div className="card-grid">
        {TRANSITIONS.map((t) => (
          <div key={t} className="card" draggable onDragStart={(e) => e.dataTransfer.setData('application/x-webcut-transition', t)}
            onClick={(e) => A.applyTransition(t, e.altKey ? 'both' : e.shiftKey ? 'out' : 'in', dur)}>
            <div className="ic"><Icon n="trans" s={20} /></div>
            <div className="lb">{TRANSITION_LABEL[t]}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function RecordPanel() {
  const [rec, setRec] = useState<null | { kind: string; mr: MediaRecorder; start: number }>(null);
  const [el, setEl] = useState(0);
  const chunks = useRef<Blob[]>([]);
  useEffect(() => {
    if (!rec) return;
    const i = setInterval(() => setEl((Date.now() - rec.start) / 1000), 200);
    return () => clearInterval(i);
  }, [rec]);
  const start = async (kind: 'voice' | 'screen' | 'camera') => {
    try {
      let stream: MediaStream;
      if (kind === 'voice') stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      else if (kind === 'camera') stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1920, height: 1080 }, audio: true });
      else stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
      const mime = kind === 'voice' ? (MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '') : MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus') ? 'video/webm;codecs=vp9,opus' : 'video/webm';
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      mr.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      const at = time.get();
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const type = kind === 'voice' ? 'audio/webm' : 'video/webm';
        const name = `${kind === 'voice' ? 'Voiceover' : kind === 'camera' ? 'Camera' : 'Screen'} ${new Date().toLocaleTimeString()}.webm`;
        const f = new File(chunks.current, name, { type });
        await A.importFiles([f], { t: at });
        setRec(null);
      };
      stream.getVideoTracks()[0]?.addEventListener('ended', () => mr.state !== 'inactive' && mr.stop());
      mr.start(250);
      setRec({ kind, mr, start: Date.now() });
    } catch (e: any) {
      toast('Recording failed: ' + (e.message || e), 'error');
    }
  };
  return (
    <div className="panel-body">
      <h4>Record</h4>
      {rec ? (
        <div className="section" style={{ textAlign: 'center' }}>
          <div style={{ color: 'var(--danger)', fontSize: 16, fontWeight: 700 }}>● REC {fmtTime(el)}</div>
          <button className="btn primary" style={{ marginTop: 8 }} onClick={() => rec.mr.stop()}>Stop & add to timeline</button>
        </div>
      ) : (
        <div className="col">
          <button className="btn" onClick={() => start('voice')}><Icon n="mic" s={14} /> Record voiceover</button>
          <button className="btn" onClick={() => start('camera')}><Icon n="camera" s={14} /> Record webcam</button>
          <button className="btn" onClick={() => start('screen')}><Icon n="screen" s={14} /> Record screen</button>
        </div>
      )}
      <p className="small muted">Recordings are placed at the playhead and added to your media library.</p>
      <h4>Audio export</h4>
      <button className="btn" onClick={() => ui.patch({ exportOpen: true })}>Export audio mix (WAV)…</button>
    </div>
  );
}

function AIPanel() {
  const sel = useUI((s) => s.selection);
  const clip = useProject((p) => (sel.length ? getClip(p, sel[0]) : undefined));
  const [thr, setThr] = useState(-40), [minDur, setMinDur] = useState(0.6), [pad, setPad] = useState(0.12);
  const [sens, setSens] = useState(0.5);
  const [model, setModel] = useState('onnx-community/whisper-base');
  const [lang, setLang] = useState('auto');
  const [task, setTask] = useState<'transcribe' | 'translate'>('transcribe');
  const [words, setWords] = useState(6);
  const need = (kinds: string[]) => {
    if (!clip || !kinds.includes(clip.type)) {
      toast(`Select a ${kinds.join(' or ')} clip first`);
      return false;
    }
    return true;
  };
  const run = async (fn: () => Promise<unknown> | unknown) => {
    try {
      await fn();
    } catch (e: any) {
      ui.patch({ busy: null });
      toast(e?.message || String(e), 'error');
    }
  };
  return (
    <div className="panel-body">
      <div className="small muted" style={{ marginBottom: 8 }}>
        Selected: <b style={{ color: 'var(--fg)' }}>{clip ? clip.name : 'nothing'}</b>
      </div>
      <div className="ai-card">
        <h5><Icon n="text" s={14} /> Auto captions</h5>
        <p>Transcribes speech with Whisper running locally in your browser (WebGPU if available). The model downloads once and is cached.</p>
        <div className="field"><span>Model</span>
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="onnx-community/whisper-tiny">Tiny (fast, ~40 MB)</option>
            <option value="onnx-community/whisper-base">Base (balanced, ~80 MB)</option>
            <option value="onnx-community/whisper-small">Small (accurate, ~250 MB)</option>
            <option value="onnx-community/whisper-tiny.en">Tiny English-only</option>
            <option value="onnx-community/whisper-base.en">Base English-only</option>
          </select>
        </div>
        <div className="field"><span>Language</span>
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {[['auto', 'Auto-detect'], ['english', 'English'], ['spanish', 'Spanish'], ['french', 'French'], ['german', 'German'], ['italian', 'Italian'], ['portuguese', 'Portuguese'], ['hindi', 'Hindi'], ['japanese', 'Japanese'], ['korean', 'Korean'], ['chinese', 'Chinese'], ['russian', 'Russian'], ['arabic', 'Arabic'], ['dutch', 'Dutch'], ['turkish', 'Turkish']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="field"><span>Task</span>
          <select value={task} onChange={(e) => setTask(e.target.value as any)}><option value="transcribe">Transcribe</option><option value="translate">Translate to English</option></select>
        </div>
        <div className="field"><span>Words per caption</span><input type="number" min={1} max={20} value={words} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => setWords(Math.max(1, +e.target.value))} /></div>
        <button className="btn primary block" onClick={() => need(['video', 'audio']) && run(() => autoCaptions(clip!.id, { model, language: lang, task, maxWords: words }))}>Generate captions</button>
      </div>

      <div className="ai-card">
        <h5><Icon n="scissors" s={14} /> Remove silences (jump cuts)</h5>
        <p>Detects pauses in speech and ripple-deletes them automatically.</p>
        <div className="field"><span>Threshold {thr} dB</span><input type="range" min={-70} max={-15} value={thr} onChange={(e) => setThr(+e.target.value)} /></div>
        <div className="field"><span>Min silence {minDur}s</span><input type="range" min={0.2} max={3} step={0.1} value={minDur} onChange={(e) => setMinDur(+e.target.value)} /></div>
        <div className="field"><span>Padding {pad}s</span><input type="range" min={0} max={0.5} step={0.02} value={pad} onChange={(e) => setPad(+e.target.value)} /></div>
        <button className="btn primary block" onClick={() => need(['video', 'audio']) && run(() => removeSilences(clip!.id, thr, minDur, pad))}>Remove silences</button>
      </div>

      <div className="ai-card">
        <h5><Icon n="film" s={14} /> Scene detection</h5>
        <p>Finds hard cuts inside a video and splits the clip at each scene change.</p>
        <div className="field"><span>Sensitivity</span><input type="range" min={0} max={1} step={0.05} value={sens} onChange={(e) => setSens(+e.target.value)} /></div>
        <button className="btn primary block" onClick={() => need(['video']) && run(async () => { const n = await detectScenes(clip!.id, sens); toast(n ? `Split into ${n + 1} scenes` : 'No scene changes found', n ? 'ok' : 'info'); })}>Detect & split scenes</button>
      </div>

      <div className="ai-card">
        <h5><Icon n="wand" s={14} /> Background removal</h5>
        <p>Cuts people out of their background without a green screen, live in preview and export.</p>
        <button className="btn primary block" onClick={() => need(['video']) && run(async () => {
          ui.patch({ busy: { label: 'Loading segmentation model…', progress: -1 } });
          await loadSegmenter().finally(() => ui.patch({ busy: null }));
          A.updateClips([clip!.id], (c) => (c.bgRemove = !c.bgRemove));
          toast(getClip(project.get(), clip!.id)?.bgRemove ? 'Background removal on' : 'Background removal off', 'ok');
        })}>{clip?.bgRemove ? 'Turn off background removal' : 'Remove background'}</button>
      </div>

      <div className="ai-card">
        <h5><Icon n="vol" s={14} /> Audio tools</h5>
        <p>Even out loudness across clips and drop markers on the beat for music-synced edits.</p>
        <div className="col">
          <button className="btn block" onClick={() => need(['video', 'audio']) && run(() => normalizeLoudness(sel, -16))}>Normalize loudness (−16 dB)</button>
          <button className="btn block" onClick={() => need(['video', 'audio']) && run(() => beatMarkers(clip!.id, 0.5))}>Detect beats → markers</button>
        </div>
      </div>
    </div>
  );
}

const TABS: [LeftTab, string, string][] = [
  ['media', 'Media', 'folder'],
  ['text', 'Text', 'text'],
  ['effects', 'Effects', 'fx'],
  ['transitions', 'Transitions', 'trans'],
  ['audio', 'Record', 'mic'],
  ['ai', 'AI', 'ai'],
];

export function LeftPanel() {
  const tab = useUI((s) => s.leftTab);
  return (
    <>
      <div className="tabs">
        {TABS.map(([k, l, ic]) => (
          <div key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => ui.patch({ leftTab: k })} title={l}>
            <Icon n={ic} s={13} /> {l}
          </div>
        ))}
      </div>
      {tab === 'media' && <MediaTab />}
      {tab === 'text' && <TextTabPanel />}
      {tab === 'effects' && <EffectsPanel />}
      {tab === 'transitions' && <TransitionsPanel />}
      {tab === 'audio' && <RecordPanel />}
      {tab === 'ai' && <AIPanel />}
    </>
  );
}
