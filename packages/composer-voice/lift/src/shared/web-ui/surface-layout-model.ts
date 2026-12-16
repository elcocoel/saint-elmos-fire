export const SURFACE_LAYOUT_VERSION = 2;
export const DEFAULT_SURFACE_GRID = Object.freeze({ x: 20, y: 20 });

export type ResizeEdge =
  | "north"
  | "east"
  | "south"
  | "west"
  | "north-east"
  | "south-east"
  | "south-west"
  | "north-west";

export interface SurfacePoint {
  x: number;
  y: number;
}

export interface SurfaceBounds {
  width: number;
  height: number;
}

export interface SurfaceGrid {
  x: number;
  y: number;
}

export interface SurfaceRect extends SurfacePoint {
  width: number;
  height: number;
}

export interface SurfaceConstraints {
  minWidth: number;
  minHeight: number;
  maxWidth?: number;
  maxHeight?: number;
}

export type SurfaceLayout = Record<string, SurfaceRect>;
export type SurfaceConstraintMap = Record<string, SurfaceConstraints>;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizedLimits(
  bounds: SurfaceBounds,
  constraints: SurfaceConstraints,
  grid?: SurfaceGrid,
): Required<SurfaceConstraints> {
  const availableWidth = Math.max(1, finite(bounds.width, 1));
  const availableHeight = Math.max(1, finite(bounds.height, 1));
  let minWidth = clamp(finite(constraints.minWidth, 1), 1, availableWidth);
  let minHeight = clamp(finite(constraints.minHeight, 1), 1, availableHeight);
  let maxWidth = clamp(
    finite(constraints.maxWidth, availableWidth),
    minWidth,
    availableWidth,
  );
  let maxHeight = clamp(
    finite(constraints.maxHeight, availableHeight),
    minHeight,
    availableHeight,
  );
  if (grid) {
    const stepX = normalizedStep(grid.x);
    const stepY = normalizedStep(grid.y);
    minWidth = Math.min(availableWidth, Math.ceil(minWidth / stepX) * stepX);
    minHeight = Math.min(availableHeight, Math.ceil(minHeight / stepY) * stepY);
    maxWidth = Math.max(minWidth, Math.floor(maxWidth / stepX) * stepX);
    maxHeight = Math.max(minHeight, Math.floor(maxHeight / stepY) * stepY);
  }
  return { minWidth, minHeight, maxWidth, maxHeight };
}

function normalizedStep(value: number): number {
  return Math.max(1, Math.round(finite(value, 1)));
}

function snap(value: number, step: number): number {
  return Math.round(finite(value, 0) / step) * step;
}

export function resizeBoundaryWidth(
  width: number,
  delta: number,
  options: {
    min: number;
    max: number;
    edge: "left" | "right";
    step?: number;
  },
): number {
  const step = normalizedStep(options.step ?? DEFAULT_SURFACE_GRID.x);
  const minimum = Math.min(finite(options.min, 1), finite(options.max, 1));
  const maximum = Math.max(finite(options.min, 1), finite(options.max, 1));
  const direction = options.edge === "left" ? -1 : 1;
  return clamp(snap(finite(width, minimum) + finite(delta, 0) * direction, step), minimum, maximum);
}

export function restoreBoundaryWidth(
  stored: string | null,
  fallback: number,
  options: { min: number; max: number; step?: number },
): number {
  const minimum = Math.min(finite(options.min, 1), finite(options.max, 1));
  const maximum = Math.max(finite(options.min, 1), finite(options.max, 1));
  const step = normalizedStep(options.step ?? DEFAULT_SURFACE_GRID.x);
  const safeFallback = clamp(snap(finite(fallback, minimum), step), minimum, maximum);
  if (stored === null || stored.trim() === "") return safeFallback;
  const candidate = Number(stored);
  if (!Number.isFinite(candidate) || candidate < minimum || candidate > maximum) return safeFallback;
  return clamp(snap(candidate, step), minimum, maximum);
}

export function resizeBoundaryHeight(
  height: number,
  delta: number,
  options: {
    min: number;
    max: number;
    edge: "top" | "bottom";
    step?: number;
  },
): number {
  const step = normalizedStep(options.step ?? DEFAULT_SURFACE_GRID.y);
  const minimum = Math.min(finite(options.min, 1), finite(options.max, 1));
  const maximum = Math.max(finite(options.min, 1), finite(options.max, 1));
  const direction = options.edge === "top" ? -1 : 1;
  return clamp(snap(finite(height, minimum) + finite(delta, 0) * direction, step), minimum, maximum);
}

export function restoreBoundaryHeight(
  stored: string | null,
  fallback: number,
  options: { min: number; max: number; step?: number },
): number {
  const minimum = Math.min(finite(options.min, 1), finite(options.max, 1));
  const maximum = Math.max(finite(options.min, 1), finite(options.max, 1));
  const step = normalizedStep(options.step ?? DEFAULT_SURFACE_GRID.y);
  const safeFallback = clamp(snap(finite(fallback, minimum), step), minimum, maximum);
  if (stored === null || stored.trim() === "") return safeFallback;
  const candidate = Number(stored);
  if (!Number.isFinite(candidate) || candidate < minimum || candidate > maximum) return safeFallback;
  return clamp(snap(candidate, step), minimum, maximum);
}

