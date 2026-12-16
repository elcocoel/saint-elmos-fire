// Fire host file. Not wired into the app.
//
// Colour arithmetic for the token layer. Petals' idea of a paint (one colour, or that colour at an
// alpha) applied to Fire's theme values, so a
// glass edge or a shadow is always "this theme's ink at 10%", never a loose hex. Pure functions only:
// layer.ts derives roles with them and the contrast gate flattens stacks with them.

export type Rgb = readonly [number, number, number];

/** A colour at an alpha. `alpha: 1` is opaque. */
export interface Paint {
  readonly rgb: Rgb;
  readonly alpha: number;
}

const HEX = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i;
const RGB = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+)\s*)?\)$/;

/** `#rrggbb`, `rgb(r g b)` or `rgb(r g b / a)`, the three forms Fire's themes use. */
export function parsePaint(value: string | number): Paint {
  if (typeof value === 'string') {
    const hex = value.match(HEX);
    if (hex) {
      return { rgb: hex.slice(1, 4).map((c) => Number.parseInt(c, 16)) as unknown as Rgb, alpha: 1 };
    }
    const rgb = value.match(RGB);
    if (rgb) {
      return {
        rgb: rgb.slice(1, 4).map(Number) as unknown as Rgb,
        alpha: rgb[4] === undefined ? 1 : Number(rgb[4]),
      };
    }
  }
  throw new Error(`paint: cannot read ${String(value)} as a colour`);
}

/** The opaque channels of a theme colour. */
export const rgbOf = (value: string | number): Rgb => parsePaint(value).rgb;

export const at = (rgb: Rgb, alpha: number): Paint => ({ rgb, alpha });
export const solid = (rgb: Rgb): Paint => ({ rgb, alpha: 1 });

const round = (n: number) => Math.round(n);
const hex2 = (n: number) => round(n).toString(16).padStart(2, '0');
const alphaText = (a: number) => String(Number(a.toFixed(3)));

export const hexOf = (rgb: Rgb) => `#${rgb.map(hex2).join('')}`;

/** A paint as CSS: a hex when opaque, `rgb(r g b / a)` when not. */
export function css(paint: Paint): string {
  if (paint.alpha >= 1) return hexOf(paint.rgb);
  const [r, g, b] = paint.rgb.map(round);
  return `rgb(${r} ${g} ${b} / ${alphaText(paint.alpha)})`;
}

/** `t` of the way from `a` to `b`, in sRGB, as CSS `color-mix(in srgb, …)` does. */
export const mix = (a: Rgb, b: Rgb, t: number): Rgb =>
  [0, 1, 2].map((i) => (a[i] ?? 0) * (1 - t) + (b[i] ?? 0) * t) as unknown as Rgb;

/** Paints laid on each other, back to front, as the one colour they come to. Starts on white, as Petals does. */
export function flatten(stack: readonly Paint[]): Rgb {
  let out: Rgb = [255, 255, 255];
  for (const p of stack) out = mix(out, p.rgb, p.alpha);
  return out;
}

const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** How light a colour looks (CIE L*), 0 to 100: equal steps look equal on a dark ground and on a light one. */
export function lightness(rgb: Rgb): number {
  const y = luminance(rgb);
  return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y;
}

/** The faintest `ink` laid on `ground` that looks `step` lighter or darker than it. */
export function stepPaint(ink: Rgb, ground: Rgb, step: number): Paint {
  for (let alpha = 0.005; alpha < 1; alpha += 0.005) {
    if (Math.abs(lightness(mix(ground, ink, alpha)) - lightness(ground)) >= step) return at(ink, alpha);
  }
  return solid(ink);
}

/** WCAG contrast of two opaque colours. */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** WCAG contrast of text over a stack of paints, however many are translucent (Petals' stackContrast). */
export const stackContrast = (text: Paint, over: readonly Paint[]) =>
  contrast(flatten([...over, text]), flatten(over));

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)) as unknown as Rgb;
}

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === x ? (y - z) / d + (y < z ? 6 : 0) : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, s, l];
}

/** Move one colour's lightness by the smallest step (1%) that makes `passes` true, hue and saturation kept. */
export function nudgeLightness(value: string, passes: (candidate: string) => boolean): { value: string; step: number } | null {
  const paint = parsePaint(value);
  const [h, s, l] = rgbToHsl(paint.rgb);
  for (let step = 1; step <= 100; step += 1) {
    for (const dir of [-1, 1]) {
      const next = Math.min(1, Math.max(0, l + (dir * step) / 100));
      if (next === l) continue;
      const candidate = css(at(hslToRgb(h, s, next), paint.alpha));
      if (passes(candidate)) return { value: candidate, step };
    }
  }
  return null;
}

/** A shadow list: `geometry paint` layers, comma-joined. */
export const shadow = (...layers: readonly (readonly [string, Paint])[]) =>
  layers.map(([geometry, paint]) => `${geometry} ${css(paint)}`).join(', ');
