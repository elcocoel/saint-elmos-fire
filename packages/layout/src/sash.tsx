// fire (new): the sash between two children of a row or column. Every split resizes, as Fire's panel edge
// and its pane dividers do: the same element and look (.fm-sash, side-pane/shell.css: an accent line under the hand, a
// finger's 44 pt across the edge on a touch screen), the same gesture (the line follows the hand from where it was
// grabbed; a click writes nothing; a cancel, a lost capture or a blur puts it back), plus the keyboard (focus it, the
// arrows move it, Escape puts it back). A double-click gives the two their file's sizes back. A finger's tap goes to
// the control under its 44 pt (@elmo/ui/edge-tap).
//   While held, the container's own track list is written on the container alone (the one element that reads it): no
//   state, no storage, no variable on the shell, each move. Let go, the two sizes become one edit (arrange.ts), kept
//   per door and layout (store.ts), and the container draws the kept sizes as its tracks again.
//   Sizes: two px children trade px; a px child beside a weighted one takes the px (the weighted one shares what is
//   left); two weighted children keep their weights' sum and split it as the hand left them. min and max bound it, and
//   no side goes under one control's height unless its min says less is fine.
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { useEffect, useRef } from 'react';
import { edgeTap, type EdgeTap } from '@elmo/ui/edge-tap';
import { fingerEdge } from '@elmo/ui/finger-hold';
import type { Edit } from './arrange';
import { titleOf } from './arrange';
import type { Arranger } from './arranger';
import type { LayoutNode, Size } from './schema';

type Axis = 'row' | 'column';

/** Two children's sizes after a drag that left them `a` and `b` px long (from `a0` and `b0`). */
export function splitEdits(first: LayoutNode, second: LayoutNode, a: number, b: number): Edit[] {
  const px = (node: LayoutNode) => !!node.size && 'px' in node.size;
  const weight = (node: LayoutNode) => (node.size && 'weight' in node.size ? node.size.weight : 1);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  if (px(first) && px(second)) return [size(first, { px: Math.round(a) }), size(second, { px: Math.round(b) })];
  if (px(first)) return [size(first, { px: Math.round(a) })];
  if (px(second)) return [size(second, { px: Math.round(b) })];
  const total = weight(first) + weight(second);
  const share = a + b > 0 ? a / (a + b) : 0.5;
  const w1 = Math.max(0.001, round(total * share));
  return [size(first, { weight: w1 }), size(second, { weight: Math.max(0.001, round(total - w1)) })];
}
const size = (node: LayoutNode, value: Size): Edit => ({ op: 'size', id: node.id, size: value });

/** How far the hand may move the line: each side within its min and max, and no smaller than `floor` without a min. */
export function clampDelta(delta: number, a0: number, b0: number, first: LayoutNode, second: LayoutNode, floor: number): number {
  const lowA = first.min ?? Math.min(floor, a0);
  const lowB = second.min ?? Math.min(floor, b0);
  const highA = first.max ?? Infinity;
  const highB = second.max ?? Infinity;
  const least = Math.max(lowA - a0, b0 - highB);
  const most = Math.min(highA - a0, b0 - lowB);
  if (least > most) return 0;
  return Math.min(most, Math.max(least, delta));
}

/** A grid's used track lengths, from its computed template ("120px 300.5px 80px"). */
export function trackLengths(template: string): number[] | null {
  const parts = template.trim().split(/\s+/);
  const out = parts.map((part) => (part.endsWith('px') ? Number.parseFloat(part) : Number.NaN));
  return out.every(Number.isFinite) ? out : null;
}

type Held = {
  pointerId: number | null;
  /** A finger on the sash holds the page as a lifted thing does (finger-hold's fingerEdge); this gives it back. */
  finger?: () => void;
  /** A pointer's press: a tap or a drag (edge-tap.ts). The keys have none. */
  tap?: EdgeTap;
  container: HTMLElement;
  shell: HTMLElement;
  property: 'gridTemplateColumns' | 'gridTemplateRows';
  /** The container's own inline track list, put back on release. */
  inline: string;
  tracks: number[];
  start: number;
  delta: number;
  moved: boolean;
  floor: number;
};

/** A length token in px, read from the page (one control's height bounds a side; an arrow key moves one step): the
 *  tokens are in rem, so a rem is the root's font size. */
export function tokenPx(element: Element, name: string, fallback: number): number {
  const raw = getComputedStyle(element).getPropertyValue(name).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  if (raw.endsWith('rem')) return value * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || fallback / value);
  return raw.endsWith('px') ? value : fallback;
}