function snappedDelta(delta: SurfacePoint, grid?: SurfaceGrid): SurfacePoint {
  if (!grid) return { x: finite(delta.x, 0), y: finite(delta.y, 0) };
  return {
    x: snap(delta.x, normalizedStep(grid.x)),
    y: snap(delta.y, normalizedStep(grid.y)),
  };
}

function hasHorizontalEdge(edge: ResizeEdge, direction: "east" | "west"): boolean {
  return edge === direction || edge.endsWith(direction);
}

function hasVerticalEdge(edge: ResizeEdge, direction: "north" | "south"): boolean {
  return edge === direction || edge.startsWith(direction);
}

function isSurfaceRect(value: unknown): value is SurfaceRect {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<SurfaceRect>;
  return [candidate.x, candidate.y, candidate.width, candidate.height].every(
    (part) => typeof part === "number" && Number.isFinite(part),
  );
}

export function clampSurfaceRect(
  rect: SurfaceRect,
  bounds: SurfaceBounds,
  constraints: SurfaceConstraints,
  grid?: SurfaceGrid,
): SurfaceRect {
  const limits = normalizedLimits(bounds, constraints, grid);
  const stepX = grid ? normalizedStep(grid.x) : 1;
  const stepY = grid ? normalizedStep(grid.y) : 1;
  const width = clamp(
    grid ? snap(rect.width, stepX) : finite(rect.width, limits.minWidth),
    limits.minWidth,
    limits.maxWidth,
  );
  const height = clamp(
    grid ? snap(rect.height, stepY) : finite(rect.height, limits.minHeight),
    limits.minHeight,
    limits.maxHeight,
  );
  const availableX = Math.max(0, bounds.width - width);
  const availableY = Math.max(0, bounds.height - height);
  const maxX = grid ? Math.floor(availableX / stepX) * stepX : availableX;
  const maxY = grid ? Math.floor(availableY / stepY) * stepY : availableY;
  return {
    x: clamp(grid ? snap(rect.x, stepX) : finite(rect.x, 0), 0, maxX),
    y: clamp(grid ? snap(rect.y, stepY) : finite(rect.y, 0), 0, maxY),
    width,
    height,
  };
}

function surfacesCollide(a: SurfaceRect, b: SurfaceRect, gap: number): boolean {
  const safeGap = Math.max(0, finite(gap, 0));
  return (
    a.x < b.x + b.width + safeGap &&
    a.x + a.width + safeGap > b.x &&
    a.y < b.y + b.height + safeGap &&
    a.y + a.height + safeGap > b.y
  );
}

function collidesWithAny(
  rect: SurfaceRect,
  obstacles: readonly SurfaceRect[],
  gap: number,
): boolean {
  return obstacles.some((obstacle) => surfacesCollide(rect, obstacle, gap));
}

export function moveSurfaceRect(
  rect: SurfaceRect,
  delta: SurfacePoint,
  bounds: SurfaceBounds,
  constraints: SurfaceConstraints,
  grid?: SurfaceGrid,
  obstacles: readonly SurfaceRect[] = [],
  collisionGap = 0,
): SurfaceRect {
  const current = clampSurfaceRect(rect, bounds, constraints, grid);
  const travel = snappedDelta(delta, grid);
  const stepX = grid ? normalizedStep(grid.x) : Math.max(1, Math.abs(travel.x));
  const stepY = grid ? normalizedStep(grid.y) : Math.max(1, Math.abs(travel.y));
  const steps = Math.max(
    1,
    Math.ceil(Math.abs(travel.x) / stepX),
    Math.ceil(Math.abs(travel.y) / stepY),
  );
  let lastFree = current;
  for (let index = 1; index <= steps; index += 1) {
    const candidate = clampSurfaceRect(
      {
        ...current,
        x: current.x + (travel.x * index) / steps,
        y: current.y + (travel.y * index) / steps,
      },
      bounds,
      constraints,
      grid,
    );
    if (collidesWithAny(candidate, obstacles, collisionGap)) break;
    lastFree = candidate;
  }
  return lastFree;
}

