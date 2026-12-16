import type { SurfacePoint } from "./surface-layout-model";

export interface PointerGesture {
  pointerId: number;
  point: SurfacePoint;
  remainder: SurfacePoint;
}

export interface PointerGestureStart extends SurfacePoint {
  pointerId: number;
  button: number;
  isPrimary: boolean;
}

export interface PointerGestureSample extends SurfacePoint {
  pointerId: number;
  buttons: number;
}

export interface PointerGestureAdvance {
  gesture: PointerGesture | null;
  delta: SurfacePoint | null;
}

function consumePointerGrid(
  raw: SurfacePoint,
  remainder: SurfacePoint,
  step: number,
): { delta: SurfacePoint; remainder: SurfacePoint } {
  const safeStep = Math.max(1, Math.round(step));
  const pending = { x: raw.x + remainder.x, y: raw.y + remainder.y };
  const delta = {
    x: Math.trunc(pending.x / safeStep) * safeStep,
    y: Math.trunc(pending.y / safeStep) * safeStep,
  };
  return {
    delta,
    remainder: { x: pending.x - delta.x, y: pending.y - delta.y },
  };
}

export function beginPointerGesture(sample: PointerGestureStart): PointerGesture | null {
  if (!sample.isPrimary || sample.button !== 0) return null;

  return {
    pointerId: sample.pointerId,
    point: { x: sample.x, y: sample.y },
    remainder: { x: 0, y: 0 },
  };
}

export function advancePointerGesture(
  gesture: PointerGesture | null,
  sample: PointerGestureSample,
  step: number,
): PointerGestureAdvance {
  if (!gesture) return { gesture: null, delta: null };
  if (sample.pointerId !== gesture.pointerId) return { gesture, delta: null };

  // Pointer capture is not guaranteed to deliver pointerup in every WebView.
  // A move sample with the primary button released is an authoritative end.
  if ((sample.buttons & 1) === 0) return { gesture: null, delta: null };

  const consumed = consumePointerGrid(
    {
      x: sample.x - gesture.point.x,
      y: sample.y - gesture.point.y,
    },
    gesture.remainder,
    step,
  );
  const nextGesture: PointerGesture = {
    pointerId: gesture.pointerId,
    point: { x: sample.x, y: sample.y },
    remainder: consumed.remainder,
  };
  const delta = consumed.delta.x === 0 && consumed.delta.y === 0
    ? null
    : consumed.delta;

  return { gesture: nextGesture, delta };
}
