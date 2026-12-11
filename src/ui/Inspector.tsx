import { useRef } from 'react';
import { project, time, ui, useProject, useTime, useUI, toast } from '../model/store';
import type { BlendMode, Clip, EffectType, Easing, Project, TextAnim, TransitionType, TextStyle } from '../model/types';
import { COLOR_KEYS, EFFECTS, LOOKS, PROPS, fxKey, hasKf, kfAt, propDef, pv, setProp, toggleKeyframe, clearKeyframes } from '../model/props';
import { clipEnd, getClip, linked, setSpeed } from '../model/ops';
import { builtinLut } from '../engine/lut';
import { player } from '../engine/player';
import { bgRemovalStatus, loadSegmenter } from '../ai/bgremove';
import { normalizeLoudness } from '../ai/analysis';
import * as A from '../actions';
import { Icon } from './Icon';
import { fmtTC } from '../model/util';

const live = (ids: string[], fn: (c: Clip, p: Project) => void) => A.updateClips(ids, fn, true);

/* ---------- property row with slider, number, keyframe toggle ---------- */
export function PropRow({ ids, k, label }: { ids: string[]; k: string; label?: string }) {
  const t = useTime();
  const clip = useProject((p) => getClip(p, ids[0]));
  if (!clip) return null;
  const d = propDef(k);
  const lt = t - clip.start;
  const v = pv(clip, k, lt);
  const disp = d.disp ?? 1;
  const animated = hasKf(clip, k);
  const onKf = !!kfAt(clip, k, lt);
  const set = (nv: number, liveMode: boolean) => {
    nv = Math.min(d.max, Math.max(d.min, nv));
    const f = (c: Clip) => setProp(c, k, nv, time.get() - c.start);
    liveMode ? live(ids, f) : A.updateClips(ids, f);
  };
  const scrub = (e: React.PointerEvent) => {
    const x0 = e.clientX, v0 = v;
    project.begin();
    const range = d.max - d.min;
    const mv = (ev: PointerEvent) => set(v0 + ((ev.clientX - x0) / 300) * Math.min(range, d.step * 400) * (ev.shiftKey ? 0.1 : 1), true);
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', () => { window.removeEventListener('pointermove', mv); project.commit(); }, { once: true });
  };
  return (
    <div className="prop">
      <label title={`${label ?? d.label} — drag to scrub, double-click to reset`} onPointerDown={scrub} onDoubleClick={() => set(d.def, false)}>
        {label ?? d.label}
      </label>
      <input type="range" min={d.min} max={d.max} step={d.step} value={v}
        onPointerDown={() => project.begin()} onPointerUp={() => project.commit()}
        onChange={(e) => set(+e.target.value, true)} />
      <input type="number" step={d.step * disp} value={Math.round(v * disp * 1000) / 1000}
        onChange={(e) => e.target.value !== '' && set(+e.target.value / disp, false)}
        onKeyDown={(e) => e.stopPropagation()} />
      {d.animatable ? (
        <button className={`kfbtn ${onKf ? 'on' : animated ? 'has' : ''}`} title={animated ? 'Add/remove keyframe here (right-click: clear animation)' : 'Enable keyframe animation'}
          onClick={() => A.updateClips(ids, (c) => toggleKeyframe(c, k, time.get() - c.start))}
          onContextMenu={(e) => { e.preventDefault(); A.updateClips(ids, (c) => clearKeyframes(c, k, time.get() - c.start)); }}>
          <Icon n="diamond" s={10} fill={onKf} />
        </button>
      ) : <span />}
    </div>
  );
}

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="section">
      <div className="section-h">{title}<div className="spacer" />{right}</div>
      {children}
    </div>
  );
}

function resetBtn(ids: string[], keys: string[]) {
  return (
    <button className="btn icon sm ghost" title="Reset section" onClick={() => A.updateClips(ids, (c) => keys.forEach((k) => { delete c.props[k]; delete c.kf[k]; }))}>
      <Icon n="reset" s={12} />
    </button>
  );
}