function resizeSurfaceRectUnchecked(
  rect: SurfaceRect,
  edge: ResizeEdge,
  delta: SurfacePoint,
  bounds: SurfaceBounds,
  constraints: SurfaceConstraints,
  grid?: SurfaceGrid,
): SurfaceRect {
  const current = clampSurfaceRect(rect, bounds, constraints, grid);
  const limits = normalizedLimits(bounds, constraints, grid);
  const travel = snappedDelta(delta, grid);
  const stepX = grid ? normalizedStep(grid.x) : 1;
  const stepY = grid ? normalizedStep(grid.y) : 1;
  let left = current.x;
  let top = current.y;
  let right = current.x + current.width;
  let bottom = current.y + current.height;

  if (hasHorizontalEdge(edge, "west")) {
    left = clamp(
      left + travel.x,
      Math.max(0, right - limits.maxWidth),
      right - limits.minWidth,
    );
    if (grid) left = snap(left, stepX);
  } else if (hasHorizontalEdge(edge, "east")) {
    right = clamp(
      right + travel.x,
      left + limits.minWidth,
      Math.min(bounds.width, left + limits.maxWidth),
    );
    if (grid) right = snap(right, stepX);
  }

  if (hasVerticalEdge(edge, "north")) {
    top = clamp(
      top + travel.y,
      Math.max(0, bottom - limits.maxHeight),
      bottom - limits.minHeight,
    );
    if (grid) top = snap(top, stepY);
  } else if (hasVerticalEdge(edge, "south")) {
    bottom = clamp(
      bottom + travel.y,
      top + limits.minHeight,
      Math.min(bounds.height, top + limits.maxHeight),
    );
    if (grid) bottom = snap(bottom, stepY);
  }

  return clampSurfaceRect(
    { x: left, y: top, width: right - left, height: bottom - top },
    bounds,
    constraints,
    grid,
  );
}

export function resizeSurfaceRect(
  rect: SurfaceRect,
  edge: ResizeEdge,
  delta: SurfacePoint,
  bounds: SurfaceBounds,
  constraints: SurfaceConstraints,
  grid?: SurfaceGrid,
  obstacles: readonly SurfaceRect[] = [],
  collisionGap = 0,
): SurfaceRect {
  const current = clampSurfaceRect(rect, bounds, constraints, grid);
  const travel = snappedDelta(delta, grid);
  const stepX = grid ? normalizedStep(grid.x) : Math.max(1, Math.abs(travel.x));
  const stepY = grid ? normalizedStep(grid.y) : Math.max(1, Math.abs(travel.y));
  const steps = Math.max(
    1,
    Math.ceil(Math.abs(travel.x) / stepX),
    Math.ceil(Math.abs(travel.y) / stepY),
  );
  let lastFree = current;
  for (let index = 1; index <= steps; index += 1) {
    const candidate = resizeSurfaceRectUnchecked(
      current,
      edge,
      { x: (travel.x * index) / steps, y: (travel.y * index) / steps },
      bounds,
      constraints,
      grid,
    );
    if (collidesWithAny(candidate, obstacles, collisionGap)) break;
    lastFree = candidate;
  }
  return lastFree;
}

export function restoreSurfaceLayout(
  raw: string | null,
  defaults: SurfaceLayout,
  bounds: SurfaceBounds,
  constraints: SurfaceConstraintMap,
  grid?: SurfaceGrid,
  collisionGap = 0,
): SurfaceLayout {
  let stored: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as {
        version?: unknown;
        surfaces?: unknown;
      };
      if (
        parsed.version === SURFACE_LAYOUT_VERSION &&
        parsed.surfaces &&
        typeof parsed.surfaces === "object"
      ) {
        stored = parsed.surfaces as Record<string, unknown>;
      }
    } catch {
      stored = {};
    }
  }

  const restored = Object.fromEntries(
    Object.entries(defaults).map(([id, fallback]) => {
      const candidate = isSurfaceRect(stored[id]) ? stored[id] : fallback;
      const rule = constraints[id] ?? {
        minWidth: 1,
        minHeight: 1,
        maxWidth: bounds.width,
        maxHeight: bounds.height,
      };
      return [id, clampSurfaceRect(candidate, bounds, rule, grid)];
    }),
  );
  const entries = Object.values(restored);
  for (let index = 0; index < entries.length; index += 1) {
    if (collidesWithAny(entries[index], entries.slice(index + 1), collisionGap)) {
      return Object.fromEntries(
        Object.entries(defaults).map(([id, fallback]) => [
          id,
          clampSurfaceRect(
            fallback,
            bounds,
            constraints[id] ?? { minWidth: 1, minHeight: 1 },
            grid,
          ),
        ]),
      );
    }
  }
  return restored;
}

export function serializeSurfaceLayout(layout: SurfaceLayout): string {
  return JSON.stringify({
    version: SURFACE_LAYOUT_VERSION,
    surfaces: layout,
  });
}

export function centerSurfaceRect(
  size: Pick<SurfaceRect, "width" | "height">,
  bounds: SurfaceBounds,
  constraints: SurfaceConstraints,
  grid?: SurfaceGrid,
): SurfaceRect {
  const centered = clampSurfaceRect(
    { x: 0, y: 0, width: size.width, height: size.height },
    bounds,
    constraints,
    grid,
  );
  return clampSurfaceRect(
    {
      ...centered,
      x: Math.max(0, (bounds.width - centered.width) / 2),
      y: Math.max(0, (bounds.height - centered.height) / 2),
    },
    bounds,
    constraints,
    grid,
  );
}

export function surfaceLayoutHeight(
  layout: SurfaceLayout,
  bottomPadding: number,
  minimum: number,
): number {
  let lowestEdge = 0;
  for (const rect of Object.values(layout)) {
    lowestEdge = Math.max(lowestEdge, rect.y + rect.height);
  }
  return Math.max(minimum, lowestEdge + Math.max(0, bottomPadding));
}
