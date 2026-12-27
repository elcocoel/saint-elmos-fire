// fire (new): what a door that turns free arranging on (schema.ts allowFreeFloats) draws besides the grid.
//   - A free float (`floating` with `at`): a pane of its own over the window, at its place and size, as a trading desk's
//     floating panes are. Its head (its name, its close) drags it; its corner resizes it. While the hand moves only the
//     element's own style changes; on release the window's command runs once (layout.float, or layout.dock when it is
//     let go on a block's dock zone in arrange mode: close to its edge puts it beside, its very middle into tabs; anywhere
//     else on the block it just floats there, so a float can be moved over the desk in arrange mode too).
//   - Wireframe mode: every block drawn as a flat box with its name and the one line on what it is for (schema.ts
//     lineOf); a block with no part behind it yet (its spec says built: false) is that box, marked "not built", in or out
//     of wireframe mode.
// Nothing here is drawn in a door that leaves free arranging off: no free float passes its checker, and no block of its
// says built: false.
import { useContext, useRef, type PointerEvent } from 'react';
import { fingerEdge, fingerLift, FINGER_HOLD, type FingerLift } from '@elmo/ui/finger-hold';
import { CloseButton } from '@elmo/ui/CloseButton';
import { runCommand } from '@elmo/surface/commands';
import { ArrangeContext } from './arrange-view';
import { floatTitle, titleOf, type Where } from './arrange';
import type { Part, Parts, Slot } from './render';
import { blockNames, blockSpec, FREE_LEAST, lineOf, type At, type FreeFloat } from './schema';

/** A block as the wireframe draws it: a flat box, its name, its one line, and "not built" for a candidate. */
export function WireBox({ slot }: { slot: Slot }) {
  const block = slot.node.content.block;
  const title = 'type' in slot.node ? titleOf(slot.node) : floatTitle(slot.node);
  const built = blockSpec(block)?.built !== false;
  return (
    <section className="ml-wire" data-wire-block={block} data-wire-node={slot.id} data-built={built ? undefined : 'no'} aria-label={title}>
      <span className="ml-wire-name">{title}</span>
      <span className="ml-wire-line">{lineOf(block)}</span>
      {built ? null : <span className="ml-wire-tag">not built</span>}
    </section>
  );
}

const wirePart: Part['render'] = (slot) => <WireBox slot={slot} />;

/** The parts the window draws: in wireframe mode every block's box (each keeping its own track and edge), otherwise
 *  the door's own parts with a box for each block that has none yet (built: false). The door's parts, unchanged, when
 *  neither applies. */
export function partsFor(parts: Parts, wireframe: boolean): Parts {
  const names = blockNames();
  if (!wireframe && !names.some((name) => !parts[name] && blockSpec(name)?.built === false)) return parts;
  const out: Parts = { ...parts };
  for (const name of names) {
    const part = parts[name];
    if (wireframe) out[name] = { ...part, render: wirePart };
    else if (!part && blockSpec(name)?.built === false) out[name] = { render: wirePart };
  }
  return out;
}

/** Where on a block a float docks: its very middle (tabs) or close to an edge (beside); elsewhere null, it floats. */
export function dockZone(rx: number, ry: number): Where | null {
  if (Math.abs(rx - 0.5) < 0.12 && Math.abs(ry - 0.5) < 0.12) return 'tab';
  const edges: [number, Where][] = [[rx, 'left'], [1 - rx, 'right'], [ry, 'above'], [1 - ry, 'below']];
  const [near, where] = edges.reduce((best, edge) => (edge[0] < best[0] ? edge : best));
  return near < 0.12 ? where : null;
}

type Hold = { pointerId: number; x: number; y: number; at: At; resize: boolean; moved: boolean; target: HTMLElement | null; where: Where | null; lift: FingerLift | null; edge: (() => void) | null };

/** A free float: its pane at its place, dragged by its head and resized by its corner; let go over a block in arrange
 *  mode, it docks there. */
