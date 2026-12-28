// The working light's rendering, from a reference page: its material is the
// reference's (a fixed frosted grain lit only where light falls, depth z, blur, grain strength), and its turbulence
// is a liquid that refracts the glow and draws the wandering lines light makes through moving water (turbulence speed
// is its clock). Its light field is the user's: a
// roll of LEDs along the whole bottom, edge to edge, whose light always melds into one glow (each LED spreads sideways
// over more than the gap to its neighbours, so no single LED, ray or fan can show), rising straight up, a little
// brighter and taller in the centre. Emitter levels go into a one-row texture, read with linear filtering.
import type { WorkingLightParams } from './working-light-params';

const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0., 1.); }`;
const FS = `precision highp float; varying vec2 uv;
#define GAIN 0.3 // the whole roll is lit now (it was the middle two thirds), so less gain keeps the tuned brightness in the centre
uniform sampler2D levels; uniform vec2 res; uniform float time, reach, bright, grain, turb, below, centre, count, light;
uniform float blur, z, gstrength;
uniform vec3 col;
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// The liquid: a surface of a few travelling waves, smooth everywhere (no grid, no blobs).
// Its slope refracts the glow; where it focuses light it draws thin, wandering lines, as light does through moving water.
float surf(vec2 p, float t){
  return sin(p.x * 1.00 + p.y * 0.35 + t * 1.10) + sin(p.y * 1.20 - p.x * 0.55 - t * 0.85)
       + 0.8 * sin(p.x * 0.70 - p.y * 0.95 + t * 1.30) + 0.6 * sin(p.x * 1.45 + p.y * 0.20 - t * 0.70);
}
vec2 slope(vec2 p, float t){
  const float d = 0.05;
  return vec2(surf(p + vec2(d, 0.), t) - surf(p - vec2(d, 0.), t), surf(p + vec2(0., d), t) - surf(p - vec2(0., d), t)) / (2. * d);
}
float caustic(vec2 p, float t){
  p += 0.6 * vec2(sin(p.y * 1.3 + t * 0.9), sin(p.x * 1.1 - t * 0.8));   // the lines wander
  return pow(1. - abs(surf(p, t)) / 3.4, 8.);                           // bright where the surface focuses the light
}
void main(){
  float aspect = res.x / res.y;
  // depth (z): 0 = the emitters right against the medium, 1 = far behind it, 0.5 = the reference. Far light starts
  // wider, is softer and dimmer, reaches further, and scatters and refracts more through larger turbulence.
  float wz = exp2((z - 0.5) * 3.);                    // starting width: 0.35x near, 2.8x far
  float tz = mix(0.4, 1.6, z);                         // scattering and refraction
  float fz = mix(1.25, 0.75, z);                       // turbulence scale: finer near, larger far
  float dz = mix(1.4, 0.6, z);                         // brightness
  float rz = mix(0.8, 1.2, z);                         // falloff: far light reaches further
  float bl = blur + max(0., z - 0.5) * 1.2;            // far is softer
  // refraction: the light bends through moving turbulence, more the further it has travelled
  vec2 q = uv;
  float t = time * 0.00035;
  // the liquid, in the box's height units (round, not stretched across the width); finer near, larger far
  vec2 lp = vec2(uv.x * aspect, uv.y) * 10. * fz;
  vec2 bend = slope(lp, t) / 3. * turb * tz * (0.02 + 0.10 * uv.y);    // more the further the light has travelled
  q += vec2(bend.x / aspect, bend.y);
  float y = q.y + below;                              // height above the emitter line, which sits below the edge
  float yb = sqrt(y * y + 0.0009 * bl * bl);          // blur smooths the field upward too: no sharp line at the source
  // the LEDs meld: each one's light spreads sideways over more than the gap to its neighbours (wider with blur and with
  // depth), and a little wider as it rises, the way light diffuses; the same at any count
  float gap = 1. / count;
  float sig = gap * (1.3 + 0.6 * bl) * sqrt(wz) + max(y, 0.) * 0.35 / aspect;
  // a little brighter and taller in the centre (centre lift), never a wedge
  float c = abs(q.x - 0.5) / 0.5;
  float lift = 1. - centre * c * c;
  float hh = yb / (reach * rz * lift);
  float fall = 1. / (1. + hh * hh * 4.);
  float e = 0.;
  for (int k = -14; k <= 14; k++) {
    float s = float(k) / 14.;
    float xs = q.x + s * 2.5 * sig;
    if (xs < 0. || xs > 1.) continue;                               // past the ends: the roll fades out there
    e += texture2D(levels, vec2(xs, 0.5)).r * exp(-s * s * 2.6);
  }
  e *= fall * lift * GAIN * dz;
  // the liquid's lines of focused light, at two scales, brightening the glow where they cross it
  float lines = 0.6 * caustic(lp, t) + 0.4 * caustic(lp * 1.8 + 3.1, t * 1.3);
  e *= max(0., 1. + turb * tz * 1.2 * (lines - 0.12));
  e *= 1. - smoothstep(0.55, 0.98, uv.y);                          // always gone before the top of its box
  e = 1. - exp(-e * 2.2 * bright);
  vec2 px = uv * res;
  float g = 0.6 * h21(floor(px)) + 0.25 * h21(floor(px * 0.5) + 17.) + 0.15 * h21(floor(px / 5.) + 3.);
  float speck = 1. + (mix(1., 0.5 + 0.95 * g, grain) - 1.) * gstrength;  // grain strength 1 = the reference's
  float L = clamp(e * speck, 0., 1.);
  // Premultiplied, and clear wherever nothing is lit: the blend over the pane's surface is exactly what an opaque canvas
  // gave (screen: D + c - D*c; multiply: D*c), but where the surface is missing for a frame (a tile not painted yet
  // under load) the light no longer shows its own black (or white) as a dark square.
  if (light > 0.5) {
    vec3 c = mix(vec3(1.), col * 0.7, clamp(L * 1.1, 0., 1.));     // what multiply leaves of the surface
    float a = max(max(1. - c.r, 1. - c.g), 1. - c.b);
    gl_FragColor = vec4(c - (1. - a), a);
  } else {
    vec3 c = min(col * L * 1.2, vec3(1.));                          // what screen adds to the surface
    gl_FragColor = vec4(c, max(max(c.r, c.g), c.b));
  }
}`;

const UNIFORMS = ['levels', 'res', 'time', 'reach', 'bright', 'grain', 'turb', 'below', 'centre', 'count', 'light', 'col', 'blur', 'z', 'gstrength'] as const;

export type WorkingLightView = {
  gl: WebGLRenderingContext;
  canvas: HTMLCanvasElement;
  /** The processor draws this, not a graphics chip (drawnByProcessor). */
  slow: boolean;
  u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  bytes: Uint8Array;
  /** The canvas's client size (CSS px), kept by its ResizeObserver (WorkingLight.tsx); null until the first answer.
   *  A frame reads this, not the canvas: a layout read in every animation frame forces a layout whenever something
   *  else changed the page in that frame (a divider drag, a streamed reply), once per working pane. */
  size: { width: number; height: number } | null;
};

/** The drawing buffer's size in device pixels: the kept client size (else the canvas's own, read once) times the ratio. */
export function canvasPixels(view: Pick<WorkingLightView, 'canvas' | 'size'>, dpr: number): { W: number; H: number } {
  const size = view.size ?? { width: view.canvas.clientWidth, height: view.canvas.clientHeight };
  return { W: Math.max(1, Math.round(size.width * dpr)), H: Math.max(1, Math.round(size.height * dpr)) };
}

/** Whether a driver's name is one that draws on the processor: Chromium's own (SwiftShader), Windows' (Basic Render, WARP)
 *  or Linux' (llvmpipe, softpipe), as on a machine without a graphics chip or its driver, and in many virtual machines. The
 *  browser's failIfMajorPerformanceCaveat misses some of them. */
export const drawnByProcessor = (renderer: string) => /swiftshader|basic render|\bwarp\b|llvmpipe|softpipe|software/i.test(renderer);

/** One WebGL context for one pane's light, or null when the page has no WebGL (the light then stays unlit). */
export function setupWorkingLight(canvas: HTMLCanvasElement): WorkingLightView | null {
  // The reference's context, on the low-power GPU (a light in the corner should never wake a discrete one). Its pixels
  // are premultiplied and transparent where unlit (the shader's last lines), never an opaque sheet.
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const shader = (type: number, source: string) => {
    const o = gl.createShader(type)!;
    gl.shaderSource(o, source); gl.compileShader(o);
    if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o) ?? 'shader');
    return o;
  };
  const pr = gl.createProgram()!;
  gl.attachShader(pr, shader(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, shader(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(pr); gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const u = Object.fromEntries(UNIFORMS.map((k) => [k, gl.getUniformLocation(pr, k)])) as WorkingLightView['u'];
  const named = gl.getExtension('WEBGL_debug_renderer_info');
  const slow = drawnByProcessor(String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
  return { gl, canvas, slow, u, bytes: new Uint8Array(0), size: null };
}

/**
 * Draw one frame. `levels` are the emitters' bytes; `time` drives the turbulence (ms of the medium's own clock, which
 * runs at the turbulence speed); `colour` is the theme's light
 * colour (sRGB, 0..1); `light` is true in a light mode (the canvas multiplies, so it draws white where there is no
 * light), false in a dark one (it screens, so black).
 */
export function drawWorkingLight(view: WorkingLightView, levels: Uint8Array, P: WorkingLightParams, time: number,
  colour: readonly [number, number, number], light: boolean): void {
  const { gl, canvas, u } = view;
  const { W, H } = canvasPixels(view, devicePixelRatio || 1);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  gl.viewport(0, 0, W, H);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, levels.length, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, levels);
  gl.uniform1i(u.levels, 0); gl.uniform2f(u.res, W, H); gl.uniform1f(u.time, time);
  gl.uniform1f(u.reach, P.reach); gl.uniform1f(u.bright, P.bright); gl.uniform1f(u.grain, P.grain);
  gl.uniform1f(u.turb, P.turbulence); gl.uniform1f(u.below, P.below); gl.uniform1f(u.centre, P.centre); gl.uniform1f(u.count, levels.length);
  gl.uniform1f(u.light, light ? 1 : 0); gl.uniform3fv(u.col, colour);
  gl.uniform1f(u.blur, P.blur); gl.uniform1f(u.z, P.z); gl.uniform1f(u.gstrength, P.grainStrength);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/** Give the context back at once (a pane that stops working releases its light). */
export function releaseWorkingLight(view: WorkingLightView): void {
  view.gl.getExtension('WEBGL_lose_context')?.loseContext();
}