/* ---------- color wheel ---------- */
const U = [1, -0.5, -0.5], V = [0, Math.sqrt(3) / 2, -Math.sqrt(3) / 2];
function Wheel({ ids, prefix, label }: { ids: string[]; prefix: 'lift' | 'gamma' | 'gain'; label: string }) {
  const t = useTime();
  const clip = useProject((p) => getClip(p, ids[0]))!;
  const lt = t - clip.start;
  const off = ['R', 'G', 'B'].map((c) => pv(clip, prefix + c, lt));
  const mean = (off[0] + off[1] + off[2]) / 3;
  const ch = off.map((o) => o - mean);
  const x = (ch[0] * U[0] + ch[1] * U[1] + ch[2] * U[2]) / 1.5 / 0.3;
  const y = (ch[0] * V[0] + ch[1] * V[1] + ch[2] * V[2]) / 1.5 / 0.3;
  const ref = useRef<HTMLDivElement>(null);
  const apply = (cx: number, cy: number, m: number, liveMode: boolean) => {
    const vals = [0, 1, 2].map((i) => m + 0.3 * (cx * U[i] + cy * V[i]));
    const f = (c: Clip) => ['R', 'G', 'B'].forEach((ch, i) => setProp(c, prefix + ch, Math.round(vals[i] * 1000) / 1000, time.get() - c.start));
    liveMode ? live(ids, f) : A.updateClips(ids, f);
  };
  const down = (e: React.PointerEvent) => {
    project.begin();
    const mv = (ev: { clientX: number; clientY: number }) => {
      const r = ref.current!.getBoundingClientRect();
      let nx = ((ev.clientX - r.left) / r.width) * 2 - 1, ny = -(((ev.clientY - r.top) / r.height) * 2 - 1);
      const len = Math.hypot(nx, ny);
      if (len > 1) { nx /= len; ny /= len; }
      apply(nx, ny, mean, true);
    };
    mv(e);
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', () => { window.removeEventListener('pointermove', mv); project.commit(); }, { once: true });
  };
  return (
    <div>
      <div className="wheel" ref={ref} onPointerDown={down} onDoubleClick={() => apply(0, 0, 0, false)} title="Drag to tint · double-click to reset">
        <b style={{ left: `${50 + x * 50}%`, top: `${50 - y * 50}%` }} />
      </div>
      <span className="small muted">{label}</span>
      <input type="range" min={-0.5} max={0.5} step={0.005} value={mean} style={{ width: 80 }} title="Master level"
        onPointerDown={() => project.begin()} onPointerUp={() => project.commit()}
        onChange={(e) => apply(x, y, +e.target.value, true)} />
    </div>
  );
}

/* ---------- tabs ---------- */
function VideoTab({ ids, clip }: { ids: string[]; clip: Clip }) {
  const T = ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation'];
  const C = ['cropL', 'cropR', 'cropT', 'cropB'];
  return (
    <>
      <Section title="Transform" right={resetBtn(ids, T)}>
        {T.map((k) => <PropRow key={k} ids={ids} k={k} />)}
        <div className="row" style={{ marginTop: 4 }}>
          <button className="btn sm" onClick={() => A.updateClips(ids, (c) => { c.props.x = 0; c.props.y = 0; delete c.kf.x; delete c.kf.y; })}>Center</button>
          <button className="btn sm" onClick={() => fitFill(ids, 'fill')}>Fill frame</button>
          <button className="btn sm" onClick={() => fitFill(ids, 'fit')}>Fit</button>
        </div>
      </Section>
      <Section title="Opacity & Blending" right={resetBtn(ids, ['opacity'])}>
        <PropRow ids={ids} k="opacity" />
        <div className="prop">
          <label>Blend mode</label>
          <select style={{ gridColumn: 'span 3' }} value={clip.blend} onChange={(e) => A.updateClips(ids, (c) => (c.blend = e.target.value as BlendMode))}>
            {['normal', 'multiply', 'screen', 'overlay', 'softlight', 'add', 'darken', 'lighten', 'difference'].map((b) => <option key={b} value={b}>{b[0].toUpperCase() + b.slice(1)}</option>)}
          </select>
        </div>
      </Section>
      {clip.type !== 'text' && (
        <Section title="Crop" right={resetBtn(ids, C)}>
          {C.map((k) => <PropRow key={k} ids={ids} k={k} />)}
        </Section>
      )}
      <Section title="Quick animations">
        <div className="grid3">
          {[
            ['Ken Burns', () => kenBurns(ids)],
            ['Zoom in', () => quickAnim(ids, 'scale', 1, 1.25)],
            ['Zoom out', () => quickAnim(ids, 'scale', 1.25, 1)],
            ['Fade in', () => quickAnim(ids, 'opacity', 0, 1, 0.6)],
            ['Fade out', () => quickAnimOut(ids, 'opacity', 1, 0, 0.6)],
            ['Spin', () => quickAnim(ids, 'rotation', 0, 360)],
          ].map(([l, f]) => <button key={l as string} className="btn sm" onClick={f as () => void}>{l as string}</button>)}
        </div>
      </Section>
    </>
  );
}

