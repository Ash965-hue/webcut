import { project, time, ui } from '../model/store';
import { projectDuration } from '../model/ops';
import { audioContext } from '../media/library';
import { Engine } from './compositor';
import { scheduleMix, stopNodes, type ScheduledNodes } from './audio';

class Player {
  engine: Engine | null = null;
  playing = false;
  rate = 1;
  private t0 = 0; // timeline time at start
  private c0 = 0; // clock time at start
  private scheduled: ScheduledNodes | null = null;
  private dirty = true;
  private raf = 0;
  master!: GainNode;
  analysers: AnalyserNode[] = [];
  private listeners = new Set<() => void>();
  afterRender: (() => void) | null = null;

  constructor() {
    project.subscribe(() => {
      this.dirty = true;
      if (this.playing && this.rate === 1) this.reschedule();
    });
    time.subscribe(() => (this.dirty = true));
  }

  private initAudio() {
    if (this.master) return;
    const ctx = audioContext();
    this.master = ctx.createGain();
    const split = ctx.createChannelSplitter(2);
    this.master.connect(ctx.destination);
    this.master.connect(split);
    this.analysers = [0, 1].map((i) => {
      const a = ctx.createAnalyser();
      a.fftSize = 1024;
      split.connect(a, i);
      return a;
    });
  }

  onState(l: () => void) {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }
  private emit() {
    this.listeners.forEach((l) => l());
  }

  attach(engine: Engine) {
    this.engine = engine;
    engine.onNeedsRedraw = () => (this.dirty = true);
    this.dirty = true;
    if (!this.raf) this.loop();
  }

  detach(engine: Engine) {
    if (this.engine === engine) this.engine = null;
  }

  requestRender() {
    this.dirty = true;
  }

  private clock() {
    return this.rate === 1 ? audioContext().currentTime : performance.now() / 1000;
  }

  now() {
    if (!this.playing) return time.get();
    return this.t0 + (this.clock() - this.c0) * this.rate;
  }

  private reschedule() {
    stopNodes(this.scheduled);
    this.scheduled = null;
    if (!this.playing || this.rate !== 1) return;
    const t = this.now();
    const ctx = audioContext();
    this.t0 = t;
    this.c0 = ctx.currentTime + 0.03;
    this.scheduled = scheduleMix(ctx, this.master, project.get(), t, this.c0);
  }

  play(rate = 1) {
    this.initAudio();
    const ctx = audioContext();
    if (ctx.state === 'suspended') ctx.resume();
    let t = time.get();
    const p = project.get();
    const end = p.outPoint ?? projectDuration(p);
    if (rate > 0 && t >= end - 1 / p.fps) t = p.inPoint ?? 0;
    this.playing = true;
    this.rate = rate;
    this.t0 = t;
    this.c0 = this.clock();
    if (rate === 1) this.reschedule();
    ui.patch({ shuttle: rate });
    this.emit();
  }

  pause() {
    if (!this.playing) return;
    const t = this.now();
    this.playing = false;
    stopNodes(this.scheduled);
    this.scheduled = null;
    const fps = project.get().fps;
    time.set(Math.max(0, Math.round(t * fps) / fps));
    ui.patch({ shuttle: 0 });
    this.emit();
  }

  toggle() {
    this.playing ? this.pause() : this.play();
  }

  seek(t: number) {
    t = Math.max(0, t);
    if (this.playing) {
      this.t0 = t;
      this.c0 = this.clock();
      time.set(t);
      this.reschedule();
    } else time.set(t);
  }

  step(frames: number) {
    this.pause();
    const fps = project.get().fps;
    const f = Math.round(time.get() * fps) + frames;
    this.seek(Math.max(0, f / fps));
  }

  /** J/K/L shuttle */
  shuttle(dir: -1 | 0 | 1) {
    if (dir === 0) return this.pause();
    const speeds = [1, 2, 4, 8];
    let r = this.playing ? this.rate : 0;
    if (Math.sign(r) === dir) {
      const i = speeds.indexOf(Math.abs(r));
      r = dir * speeds[Math.min(speeds.length - 1, i + 1)];
    } else r = dir;
    if (this.playing) this.pause();
    this.play(r);
  }

  meters(): [number, number] {
    if (!this.analysers.length || !this.playing) return [0, 0];
    const buf = new Float32Array(1024);
    return this.analysers.map((a) => {
      a.getFloatTimeDomainData(buf);
      let m = 0;
      for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]));
      return m;
    }) as [number, number];
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const p = project.get();
    if (this.playing) {
      let t = this.now();
      const start = p.inPoint ?? 0;
      const end = p.outPoint ?? projectDuration(p);
      if (this.rate > 0 && t >= end) {
        if (ui.get().loop && end > start) {
          this.seek(start);
          t = start;
        } else {
          this.pause();
          time.set(end);
          t = end;
        }
      } else if (this.rate < 0 && t <= 0) {
        this.pause();
        time.set(0);
        t = 0;
      } else time.set(t);
      this.dirty = true;
    }
    if (this.engine && this.dirty) {
      this.dirty = false;
      const t = this.playing ? this.now() : time.get();
      try {
        this.engine.syncVideos(p, t, this.playing && this.rate === 1);
        this.engine.render(p, t);
        this.afterRender?.();
      } catch (e) {
        console.error(e);
      }
    }
  };
}

export const player = new Player();
