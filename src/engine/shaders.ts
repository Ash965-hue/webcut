export const VS = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

export const BLIT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 o;
void main() { o = vec4(texture(uTex, vUv).rgb, 1.0); }`;

export const CLEAR_FS = `#version 300 es
precision highp float;
uniform vec3 uColor;
out vec4 o;
void main() { o = vec4(uColor, 1.0); }`;

/**
 * Layer shader: transforms a source into project space, applies effects, color, keying,
 * transition masks, and blends over the backdrop (ping-pong compositing).
 */
export const LAYER_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 o;

uniform sampler2D uBack;
uniform sampler2D uSrc;
uniform sampler2D uMask;
uniform sampler3D uLut;
uniform bool uHasMask;
uniform bool uHasLut;
uniform float uLutMix;

uniform vec2 uRes;       // project size (px)
uniform vec2 uSize;      // layer size in project px (before scale)
uniform vec2 uCenter;    // layer center in project px (top-left origin)
uniform vec2 uScale;
uniform float uRot;      // radians
uniform vec4 uCrop;      // l, t, r, b (0..1)
uniform float uOpacity;
uniform int uBlend;
uniform vec2 uFlip;      // 1 or -1

uniform float uExposure, uContrast, uSat, uVib, uTemp, uTint, uHue, uHigh, uShad;
uniform vec3 uLift, uGamma, uGain;

uniform bool uChroma;
uniform vec3 uKey;
uniform float uSim, uSmooth, uSpill;

uniform float uBlur, uSharpen, uVigAmt, uVigSoft, uGrain, uPix, uGray, uSepia, uInvert, uRgb, uPoster, uGlow, uGlowRad, uTime;

uniform int uTrType;
uniform float uTrP;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }

vec4 tex(vec2 q) {
  return texture(uSrc, vec2(q.x, 1.0 - q.y));
}

vec4 samp(vec2 q) {
  if (uPix > 1.0) {
    vec2 cells = uSize / uPix;
    q = (floor(q * cells) + 0.5) / cells;
  }
  if (uRgb > 0.0) {
    vec2 off = vec2(uRgb / uSize.x, 0.0);
    vec4 c = tex(q);
    return vec4(tex(q + off).r, c.g, tex(q - off).b, c.a);
  }
  return tex(q);
}

vec4 blurSamp(vec2 q, float r) {
  vec4 acc = vec4(0.0);
  float w = 0.0;
  for (int i = -4; i <= 4; i++) {
    for (int j = -4; j <= 4; j++) {
      vec2 d = vec2(float(i), float(j)) / 4.0;
      float k = exp(-dot(d, d) * 2.0);
      acc += samp(q + d * r / uSize) * k;
      w += k;
    }
  }
  return acc / w;
}

vec3 hueRot(vec3 c, float a) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c;
  float h = atan(yiq.z, yiq.y) + a;
  float ch = length(yiq.yz);
  return toRGB * vec3(yiq.x, ch * cos(h), ch * sin(h));
}

vec3 blendFn(vec3 b, vec3 s) {
  if (uBlend == 1) return b * s;
  if (uBlend == 2) return 1.0 - (1.0 - b) * (1.0 - s);
  if (uBlend == 3) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
  if (uBlend == 4) return min(b + s, 1.0);
  if (uBlend == 5) return min(b, s);
  if (uBlend == 6) return max(b, s);
  if (uBlend == 7) return abs(b - s);
  if (uBlend == 8) return mix(2.0 * b * s + b * b * (1.0 - 2.0 * s), sqrt(b) * (2.0 * s - 1.0) + 2.0 * b * (1.0 - s), step(0.5, s));
  return s;
}

void main() {
  vec4 back = texture(uBack, vUv);
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uRes; // top-left origin
  vec2 d = px - uCenter;
  float cs = cos(-uRot), sn = sin(-uRot);
  d = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs);
  vec2 q = d / (uSize * uScale) + 0.5;
  if (q.x < uCrop.x || q.y < uCrop.y || q.x > 1.0 - uCrop.z || q.y > 1.0 - uCrop.w) { o = back; return; }
  if (uFlip.x < 0.0) q.x = 1.0 - q.x;
  if (uFlip.y < 0.0) q.y = 1.0 - q.y;

  vec4 c = uBlur > 0.01 ? blurSamp(q, uBlur) : samp(q);
  if (uSharpen > 0.0) {
    vec2 t = 1.0 / uSize;
    vec4 n = samp(q + vec2(t.x, 0)) + samp(q - vec2(t.x, 0)) + samp(q + vec2(0, t.y)) + samp(q - vec2(0, t.y));
    c.rgb = c.rgb + (c.rgb * 4.0 - n.rgb) * uSharpen * 0.5;
  }
  if (uGlow > 0.0) {
    vec3 g = blurSamp(q, uGlowRad).rgb;
    g = max(g - 0.55, 0.0) / 0.45;
    c.rgb += g * uGlow;
  }
  if (uHasMask) c.a *= texture(uMask, q).r;

  vec3 col = c.rgb;
  // chroma key (before grading, on source colors)
  if (uChroma) {
    vec2 kc = vec2(dot(uKey, vec3(-0.1687, -0.3313, 0.5)), dot(uKey, vec3(0.5, -0.4187, -0.0813)));
    vec2 cc = vec2(dot(col, vec3(-0.1687, -0.3313, 0.5)), dot(col, vec3(0.5, -0.4187, -0.0813)));
    float dist = distance(cc, kc) * 1.6;
    float mask = smoothstep(uSim * 0.5, uSim * 0.5 + uSmooth * 0.5 + 0.001, dist);
    c.a *= mask;
    float spill = pow(clamp(mask, 0.0, 1.0), 1.5);
    float l = luma(col);
    col = mix(mix(col, vec3(l), uSpill), col, spill);
  }

  // grading
  col *= exp2(uExposure);
  col *= vec3(1.0 + uTemp * 0.25, 1.0 + uTint * 0.2, 1.0 - uTemp * 0.25);
  col = col * (1.0 + uGain);
  col = col + uLift * (1.0 - col);
  col = pow(max(col, 0.0), 1.0 / max(1.0 + uGamma, 0.05));
  float L = luma(col);
  col += uShad * 0.6 * (1.0 - smoothstep(0.0, 0.55, L)) * (0.5 + 0.5 * col);
  col += uHigh * 0.6 * smoothstep(0.45, 1.0, L) * (0.5 + 0.5 * col);
  col = (col - 0.5) * (1.0 + uContrast) + 0.5;
  if (abs(uHue) > 0.001) col = hueRot(col, uHue);
  L = luma(col);
  float mx = max(col.r, max(col.g, col.b)), mn = min(col.r, min(col.g, col.b));
  float satNow = mx - mn;
  col = mix(vec3(L), col, uSat * (1.0 + uVib * (1.0 - satNow)));
  col = clamp(col, 0.0, 1.0);
  if (uHasLut) {
    vec3 ln = vec3(textureSize(uLut, 0));
    vec3 lc = texture(uLut, col * (ln - 1.0) / ln + 0.5 / ln).rgb;
    col = mix(col, lc, uLutMix);
  }
  // stylize
  if (uGray > 0.0) col = mix(col, vec3(luma(col)), uGray);
  if (uSepia > 0.0) {
    vec3 sp = vec3(dot(col, vec3(0.393, 0.769, 0.189)), dot(col, vec3(0.349, 0.686, 0.168)), dot(col, vec3(0.272, 0.534, 0.131)));
    col = mix(col, sp, uSepia);
  }
  if (uInvert > 0.0) col = mix(col, 1.0 - col, uInvert);
  if (uPoster > 1.0) col = floor(col * uPoster) / (uPoster - 1.0);
  if (uVigAmt > 0.0) {
    float r = distance(q, vec2(0.5)) * 1.414;
    col *= 1.0 - uVigAmt * smoothstep(1.0 - uVigSoft, 1.0 + 0.001, r);
  }
  if (uGrain > 0.0) col += (hash(q * uSize + fract(uTime) * 100.0) - 0.5) * uGrain * 0.5;
  col = clamp(col, 0.0, 1.0);

  // transition masks (project-space)
  float a = c.a * uOpacity;
  vec2 s = px / uRes;
  float p = uTrP, e = 0.02;
  if (uTrType == 2) a *= 1.0 - smoothstep(p * (1.0 + e) - e, p * (1.0 + e), s.x);
  else if (uTrType == 3) a *= 1.0 - smoothstep(p * (1.0 + e) - e, p * (1.0 + e), 1.0 - s.x);
  else if (uTrType == 4) a *= 1.0 - smoothstep(p * (1.0 + e) - e, p * (1.0 + e), 1.0 - s.y);
  else if (uTrType == 5) a *= 1.0 - smoothstep(p * (1.0 + e) - e, p * (1.0 + e), s.y);
  else if (uTrType == 6) {
    float r = length((s - 0.5) * vec2(uRes.x / uRes.y, 1.0)) / length(vec2(uRes.x / uRes.y, 1.0) * 0.5);
    a *= 1.0 - smoothstep(p * (1.0 + e) - e, p * (1.0 + e), r);
  } else if (uTrType == 7) {
    float ang = (atan(s.x - 0.5, 0.5 - s.y) / 6.28318530718) + 0.5;
    a *= 1.0 - smoothstep(p - 0.005, p, ang);
  } else if (uTrType == 8) {
    a *= step(hash(floor(px / 4.0)), p);
  }

  vec3 outc = blendFn(back.rgb, col);
  o = vec4(mix(back.rgb, outc, clamp(a, 0.0, 1.0)), 1.0);
}`;

export const BLEND_IDS: Record<string, number> = {
  normal: 0, multiply: 1, screen: 2, overlay: 3, add: 4, darken: 5, lighten: 6, difference: 7, softlight: 8,
};

export const MASK_TRANSITIONS: Record<string, number> = {
  wipeLeft: 2, wipeRight: 3, wipeUp: 4, wipeDown: 5, iris: 6, clock: 7, dissolve: 8,
};