function fitFill(ids: string[], mode: 'fit' | 'fill') {
  const p = project.get();
  A.updateClips(ids, (c) => {
    const m = p.media.find((x) => x.id === c.mediaId);
    if (!m?.width) return;
    const fit = Math.min(p.width / m.width, p.height / m.height);
    const fill = Math.max(p.width / m.width, p.height / m.height);
    delete c.kf.scale;
    c.props.scale = mode === 'fit' ? 1 : fill / fit;
  });
}

function quickAnim(ids: string[], k: string, a: number, b: number, dur?: number) {
  A.updateClips(ids, (c) => {
    c.kf[k] = [{ t: 0, v: a, e: 'easeInOut' }, { t: dur ?? c.duration, v: b, e: 'linear' }];
  });
}
function quickAnimOut(ids: string[], k: string, a: number, b: number, dur: number) {
  A.updateClips(ids, (c) => {
    c.kf[k] = [{ t: Math.max(0, c.duration - dur), v: a, e: 'easeInOut' }, { t: c.duration, v: b, e: 'linear' }];
  });
}
function kenBurns(ids: string[]) {
  A.updateClips(ids, (c) => {
    const d = c.duration;
    c.kf.scale = [{ t: 0, v: 1.05, e: 'easeInOut' }, { t: d, v: 1.3, e: 'linear' }];
    c.kf.x = [{ t: 0, v: -40, e: 'easeInOut' }, { t: d, v: 40, e: 'linear' }];
    c.kf.y = [{ t: 0, v: 20, e: 'easeInOut' }, { t: d, v: -20, e: 'linear' }];
  });
}

