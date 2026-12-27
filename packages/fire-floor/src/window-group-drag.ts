// A workspace group moved by its name strip. Hovered, the
// strip fills with the accent. A press on a strip selects its group; dragged past a few
// pixels, the group under the pointer shows where it would land, the half on the side nearest the pointer, as Orca's
// pane edge drop shows a tab's (TabGroupDropOverlay); released there, the group moves (window-groups.ts moveGroup).
// A finger rests on the strip first, as on a tab (@elmo/ui/finger-hold); a swipe scrolls the groups.
// A press anywhere else, or Escape, lets the selection go. Orca has no move for its groups inside one window: its groups
// are the system's windows, moved by their title bars; this is that, inside Fire's one window.
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { fingerLift, type FingerLift } from '@elmo/ui/finger-hold';
import { useFrameLatest } from '@elmo/ui/frame-latest';

export type GroupSide = 'left' | 'right' | 'up' | 'down';
export type GroupDrop = { key: string; target: string | null; side: GroupSide | null };

/** Pixels the pointer travels before a press on a strip becomes a drag (a click stays a click). */
const DRAG_START = 4;

/** The side of a box nearest a point, by share of the box (the nearest edge). */
export function nearestSide(box: { left: number; top: number; width: number; height: number }, x: number, y: number): GroupSide {
  const rx = (x - box.left) / Math.max(1, box.width);
  const ry = (y - box.top) / Math.max(1, box.height);
  const sides: [GroupSide, number][] = [['left', rx], ['right', 1 - rx], ['up', ry], ['down', 1 - ry]];
  return sides.reduce((best, next) => (next[1] < best[1] ? next : best))[0];
}

type Press = { key: string; pointerId: number; x: number; y: number; moving: boolean; lift: FingerLift;
  boxes: { key: string; box: DOMRect }[] };

export function useGroupDrag(onMove: (key: string, beside: string, side: GroupSide) => void) {
  const [selected, setSelected] = useState<string | null>(null);
  const [drop, setDrop] = useState<GroupDrop | null>(null);
  const press = useRef<Press | null>(null);
  const dropFrame = useFrameLatest<GroupDrop | null>((value) => setDrop(value));

  // The selection goes with a press outside every strip, or Escape.
  useEffect(() => {
    if (!selected) return;
    const away = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.('.fm-window-group-head')) setSelected(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null); };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', escape); };
  }, [selected]);

  const onPointerDown = useCallback((key: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    setSelected(key);
    const groups = event.currentTarget.closest('.fm-window-groups');
    // The groups' boxes, read once per press: nothing moves under a drag but the indicator.
    const boxes = [...(groups?.querySelectorAll<HTMLElement>('[data-window-group]') ?? [])]
      .map((el) => ({ key: el.dataset.windowGroup!, box: el.getBoundingClientRect() }));
    press.current = { key, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moving: false, boxes, lift: fingerLift(event.nativeEvent) };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, []);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.pointerId !== event.pointerId) return;
    if (!p.lift.carries(event)) return;
    if (!p.moving && Math.hypot(event.clientX - p.x, event.clientY - p.y) < DRAG_START) return;
    p.moving = true;
    const over = p.boxes.find(({ box }) => event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom);
    const target = over && over.key !== p.key ? over : null;
    dropFrame.push({ key: p.key, target: target?.key ?? null, side: target ? nearestSide(target.box, event.clientX, event.clientY) : null });
  }, [dropFrame]);

  const end = useCallback((event: ReactPointerEvent<HTMLElement>, commit: boolean) => {
    const p = press.current;
    if (!p || p.pointerId !== event.pointerId) return;
    press.current = null;
    p.lift.end();
    dropFrame.cancel();
    setDrop(null);
    if (!commit || !p.moving) return;
    const over = p.boxes.find(({ box }) => event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom);
    if (over && over.key !== p.key) onMove(p.key, over.key, nearestSide(over.box, event.clientX, event.clientY));
  }, [dropFrame, onMove]);

  return {
    selected,
    drop,
    strip: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => end(event, true),
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => end(event, false),
    },
  };
}
