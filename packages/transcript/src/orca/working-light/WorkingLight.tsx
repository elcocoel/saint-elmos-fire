// The working light: a WebGL light at the bottom of a pane whose chat is at work, behind the transcript's text,
// its scroll bar and its history marks; it comes from the bottom edge of the visible transcript (the composer's top
// edge in a pane with a composer), never running under the composer. Ported from a reference page the user tuned. The pane (TabGroupPanel) says when its light is on. Switching on and off takes the light's fade time (a setting, 1.5 s by default): its box's
// opacity eases (orca-theme.css), and the emitters wake and settle with it, so no burst flares at full strength as the
// light comes on, and the waves die out as it goes.
// - One WebGL context per working pane, made when its light comes on and given back once the light has faded out.
// - Paused while the window or tab is hidden; under reduced motion a steady glow, drawn again only when something changes.
//   The same steady glow where the processor draws WebGL: a moving light took nearly two whole cores there, and the app at
//   work beside it had none left (its answers came after a minute instead of a second).
// - Its colour is the theme's (`--working-light`, else the accent), screened in a dark mode and multiplied in a light one.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { WorkingLightModel } from './working-light-model';
import { drawWorkingLight, releaseWorkingLight, setupWorkingLight, type WorkingLightView } from './working-light-gl';
import { onWorkingLightParams, workingLightParams } from './working-light-params';
import { mountWorkingLightTuner } from './working-light-tuner';
import { reducedMotionQuery } from '@elmo/ui/reduced-motion';

/** Reduced motion: every emitter held at this level, about the light's mean brightness while it runs. */
export const WORKING_LIGHT_STEADY = 0.14;

/**
 * The light at the bottom of one pane: TabGroupPanel draws it first in the pane's body, so it spans the pane's full
 * width, under the transcript. It stands on the pane's bottom edge, or on the composer's top edge when the pane has
 * one. `on` is the pane's `data-working-light` (on when work starts; off when it ends, after which the light fades out
 * and gives its canvas back).
 */
export function WorkingLight({ on }: { on: boolean }) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The canvas exists from the moment the light comes on until its fade-out has finished.
  const [lit, setLit] = useState(on);

  // the fade time, for the box's own transition (and so for the pane's wait on it)
  useLayoutEffect(() => {
    const fade = () => boxRef.current?.style?.setProperty('--fm-light-fade', `${workingLightParams().fade}ms`);
    fade();
    mountWorkingLightTuner();
    return onWorkingLightParams((key) => { if (key === null || key === 'fade') fade(); });
  }, []);

  // while lit: stand on the composer's top edge when the pane has one (it comes and goes with the pane's selection)
  useLayoutEffect(() => {
    const box = boxRef.current, body = box?.parentElement;
    if (!lit || !box || !body) return;
    return standOnComposer(box, body);
  }, [lit]);

  // on or off, for the running light's own ramp
  const onRef = useRef(on);
  onRef.current = on;

  useLayoutEffect(() => {
    if (on) { setLit(true); return; }
    if (!lit) return;
    const box = boxRef.current;
    if (!box) { setLit(false); return; }
    void getComputedStyle(box).opacity; // the fade-out transition exists once style is current
    const fade = box.getAnimations().find((animation) => (animation as CSSTransition).transitionProperty === 'opacity');
    if (!fade) { setLit(false); return; }
    let current = true;
    const done = () => { if (current) setLit(false); };
    void fade.finished.then(done, done);
    return () => { current = false; };
  }, [on, lit]);

  useEffect(() => {
    const canvas = canvasRef.current, box = boxRef.current;
    if (!lit || !canvas || !box) return;
    return runWorkingLight(canvas, box, () => onRef.current);
  }, [lit]);

  return (
    <span ref={boxRef} className="fm-working-light" aria-hidden="true">
      {lit ? <canvas ref={canvasRef} /> : null}
    </span>
  );
}

/** The app's box fades the chat out over its upper row (apps/ios, BoxFade), and the light's straight foot with it. */
const APP_FADE = 60; // ui-gate-ok: the app's own points, as CSS pixels

/**
 * Keep the light's box on the top edge of the pane's composer (its dock), or on the pane's bottom edge when there is
 * none: `--fm-light-under` is how far the box stands off the pane's bottom (orca-theme.css). The dock comes with the pane's selection and grows with the composer, so both are followed.
 */
function standOnComposer(box: HTMLElement, body: HTMLElement): () => void {
  let dock: Element | null = null;
  let app: Element | null = null; // Fire for iPhone's own message box, under the dock it stands in for (native-box/AppBox.tsx)
  const place = () => {
    // Where the composer stands, not where it is drawn while it moves with a phone's keyboard (side-pane/typing-motion.ts).
    let moved = 0;
    const glass = !!app?.hasAttribute('data-under'); // a box of glass has the chat under what stands over it
    const foot = glass ? app : dock;
    for (let node = foot; node && node !== body; node = node.parentElement) moved += new DOMMatrixReadOnly(getComputedStyle(node).transform).m42;
    const under = foot ? Math.max(0, body.getBoundingClientRect().bottom - foot.getBoundingClientRect().top + moved - (glass ? APP_FADE : 0)) : 0;
    box.style.setProperty('--fm-light-under', `${under}px`);
  };
  const size = new ResizeObserver(place);
  const find = () => {
    const foot = body.querySelector('.fm-app-box');
    if (foot !== app) {
      if (app) size.unobserve(app);
      app = foot;
      if (app) size.observe(app);
    }
    const next = body.querySelector('.se-control-dock');
    if (next === dock) return;
    if (dock) size.unobserve(dock);
    dock = next;
    if (dock) size.observe(dock);
    place();
  };
  size.observe(body);
  const tree = new MutationObserver(find);
  tree.observe(body, { childList: true, subtree: true });
  find();
  place();
  return () => {
    size.disconnect();
    tree.disconnect();
    box.style.removeProperty('--fm-light-under');
  };
}