function ColorTab({ ids, clip }: { ids: string[]; clip: Clip }) {
  const luts = useProject((p) => p.luts);
  const builtins = ['filmic', 'bleach', 'crossProcess', 'kodachrome'] as const;
  const setLut = (id: string) => {
    if (id === '__import') return document.getElementById('lut-input')?.click();
    if (id.startsWith('builtin-')) {
      const kind = id.slice(8) as (typeof builtins)[number];
      project.apply((p) => {
        if (!p.luts.some((l) => l.id === id)) p.luts.push(builtinLut(kind));
        for (const cid of ids) getClip(p, cid)!.lutId = id;
      });
    } else A.updateClips(ids, (c) => (c.lutId = id || undefined));
  };
  return (
    <>
      {clip.type === 'solid' && (
        <Section title="Solid color">
          <div className="row"><input type="color" value={clip.solidColor} onChange={(e) => A.updateClips(ids, (c) => (c.solidColor = e.target.value))} /><span className="muted">{clip.solidColor}</span></div>
        </Section>
      )}
      <Section title="Looks">
        <div className="grid3">
          {LOOKS.map((l) => (
            <button key={l.name} className="btn sm" onClick={() => A.updateClips(ids, (c) => { COLOR_KEYS.forEach((k) => { delete c.props[k]; delete c.kf[k]; }); Object.assign(c.props, l.props); })}>{l.name}</button>
          ))}
        </div>
      </Section>
      <Section title="Basic correction" right={resetBtn(ids, ['exposure', 'contrast', 'highlights', 'shadows', 'saturation', 'vibrance', 'temperature', 'tint', 'hue'])}>
        {['exposure', 'contrast', 'highlights', 'shadows', 'saturation', 'vibrance', 'temperature', 'tint', 'hue'].map((k) => <PropRow key={k} ids={ids} k={k} />)}
      </Section>
      <Section title="Color wheels" right={resetBtn(ids, COLOR_KEYS.filter((k) => /^(lift|gamma|gain)/.test(k)))}>
        <div className="wheels">
          <Wheel ids={ids} prefix="lift" label="Shadows (Lift)" />
          <Wheel ids={ids} prefix="gamma" label="Midtones" />
          <Wheel ids={ids} prefix="gain" label="Highlights" />
        </div>
      </Section>
      <Section title="LUT (3D lookup table)">
        <select style={{ width: '100%', marginBottom: 6 }} value={clip.lutId ?? ''} onChange={(e) => setLut(e.target.value)}>
          <option value="">None</option>
          {luts.filter((l) => !l.id.startsWith('builtin-')).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          {builtins.map((b) => <option key={b} value={'builtin-' + b}>{builtinLut(b).name} (built-in)</option>)}
          <option value="__import">Import .cube file…</option>
        </select>
        {clip.lutId && <PropRow ids={ids} k="lutMix" />}
      </Section>
    </>
  );
}

function EffectsTab({ ids, clip }: { ids: string[]; clip: Clip }) {
  return (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        <select style={{ flex: 1 }} value="" onChange={(e) => e.target.value && A.applyEffect(e.target.value as EffectType, ids)}>
          <option value="">+ Add effect…</option>
          {(Object.keys(EFFECTS) as EffectType[]).filter((t) => !clip.effects.some((e) => e.type === t)).map((t) => <option key={t} value={t}>{EFFECTS[t].label}</option>)}
        </select>
      </div>
      {!clip.effects.length && <div className="empty">No effects yet. Add one above or drag from the Effects panel onto a clip.</div>}
      {clip.effects.map((ef) => (
        <div className="fx-item" key={ef.id}>
          <div className="row" style={{ marginBottom: 4 }}>
            <input type="checkbox" checked={ef.enabled} onChange={() => A.updateClips(ids, (c) => { const x = c.effects.find((e) => e.type === ef.type); if (x) x.enabled = !x.enabled; })} />
            <b style={{ flex: 1 }}>{EFFECTS[ef.type].label}</b>
            <button className="btn icon sm ghost" title="Remove" onClick={() => A.updateClips(ids, (c) => (c.effects = c.effects.filter((e) => e.type !== ef.type)))}><Icon n="x" s={12} /></button>
          </div>
          {EFFECTS[ef.type].params.map((p) => <PropRow key={p.key} ids={ids} k={fxKey(ef.type, p.key)} label={p.label} />)}
        </div>
      ))}
    </>
  );
}

function KeyingTab({ ids, clip }: { ids: string[]; clip: Clip }) {
  const on = (clip.props.chromaOn ?? 0) > 0.5;
  const pick = async () => {
    const ED = (window as any).EyeDropper;
    if (!ED) return toast('Eyedropper not supported in this browser — use the color picker');
    try {
      const r = await new ED().open();
      A.updateClips(ids, (c) => (c.chromaColor = r.sRGBHex));
    } catch {}
  };
  return (
    <>
      <Section title="Chroma key (green/blue screen)">
        <label className="row" style={{ marginBottom: 6 }}>
          <input type="checkbox" checked={on} onChange={() => A.updateClips(ids, (c) => (c.props.chromaOn = on ? 0 : 1))} /> Enable chroma key
        </label>
        <div className="row" style={{ marginBottom: 6 }}>
          <span className="muted" style={{ width: 86 }}>Key color</span>
          <input type="color" value={clip.chromaColor} onChange={(e) => A.updateClips(ids, (c) => (c.chromaColor = e.target.value))} />
          <button className="btn sm" onClick={pick}>Pick from screen</button>
          <button className="btn sm" onClick={() => A.updateClips(ids, (c) => (c.chromaColor = '#00ff00'))}>Green</button>
          <button className="btn sm" onClick={() => A.updateClips(ids, (c) => (c.chromaColor = '#0047bb'))}>Blue</button>
        </div>
        {['chromaSim', 'chromaSmooth', 'chromaSpill'].map((k) => <PropRow key={k} ids={ids} k={k} />)}
      </Section>
      {clip.type === 'video' && (
        <Section title="AI background removal">
          <p className="muted small" style={{ marginTop: 0 }}>Removes the background behind people without a green screen. Uses an on-device segmentation model (downloaded once, ~250 KB). Runs live in preview and in export.</p>
          <label className="row">
            <input type="checkbox" checked={clip.bgRemove} onChange={() => { if (!clip.bgRemove) loadSegmenter().then(() => player.requestRender()).catch((e) => toast('Could not load segmentation model: ' + e.message, 'error')); A.updateClips(ids, (c) => (c.bgRemove = !c.bgRemove)); }} /> Remove background
          </label>
          <div className="small muted" style={{ marginTop: 4 }}>Model status: {bgRemovalStatus()}</div>
        </Section>
      )}
    </>
  );
}

function SpeedTab({ ids, clip }: { ids: string[]; clip: Clip }) {
  const set = (s: number) => project.apply((p) => ids.forEach((id) => setSpeed(p, id, s)));
  return (
    <Section title="Speed & direction">
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="muted" style={{ width: 86 }}>Speed</span>
        <input type="number" step={0.05} min={0.1} max={16} value={clip.speed} style={{ width: 70 }} onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => { const v = +e.target.value; if (v >= 0.1 && v <= 16) set(v); }} />
        <span className="muted">× · duration {fmtTC(clip.duration, project.get().fps)}</span>
      </div>
      <div className="grid3" style={{ marginBottom: 8 }}>
        {[0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 8].map((s) => <button key={s} className={`btn sm ${clip.speed === s ? 'on' : ''}`} onClick={() => set(s)}>{s}×</button>)}
      </div>
      <label className="row" style={{ marginBottom: 8 }}>
        <input type="checkbox" checked={clip.reverse} onChange={() => A.updateClips([...ids, ...ids.flatMap((id) => linked(project.get(), getClip(project.get(), id)!).map((l) => l.id))], (c) => (c.reverse = !clip.reverse))} /> Reverse playback
      </label>
      {clip.type === 'video' && <button className="btn sm" onClick={A.freezeFrame}>Insert freeze frame at playhead</button>}
      <p className="small muted">Audio pitch follows speed. Changing speed keeps the in-point and changes the clip length.</p>
    </Section>
  );
}