export function SplitSash({ axis, index, first, second, style, arranger }: {
  axis: Axis;
  /** The first child's place among the container's shown children. */
  index: number;
  first: LayoutNode;
  second: LayoutNode;
  style: CSSProperties;
  arranger: Arranger;
}) {
  const held = useRef<Held | null>(null);
  /** The last press was a tap passed on to a control under the edge: two of them are no double-click on the edge. */
  const passed = useRef(false);
  const latest = useRef({ first, second, arranger, index });
  latest.current = { first, second, arranger, index };
  useEffect(() => () => { if (held.current) let_go(false); }, []);

  function take(handle: HTMLElement): Held | null {
    const container = handle.parentElement;
    if (!container) return null;
    const property = axis === 'row' ? 'gridTemplateColumns' : 'gridTemplateRows';
    const tracks = trackLengths(getComputedStyle(container)[property]);
    if (!tracks || tracks.length <= latest.current.index + 1) return null;
    const shell = (container.closest('.fm-shell') as HTMLElement | null) ?? container;
    return {
      pointerId: null, container, shell, property, inline: container.style[property], tracks, start: 0, delta: 0, moved: false,
      floor: tokenPx(container, '--size-control', 0),
    };
  }

  /** The line where the hand (or the keys) put it: written on the container alone. */
  function follow(h: Held, delta: number) {
    const { first: a, second: b, index: i } = latest.current;
    h.delta = clampDelta(delta, h.tracks[i]!, h.tracks[i + 1]!, a, b, h.floor);
    if (!h.delta && !h.moved) return;
    h.moved = true;
    const tracks = h.tracks.map((length, at) => (at === i ? length + h.delta : at === i + 1 ? length - h.delta : length));
    h.container.style[h.property] = tracks.map((length) => `${length}px`).join(' ');
  }

  function let_go(save: boolean) {
    const h = held.current;
    if (!h) return;
    held.current = null;
    h.finger?.();
    h.container.style[h.property] = h.inline;
    h.shell.removeAttribute('data-sizing');
    h.container.querySelectorAll(':scope > .fm-sash[data-dragging]').forEach((el) => el.removeAttribute('data-dragging'));
    if (!save || !h.moved || !h.delta) return;
    const { first: a, second: b, arranger: kept, index: i } = latest.current;
    kept.edit(splitEdits(a, b, h.tracks[i]! + h.delta, h.tracks[i + 1]! - h.delta));
  }

  function hold(handle: HTMLElement, pointerId: number | null, start: number): boolean {
    if (held.current) return false;
    const h = take(handle);
    if (!h) return false;
    h.pointerId = pointerId;
    h.start = start;
    held.current = h;
    handle.setAttribute('data-dragging', '');
    h.shell.setAttribute('data-sizing', axis);
    return true;
  }

  const coordinate = (e: PointerEvent) => (axis === 'row' ? e.clientX : e.clientY);
  const mine = (e: PointerEvent) => held.current !== null && held.current.pointerId === e.pointerId;

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if (!hold(e.currentTarget, e.pointerId, coordinate(e))) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    held.current!.finger = fingerEdge(e);
    held.current!.tap = edgeTap(e.currentTarget, e);
    passed.current = false;
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    if (!mine(e) || !held.current!.tap?.dragging(e)) return;
    // a few elements restyled; the browser lays out once a frame however many moves arrive
    follow(held.current!, coordinate(e) - held.current!.start);
  };
  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    if (!mine(e)) return;
    const tap = held.current!.tap;
    if (tap?.dragging(e)) follow(held.current!, coordinate(e) - held.current!.start);
    let_go(true);
    passed.current = !!tap?.pass(e);
  };
  const onPointerCancel = (e: PointerEvent<HTMLElement>) => { if (mine(e)) let_go(false); };

  const back = axis === 'row' ? 'ArrowLeft' : 'ArrowUp';
  const forth = axis === 'row' ? 'ArrowRight' : 'ArrowDown';
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && held.current?.pointerId === null) {
      e.preventDefault();
      let_go(false);
      return;
    }
    if (e.key !== back && e.key !== forth) return;
    e.preventDefault();
    if (!held.current && !hold(e.currentTarget, null, 0)) return;
    const h = held.current!;
    if (h.pointerId !== null) return;
    const step = tokenPx(h.container, '--space-4', 16) * (e.shiftKey ? 4 : 1);
    follow(h, h.delta + (e.key === forth ? step : -step));
  };
  const onKeyUp = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.key === back || e.key === forth) && held.current?.pointerId === null) let_go(true);
  };

  const names = `${titleOf(first)} and ${titleOf(second)}`;
  return (
    <span className="fm-sash" role="separator" tabIndex={0} aria-orientation={axis === 'row' ? 'vertical' : 'horizontal'}
      aria-label={`Resize ${names}`} title="Drag to resize; double-click for the usual sizes"
      data-sash-axis={axis} data-sash-side="start" data-sash-size="split" data-layout-sash={`${first.id} ${second.id}`} style={style}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel} onKeyDown={onKeyDown} onKeyUp={onKeyUp} onBlur={() => let_go(true)}
      onDoubleClick={() => { if (passed.current) return; let_go(false); latest.current.arranger.edit([{ op: 'size', id: first.id, size: null }, { op: 'size', id: second.id, size: null }]); }}>
      <span className="fm-sash-line" />
    </span>
  );
}