let probe: CanvasRenderingContext2D | null = null;

/** Any CSS colour as sRGB 0..1 (the theme may write it as hex, rgb() or a wider space). */
function srgb(value: string): [number, number, number] {
  if (!probe) {
    const c = document.createElement('canvas');
    c.width = 1; c.height = 1;
    probe = c.getContext('2d', { willReadFrequently: true });
  }
  if (!probe) return [1, 1, 1];
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#fff';
  probe.fillStyle = value;
  probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data;
  return [d[0] / 255, d[1] / 255, d[2] / 255];
}

/** An eased curve, slow at both ends (cubic in-out). */
const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

/** Run one pane's light on its canvas; returns its stop, which gives the WebGL context back. */
function runWorkingLight(canvas: HTMLCanvasElement, box: HTMLElement, isOn: () => boolean): () => void {
  let view: WorkingLightView | null = null;
  try { view = setupWorkingLight(canvas); } catch { view = null; }
  if (!view) return () => {};
  const light = view;
  const start = performance.now();
  const model = new WorkingLightModel(workingLightParams, start);
  const motion = reducedMotionQuery();
  const still = () => light.slow || motion.matches;
  let colour: [number, number, number] = [1, 1, 1];
  let multiply = false;
  let looked = -Infinity;
  let last = start;
  let raf = 0;
  let bytes: Uint8Array = new Uint8Array(0);
  let medium = 0; // the turbulence's own clock (ms), running at the turbulence speed
  // the ramp: 0 = asleep, 1 = running; it eases towards on or off over the fade time
  let ramp = { from: 0, to: 1, since: start };
  const vigour = (now: number) => {
    const target = isOn() ? 1 : 0;
    if (target !== ramp.to) {
      const at = vigourAt(now);
      ramp = { from: at, to: target, since: now };
    }
    return vigourAt(now);
  };
  const vigourAt = (now: number) => {
    const p = Math.min(1, Math.max(0, (now - ramp.since) / Math.max(1, workingLightParams().fade)));
    return ramp.from + (ramp.to - ramp.from) * ease(p);
  };

  // the theme's colour and blend, read again every half second and whenever the theme or mode changes
  const look = (now: number) => {
    if (now - looked < 500) return;
    looked = now;
    const style = getComputedStyle(box);
    colour = srgb(style.color);
    multiply = style.mixBlendMode === 'multiply';
  };
  const draw = (now: number, moving: boolean) => {
    look(now);
    const dt = Math.min(0.05, (now - last) / 1000);
    if (moving) {
      model.step(now, dt, vigour(now));
      medium += dt * 1000 * workingLightParams().turbulenceSpeed;
    } else model.hold(WORKING_LIGHT_STEADY);
    last = now;
    bytes = model.bytes(bytes);
    drawWorkingLight(light, bytes, workingLightParams(), moving ? medium : 0, colour, multiply);
  };
  const frame = (now: number) => {
    raf = 0;
    draw(now, true);
    schedule();
  };
  const schedule = () => {
    if (!raf && !document.hidden && !still()) raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const steady = () => {
    looked = -Infinity;
    draw(performance.now(), false);
  };
  const resume = () => {
    if (still()) { stop(); steady(); return; }
    if (document.hidden) { stop(); return; }
    last = performance.now();
    schedule();
  };
  const changed = () => {
    looked = -Infinity;
    if (still()) steady();
  };
  // The canvas's size, read once per resize (an observer's callback runs after layout), never in a frame.
  const resized = () => {
    light.size = { width: canvas.clientWidth, height: canvas.clientHeight };
    changed();
  };

  const unParams = onWorkingLightParams((key) => {
    if (key === null || key === 'count' || key === 'centre') model.build(workingLightParams().count, performance.now());
    if (still()) steady();
  });
  const themes = new MutationObserver(changed);
  themes.observe(document.documentElement, { attributes: true });
  const size = new ResizeObserver(resized);
  size.observe(canvas);
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  document.addEventListener('visibilitychange', resume);
  motion.addEventListener('change', resume);
  scheme.addEventListener('change', changed);
  resume();

  return () => {
    stop();
    unParams();
    themes.disconnect();
    size.disconnect();
    document.removeEventListener('visibilitychange', resume);
    motion.removeEventListener('change', resume);
    scheme.removeEventListener('change', changed);
    releaseWorkingLight(light);
  };
}