const TRANSITIONS: TransitionType[] = ['fade', 'dissolve', 'wipeLeft', 'wipeRight', 'wipeUp', 'wipeDown', 'iris', 'clock', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'zoom', 'blur', 'spin'];
export const TRANSITION_LABEL: Record<TransitionType, string> = {
  fade: 'Cross Dissolve', dissolve: 'Pixel Dissolve', wipeLeft: 'Wipe →', wipeRight: 'Wipe ←', wipeUp: 'Wipe ↑', wipeDown: 'Wipe ↓',
  iris: 'Iris Round', clock: 'Clock Wipe', slideLeft: 'Slide ←', slideRight: 'Slide →', slideUp: 'Slide ↑', slideDown: 'Slide ↓',
  zoom: 'Zoom', blur: 'Blur Dissolve', spin: 'Spin',
};
export { TRANSITIONS };

function TransitionsTab({ ids, clip }: { ids: string[]; clip: Clip }) {
  const row = (which: 'transIn' | 'transOut', label: string) => {
    const tr = clip[which];
    return (
      <Section title={label}>
        <div className="row" style={{ marginBottom: 6 }}>
          <select style={{ flex: 1 }} value={tr?.type ?? ''} onChange={(e) => A.updateClips(ids, (c) => {
            const v = e.target.value as TransitionType;
            if (!v) delete c[which];
            else c[which] = { type: v, duration: c[which]?.duration ?? Math.min(0.8, c.duration / 2) };
          })}>
            <option value="">None</option>
            {TRANSITIONS.map((t) => <option key={t} value={t}>{TRANSITION_LABEL[t]}</option>)}
          </select>
        </div>
        {tr && (
          <div className="row">
            <span className="muted" style={{ width: 86 }}>Duration</span>
            <input type="range" min={0.1} max={Math.max(0.2, Math.min(5, clip.duration))} step={0.05} value={tr.duration}
              onPointerDown={() => project.begin()} onPointerUp={() => project.commit()}
              onChange={(e) => live(ids, (c) => { if (c[which]) c[which]!.duration = +e.target.value; })} />
            <span style={{ width: 40 }}>{tr.duration.toFixed(2)}s</span>
          </div>
        )}
      </Section>
    );
  };
  return (
    <>
      {row('transIn', 'Transition in')}
      {row('transOut', 'Transition out')}
      <p className="small muted">When two clips touch on the same track, the "in" transition of the second clip crossfades between them (both clips need a little extra media at the cut).</p>
    </>
  );
}

const FONTS = [
  'Inter, Helvetica, Arial, sans-serif', 'Georgia, serif', '"Times New Roman", serif', '"Courier New", monospace', 'Impact, sans-serif',
  '"Arial Black", sans-serif', 'Verdana, sans-serif', '"Trebuchet MS", sans-serif', '"Comic Sans MS", cursive', '"Brush Script MT", cursive', 'system-ui, sans-serif',
];
const ANIMS: TextAnim[] = ['none', 'fade', 'slideUp', 'slideDown', 'slideLeft', 'pop', 'typewriter', 'blurIn'];

