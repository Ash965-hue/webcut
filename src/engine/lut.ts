import type { Lut } from '../model/types';
import { uid } from '../model/util';

/** Parse an Adobe/Resolve .cube 3D LUT. */
export function parseCube(text: string, name: string): Lut {
  let size = 0;
  const data: number[] = [];
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const kw = parts[0].toUpperCase();
    if (kw === 'LUT_3D_SIZE') size = parseInt(parts[1]);
    else if (kw === 'LUT_1D_SIZE') throw new Error('1D LUTs are not supported, please use a 3D .cube LUT');
    else if (kw === 'DOMAIN_MIN') dmin = parts.slice(1, 4).map(Number);
    else if (kw === 'DOMAIN_MAX') dmax = parts.slice(1, 4).map(Number);
    else if (kw === 'TITLE' || /^[A-Z_]+$/.test(kw)) continue;
    else if (parts.length >= 3) {
      for (let i = 0; i < 3; i++) data.push((Number(parts[i]) - dmin[i]) / (dmax[i] - dmin[i] || 1));
    }
  }
  if (!size || data.length !== size * size * size * 3) throw new Error('Invalid .cube LUT file');
  return { id: uid(), name: name.replace(/\.cube$/i, ''), size, data: data.map((v) => Math.round(v * 1e5) / 1e5) };
}

/** Build a few creative LUTs procedurally so users have looks out of the box. */
export function builtinLut(kind: 'filmic' | 'bleach' | 'crossProcess' | 'kodachrome'): Lut {
  const N = 17;
  const data: number[] = [];
  const sm = (x: number) => x * x * (3 - 2 * x);
  for (let b = 0; b < N; b++)
    for (let g = 0; g < N; g++)
      for (let r = 0; r < N; r++) {
        let R = r / (N - 1), G = g / (N - 1), B = b / (N - 1);
        const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
        if (kind === 'filmic') {
          R = sm(R) * 0.95 + 0.03; G = sm(G) * 0.93 + 0.035; B = sm(B) * 0.85 + 0.07;
        } else if (kind === 'bleach') {
          const m = 0.55;
          R = R * (1 - m) + sm(L) * m; G = G * (1 - m) + sm(L) * m; B = B * (1 - m) + sm(L) * m;
        } else if (kind === 'crossProcess') {
          R = sm(R); G = Math.pow(G, 0.85); B = B * 0.7 + 0.15;
        } else {
          R = Math.min(1, sm(R) * 1.08); G = sm(G) * 0.98; B = Math.pow(B, 1.15) * 0.92 + 0.02;
        }
        data.push(R, G, B);
      }
  const names = { filmic: 'Filmic Print', bleach: 'Bleach Bypass', crossProcess: 'Cross Process', kodachrome: 'Chrome 64' };
  return { id: 'builtin-' + kind, name: names[kind], size: N, data: data.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4) };
}
