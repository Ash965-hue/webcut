import type { TextStyle } from '../model/types';

const cache = new Map<string, HTMLCanvasElement>();

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Render text to a tightly sized canvas. `chars` limits visible characters (typewriter). */
export function renderText(s: TextStyle, chars = Infinity): HTMLCanvasElement {
  const text = chars === Infinity ? s.text : s.text.slice(0, Math.max(0, Math.floor(chars)));
  const key = JSON.stringify(s) + '|' + text.length + '|' + (chars === Infinity);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const font = `${s.italic ? 'italic ' : ''}${s.weight} ${s.size}px ${s.font}`;
  ctx.font = font;
  (ctx as any).letterSpacing = `${s.letterSpacing}px`;
  // layout uses the full text so the box doesn't jump during typewriter animations
  const allLines = s.text.split('\n');
  const lines = text.split('\n');
  const lh = s.size * s.lineHeight;
  const widths = allLines.map((l) => ctx.measureText(l || ' ').width);
  const maxW = Math.max(1, ...widths);
  const pad = s.bgOpacity > 0 ? s.bgPadding : 0;
  const glow = Math.max(s.strokeWidth, s.shadowBlur + Math.abs(s.shadowOffset)) + 4;
  const W = Math.ceil(maxW + pad * 2 + glow * 2);
  const H = Math.ceil(lh * allLines.length + pad * 2 + glow * 2);
  c.width = Math.max(2, W);
  c.height = Math.max(2, H);
  ctx.font = font;
  (ctx as any).letterSpacing = `${s.letterSpacing}px`;
  ctx.textBaseline = 'middle';
  if (s.bgOpacity > 0) {
    ctx.globalAlpha = s.bgOpacity;
    ctx.fillStyle = s.bgColor;
    roundRect(ctx, glow, glow, W - glow * 2, H - glow * 2, s.bgRadius);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  const x0 = glow + pad;
  lines.forEach((line, i) => {
    const lw = widths[i] ?? 0;
    const x = s.align === 'left' ? x0 : s.align === 'right' ? x0 + maxW - lw : x0 + (maxW - lw) / 2;
    const y = glow + pad + lh * i + lh / 2;
    ctx.textAlign = 'left';
    if (s.shadowBlur > 0 || s.shadowOffset !== 0) {
      ctx.shadowColor = s.shadowColor;
      ctx.shadowBlur = s.shadowBlur;
      ctx.shadowOffsetX = s.shadowOffset;
      ctx.shadowOffsetY = s.shadowOffset;
    }
    if (s.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = s.strokeWidth * 2;
      ctx.strokeStyle = s.strokeColor;
      ctx.strokeText(line, x, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = s.color;
    ctx.fillText(line, x, y);
    ctx.shadowColor = 'transparent';
  });
  cache.set(key, c);
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return c;
}

/** Animation modifiers for text in/out presets. */
export function textAnim(s: TextStyle, lt: number, dur: number) {
  const r = { alpha: 1, dx: 0, dy: 0, scale: 1, blur: 0, chars: Infinity as number };
  const d = Math.max(0.01, Math.min(s.animDur, dur / 2));
  const apply = (anim: string, p: number) => {
    // p: 0 = hidden, 1 = fully shown
    const e = 1 - Math.pow(1 - p, 3);
    switch (anim) {
      case 'fade': r.alpha *= p; break;
      case 'slideUp': r.alpha *= p; r.dy += (1 - e) * s.size * 1.2; break;
      case 'slideDown': r.alpha *= p; r.dy -= (1 - e) * s.size * 1.2; break;
      case 'slideLeft': r.alpha *= p; r.dx += (1 - e) * s.size * 3; break;
      case 'pop': {
        const back = 1 + 2.7 * Math.pow(p - 1, 3) + 1.7 * Math.pow(p - 1, 2);
        r.scale *= Math.max(0, back);
        r.alpha *= Math.min(1, p * 3);
        break;
      }
      case 'blurIn': r.alpha *= p; r.blur += (1 - e) * 30; break;
      case 'typewriter': r.chars = Math.min(r.chars, s.text.length * p); break;
    }
  };
  if (s.animIn !== 'none' && lt < d) apply(s.animIn, Math.max(0, lt / d));
  if (s.animOut !== 'none' && lt > dur - d) apply(s.animOut, Math.max(0, (dur - lt) / d));
  return r;
}