function TextTab({ ids, clip }: { ids: string[]; clip: Clip }) {
  const s = clip.text!;
  const setS = (patch: Partial<TextStyle>, liveMode = false) => {
    const f = (c: Clip) => {
      if (!c.text) return;
      Object.assign(c.text, patch);
      if (patch.text !== undefined) c.name = patch.text.slice(0, 30);
    };
    liveMode ? live(ids, f) : A.updateClips(ids, f);
  };
  const num = (label: string, key: keyof TextStyle, min: number, max: number, step = 1) => (
    <div className="prop" style={{ gridTemplateColumns: '86px 1fr 58px' }}>
      <label>{label}</label>
      <input type="range" min={min} max={max} step={step} value={s[key] as number} onPointerDown={() => project.begin()} onPointerUp={() => project.commit()} onChange={(e) => setS({ [key]: +e.target.value } as any, true)} />
      <input type="number" value={s[key] as number} step={step} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => setS({ [key]: +e.target.value } as any)} />
    </div>
  );
  return (
    <>
      <Section title="Text">
        <textarea rows={3} value={s.text} onKeyDown={(e) => e.stopPropagation()} onFocus={() => project.begin()} onBlur={() => project.commit()} onChange={(e) => setS({ text: e.target.value }, true)} />
        <div className="row" style={{ marginTop: 6 }}>
          <select style={{ flex: 1 }} value={s.font} onChange={(e) => setS({ font: e.target.value })}>
            {FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f.split(',')[0].replace(/"/g, '')}</option>)}
          </select>
          <input type="color" value={s.color} onChange={(e) => setS({ color: e.target.value })} title="Text color" />
        </div>
        <div className="row" style={{ marginTop: 6 }}>
          <div className="seg">
            {(['left', 'center', 'right'] as const).map((a) => <button key={a} className={s.align === a ? 'on' : ''} onClick={() => setS({ align: a })}>{a[0].toUpperCase()}</button>)}
          </div>
          <div className="seg">
            <button className={s.weight >= 700 ? 'on' : ''} onClick={() => setS({ weight: s.weight >= 700 ? 400 : 800 })} style={{ fontWeight: 800 }}>B</button>
            <button className={s.italic ? 'on' : ''} onClick={() => setS({ italic: !s.italic })} style={{ fontStyle: 'italic' }}>I</button>
          </div>
        </div>
        <div style={{ marginTop: 8 }}>
          {num('Size', 'size', 8, 400)}
          {num('Weight', 'weight', 100, 900, 100)}
          {num('Letter spacing', 'letterSpacing', -10, 60, 0.5)}
          {num('Line height', 'lineHeight', 0.6, 3, 0.05)}
        </div>
      </Section>
      <Section title="Stroke & shadow">
        <div className="row" style={{ marginBottom: 4 }}><span className="muted" style={{ width: 86 }}>Stroke</span><input type="color" value={s.strokeColor} onChange={(e) => setS({ strokeColor: e.target.value })} /></div>
        {num('Stroke width', 'strokeWidth', 0, 30, 0.5)}
        <div className="row" style={{ marginBottom: 4 }}><span className="muted" style={{ width: 86 }}>Shadow</span><input type="color" value={s.shadowColor} onChange={(e) => setS({ shadowColor: e.target.value })} /></div>
        {num('Shadow blur', 'shadowBlur', 0, 80)}
        {num('Shadow offset', 'shadowOffset', -40, 40)}
      </Section>
      <Section title="Background box">
        <div className="row" style={{ marginBottom: 4 }}><span className="muted" style={{ width: 86 }}>Color</span><input type="color" value={s.bgColor} onChange={(e) => setS({ bgColor: e.target.value })} /></div>
        {num('Opacity', 'bgOpacity', 0, 1, 0.01)}
        {num('Padding', 'bgPadding', 0, 120)}
        {num('Corner radius', 'bgRadius', 0, 120)}
      </Section>
      <Section title="Animation">
        <div className="prop" style={{ gridTemplateColumns: '86px 1fr' }}><label>In</label>
          <select value={s.animIn} onChange={(e) => setS({ animIn: e.target.value as TextAnim })}>{ANIMS.map((a) => <option key={a}>{a}</option>)}</select></div>
        <div className="prop" style={{ gridTemplateColumns: '86px 1fr' }}><label>Out</label>
          <select value={s.animOut} onChange={(e) => setS({ animOut: e.target.value as TextAnim })}>{ANIMS.map((a) => <option key={a}>{a}</option>)}</select></div>
        {num('Duration', 'animDur', 0.05, 5, 0.05)}
      </Section>
    </>
  );
}

function AudioTab({ ids }: { ids: string[] }) {
  return (
    <>
      <Section title="Audio" right={resetBtn(ids, ['volume', 'pan'])}>
        <PropRow ids={ids} k="volume" />
        <PropRow ids={ids} k="pan" />
        <PropRow ids={ids} k="fadeIn" />
        <PropRow ids={ids} k="fadeOut" />
        <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
          <button className="btn sm" onClick={() => normalizeLoudness(ids, -16)}>Normalize loudness (−16 dB)</button>
          <button className="btn sm" onClick={() => A.updateClips(ids, (c) => { delete c.kf.volume; c.props.volume = (c.props.volume ?? 1) > 0 ? 0 : 1; })}>Mute / unmute clip</button>
        </div>
      </Section>
      <p className="small muted">Tip: add volume keyframes (◆) to duck music under dialogue. Track volume, mute and solo are in the timeline track headers.</p>
    </>
  );
}

function KeyframeBar({ clip }: { clip: Clip }) {
  const t = useTime();
  const lt = t - clip.start;
  const all = [...new Set(Object.values(clip.kf).flat().map((k) => Math.round(k.t * 1000) / 1000))].sort((a, b) => a - b);
  const here = Object.entries(clip.kf).map(([key, kfs]) => ({ key, k: kfs.find((k) => Math.abs(k.t - lt) < 1 / 120) })).filter((x) => x.k);
  if (!all.length) return null;
  const go = (dir: 1 | -1) => {
    const target = dir > 0 ? all.find((x) => x > lt + 1e-3) : [...all].reverse().find((x) => x < lt - 1e-3);
    if (target !== undefined) { player.pause(); player.seek(clip.start + target); }
  };
  return (
    <div className="row section" style={{ padding: '4px 8px' }}>
      <Icon n="diamond" s={10} /> <span className="small">{all.length} keyframe time{all.length > 1 ? 's' : ''}</span>
      <button className="btn icon sm ghost" title="Previous keyframe" onClick={() => go(-1)}><Icon n="stepb" s={12} /></button>
      <button className="btn icon sm ghost" title="Next keyframe" onClick={() => go(1)}><Icon n="stepf" s={12} /></button>
      <div className="spacer" />
      {here.length > 0 && (
        <select value={here[0].k!.e} title="Easing from this keyframe" onChange={(e) => A.updateClips([clip.id], (c) => here.forEach(({ key }) => { const k = c.kf[key]?.find((k) => Math.abs(k.t - lt) < 1 / 120); if (k) k.e = e.target.value as Easing; }))}>
          {['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'].map((x) => <option key={x}>{x}</option>)}
        </select>
      )}
    </div>
  );
}

function ProjectSettings() {
  const p = useProject((p) => p);
  const presets: [string, number, number][] = [
    ['1080p 16:9', 1920, 1080], ['4K 16:9', 3840, 2160], ['720p 16:9', 1280, 720], ['Vertical 9:16 (Reels/TikTok/Shorts)', 1080, 1920],
    ['Square 1:1', 1080, 1080], ['Portrait 4:5', 1080, 1350], ['Cinema 2.39:1', 2048, 858], ['Classic 4:3', 1440, 1080],
  ];
  const cur = presets.find((x) => x[1] === p.width && x[2] === p.height);
  return (
    <div className="panel-body">
      <h4>Project</h4>
      <div className="field"><span>Name</span><input type="text" value={p.name} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => project.apply((d) => (d.name = e.target.value))} /></div>
      <div className="field"><span>Format</span>
        <select value={cur ? cur[0] : 'custom'} onChange={(e) => { const x = presets.find((x) => x[0] === e.target.value); if (x) project.apply((d) => { d.width = x[1]; d.height = x[2]; }); }}>
          {presets.map((x) => <option key={x[0]} value={x[0]}>{x[0]} — {x[1]}×{x[2]}</option>)}
          {!cur && <option value="custom">Custom — {p.width}×{p.height}</option>}
        </select>
      </div>
      <div className="field"><span>Resolution</span>
        <div className="row">
          <input type="number" value={p.width} style={{ width: 80 }} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => +e.target.value >= 16 && project.apply((d) => (d.width = Math.round(+e.target.value)))} />×
          <input type="number" value={p.height} style={{ width: 80 }} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => +e.target.value >= 16 && project.apply((d) => (d.height = Math.round(+e.target.value)))} />
        </div>
      </div>
      <div className="field"><span>Frame rate</span>
        <select value={p.fps} onChange={(e) => project.apply((d) => (d.fps = +e.target.value))}>
          {[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
        </select>
      </div>
      <div className="field"><span>Background</span><input type="color" value={p.bg} onChange={(e) => project.apply((d) => (d.bg = e.target.value))} /></div>
      <h4>Summary</h4>
      <div className="muted" style={{ lineHeight: 1.8 }}>
        {p.clips.length} clips · {p.tracks.length} tracks · {p.media.length} media files · {p.markers.length} markers
      </div>
      <h4>Tips</h4>
      <div className="muted small" style={{ lineHeight: 1.7 }}>
        Select a clip to edit its properties. Press <kbd>?</kbd> for keyboard shortcuts. Everything autosaves in your browser; use <b>Save</b> to download a portable <code>.webcut</code> project file.
      </div>
    </div>
  );
}