export function FreeFloatView({ float, parts }: { float: FreeFloat; parts: Parts }) {
  const { arranging } = useContext(ArrangeContext);
  const hold = useRef<Hold | null>(null);
  const pane = useRef<HTMLElement>(null);
  const part = parts[float.content.block];
  const title = floatTitle(float);
  const { x, y, w, h } = float.at;

  const aim = (d: Hold, cx: number, cy: number) => {
    const hit = d.resize ? undefined : document.elementsFromPoint(cx, cy).find((el) => el instanceof HTMLElement && el.matches('.ml-arrange-block')) as HTMLElement | undefined;
    let where: Where | null = null;
    if (hit) {
      const box = hit.getBoundingClientRect();
      where = dockZone((cx - box.left) / Math.max(1, box.width), (cy - box.top) / Math.max(1, box.height));
    }
    const target = where ? hit ?? null : null;
    if (d.target !== target || d.where !== where) {
      d.target?.removeAttribute('data-drop');
      if (target && where) target.setAttribute('data-drop', where);
      d.target = target;
      d.where = where;
    }
  };
  const next = (d: Hold, cx: number, cy: number): At => {
    const dx = Math.round(cx - d.x);
    const dy = Math.round(cy - d.y);
    return d.resize
      ? { ...d.at, w: Math.max(FREE_LEAST.w, d.at.w + dx), h: Math.max(FREE_LEAST.h, d.at.h + dy) }
      : { ...d.at, x: Math.max(0, d.at.x + dx), y: Math.max(0, d.at.y + dy) };
  };
  const start = (resize: boolean) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (!resize && (e.target as Element).closest('button'))) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    hold.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, at: float.at, resize, moved: false, target: null, where: null,
      lift: resize ? null : fingerLift(e.nativeEvent), // a finger rests on the head to lift it; the corner is an edge, its at once
      edge: resize ? fingerEdge(e) : null };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = hold.current;
    const el = pane.current;
    if (!d || d.pointerId !== e.pointerId || !el || d.lift?.carries(e) === false) return;
    d.moved = true;
    const at = next(d, e.clientX, e.clientY);
    // only this pane's own style, as the hand moves; the layout changes once, on release
    if (d.resize) { el.style.width = `${at.w}px`; el.style.height = `${at.h}px`; } else { el.style.left = `${at.x}px`; el.style.top = `${at.y}px`; }
    if (arranging) aim(d, e.clientX, e.clientY);
  };
  const end = (drop: boolean) => (e: PointerEvent<HTMLElement>) => {
    const d = hold.current;
    if (!d || d.pointerId !== e.pointerId) return;
    hold.current = null;
    d.lift?.end();
    d.edge?.();
    d.target?.removeAttribute('data-drop');
    const to = d.target?.dataset.arrangeNode;
    if (drop && d.moved && to && d.where) {
      void runCommand('layout.dock', { id: float.id, to, where: d.where });
      return;
    }
    if (!drop || !d.moved) return;
    const at = next(d, e.clientX, e.clientY);
    void runCommand('layout.float', { id: float.id, ...at });
  };

  return (
    <section ref={pane} className="ml-free" data-layout-float={float.id} data-free="" aria-label={title}
      style={{ left: `min(${x}px, max(0px, calc(100% - ${w}px)))`, top: `min(${y}px, max(0px, calc(100% - ${h}px)))`, width: `min(${w}px, 100%)`, height: `min(${h}px, 100%)` }}>
      <div className="ml-free-head" {...FINGER_HOLD} data-free-head={float.id} onPointerDown={start(false)} onPointerMove={move}
        onPointerUp={end(true)} onPointerCancel={end(false)} onLostPointerCapture={end(false)}>
        <span className="ml-free-title">{title}</span>
        <CloseButton small label={`Close ${title}`} onClose={() => { void runCommand('layout.hide', { id: float.id }); }} />
      </div>
      <div className="ml-free-body">{part ? part.render({ id: float.id, node: float, axis: 'float', side: null }) : null}</div>
      <div className="ml-free-corner" data-free-corner={float.id} aria-hidden="true" onPointerDown={start(true)} onPointerMove={move}
        onPointerUp={end(true)} onPointerCancel={end(false)} onLostPointerCapture={end(false)} />
    </section>
  );
}