export function Inspector() {
  const selection = useUI((s) => s.selection);
  const tab = useUI((s) => s.inspectorTab);
  const clip = useProject((p) => (selection.length ? getClip(p, selection[0]) : undefined));
  const linkedAudio = useProject((p) => (clip && clip.type === 'video' ? linked(p, clip).find((l) => l.type === 'audio')?.id : undefined));
  if (!clip) return <ProjectSettings />;
  const sameType = project.get().clips.filter((c) => selection.includes(c.id) && c.type === clip.type).map((c) => c.id);
  const ids = sameType.length ? sameType : [clip.id];
  const visual = clip.type !== 'audio';
  const tabs: [string, string][] = [];
  if (clip.type === 'text') tabs.push(['text', 'Text']);
  if (visual) tabs.push(['video', 'Video']);
  if (visual) tabs.push(['color', 'Color']);
  if (visual) tabs.push(['effects', 'Effects']);
  if (clip.type === 'video' || clip.type === 'image') tabs.push(['keying', 'Keying']);
  if (clip.type === 'audio' || linkedAudio) tabs.push(['audio', 'Audio']);
  if (clip.type === 'video' || clip.type === 'audio') tabs.push(['speed', 'Speed']);
  if (visual) tabs.push(['trans', 'Transitions']);
  const active = tabs.find((t) => t[0] === tab)?.[0] ?? tabs[0][0];
  const audioIds = clip.type === 'audio' ? ids : linkedAudio ? [linkedAudio] : [];
  return (
    <>
      <div style={{ padding: '8px 10px 0' }}>
        <div className="row">
          <b style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selection.length > 1 ? `${selection.length} clips selected` : clip.name}</b>
          <span className="pill">{clip.type}</span>
        </div>
        <div className="small muted" style={{ marginTop: 2 }}>{fmtTC(clip.start, project.get().fps)} → {fmtTC(clipEnd(clip), project.get().fps)}</div>
      </div>
      <div className="tabs">
        {tabs.map(([k, l]) => <div key={k} className={`tab ${active === k ? 'on' : ''}`} onClick={() => ui.patch({ inspectorTab: k })}>{l}</div>)}
      </div>
      <div className="panel-body">
        <KeyframeBar clip={clip} />
        {active === 'text' && <TextTab ids={ids} clip={clip} />}
        {active === 'video' && <VideoTab ids={ids} clip={clip} />}
        {active === 'color' && <ColorTab ids={ids} clip={clip} />}
        {active === 'effects' && <EffectsTab ids={ids} clip={clip} />}
        {active === 'keying' && <KeyingTab ids={ids} clip={clip} />}
        {active === 'audio' && <AudioTab ids={audioIds} />}
        {active === 'speed' && <SpeedTab ids={ids} clip={clip} />}
        {active === 'trans' && <TransitionsTab ids={ids} clip={clip} />}
      </div>
    </>
  );
}

void PROPS;
