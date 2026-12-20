// The desktop windows use the lifted FloatingSurface, including its portal, focus, Escape,
// gestures and layout store. The Vite preset connects its two internal imports to the adapters
// below. Other surfaces and touch devices pass straight through to the originals.
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { FloatingSurface as Surface } from '@/shared/web-ui/FloatingSurface';
import { InteractiveSurface as Frame } from '@/shared/web-ui/InteractiveSurface';
import { surfaceLayoutStorageKey, usePersistentSurfaceLayout as useLayout, type PersistentSurfaceLayoutOptions } from '@/shared/web-ui/use-persistent-surface-layout';
import { centerSurfaceRect, clampSurfaceRect, restoreSurfaceLayout, serializeSurfaceLayout, type SurfaceLayout, type SurfaceBounds, type SurfaceConstraints, type SurfacePoint, type ResizeEdge } from '@/shared/web-ui/surface-layout-model';
import { touchLayout } from './client-platform';
import { useFrameLatest } from './frame-latest';
import { CloseButton } from './CloseButton';

type Props = ComponentProps<typeof Surface> & { icon?: ReactNode; aside?: ReactNode };
type WindowOptions = Pick<Props, 'surfaceId' | 'icon' | 'aside' | 'onDismiss' | 'dismissible' | 'initialSize'> & {
  pane: Element | null;
  reset: { current: () => void };
  flush: { current: () => void };
};
const DesktopWindow = createContext<WindowOptions | null>(null);

export const desktopWindows = () => typeof document !== 'undefined' && !!document.body?.nodeType && !touchLayout();

export function FloatingSurface(props: Props) {
  const { surfaceId } = props;
  if (!desktopWindows() || !['voice-settings', 'handoff', 'setup', 'settings'].includes(surfaceId)) {
    return <DesktopWindow.Provider value={null}><Surface {...props} /></DesktopWindow.Provider>;
  }
  return <WindowSurface {...props} />;
}

function WindowSurface(props: Props) {
  const { surfaceId, icon, aside, onDismiss, dismissible } = props;
  const voice = surfaceId === 'voice-settings';
  const [pane] = useState(() => voice || surfaceId === 'handoff' ? document.activeElement?.closest('[data-tab-group-id]')
    ?? document.querySelector('[data-tab-group-id][data-focused]') : null);
  const reset = useRef(() => {});
  const flush = useRef(() => {});
  // Room for the longest download label next to its option, and the two-column voice list.
  const initialSize = voice ? { width: 672, height: 664 } : props.initialSize;
  const options = { surfaceId, pane, reset, flush, initialSize, icon, aside, onDismiss, dismissible };
  return <DesktopWindow.Provider value={options}>
    <div className="fm-window-anchor" onPointerUpCapture={() => flush.current()} onDoubleClick={event => {
      if ((event.target as Element).closest('.se-floating-surface__header') &&
          !(event.target as Element).closest('.se-interactive-surface__actions')) {
        event.stopPropagation();
        reset.current();
      }
    }}>
      <Surface {...props} initialSize={initialSize} dismissOnBackdrop={false}
        className={`fm-desktop-window ${props.className ?? ''}`}
        constraints={voice ? { minWidth: 520, minHeight: 320, maxWidth: 960, maxHeight: 820 } : props.constraints} />
    </div>
  </DesktopWindow.Provider>;
}

export function windowHome(size: SurfaceBounds, bounds: SurfaceBounds, constraints: SurfaceConstraints, pane?: DOMRect | null) {
  // Leave room to grab any edge, even when the usual size exceeds the window.
  const inset = 16;
  const area = { width: bounds.width - inset * 2, height: bounds.height - inset * 2 };
  const home = centerSurfaceRect(size, area, constraints);
  const x = pane ? pane.left + pane.width / 2 : bounds.width / 2;
  const y = pane ? pane.top + pane.height / 2 : bounds.height / 2;
  const fit = clampSurfaceRect({ ...home, x: Math.round(x - home.width / 2) - inset,
    y: Math.round(y - home.height / 2) - inset }, area, constraints);
  return { ...fit, x: fit.x + inset, y: fit.y + inset };
}

/** FloatingSurface starts with a provisional 1280×800. Restore against the actual viewport from
 * the first render, so a saved position on a larger screen survives reopening. */
export function usePersistentSurfaceLayout(options: PersistentSurfaceLayoutOptions) {
  const desktop = useContext(DesktopWindow);
  const id = desktop?.surfaceId;
  const size = desktop?.initialSize;
  const pane = desktop?.pane;
  const bounds = useMemo(() => desktop ? { width: window.innerWidth, height: window.innerHeight } : options.bounds,
    [id, options.bounds]);
  const home = useMemo(() => id && size ? {
    [id]: windowHome(size, bounds, options.constraints[id]!, pane?.getBoundingClientRect()),
  } : null, [id, size?.width, size?.height, pane, bounds, options.constraints]);
  // Only a gesture changes the user's rectangle. A temporary clamp (for example during
  // a window resize) never replaces it. The surface's external writer debounces moves
  // and flushes on close. A reset forgets the rectangle so home follows the next pane.
  const key = surfaceLayoutStorageKey(`desktop:${id}`);
  const [saved, setSaved] = useState(() => {
    try { return home ? localStorage.getItem(key) : null; } catch { return null; }
  });
  const limits = useMemo(() => {
    if (!id) return options.constraints;
    const rule = options.constraints[id]!;
    return { [id]: { ...rule, minWidth: Math.min(rule.minWidth, bounds.width - 32),
      minHeight: Math.min(rule.minHeight, bounds.height - 32) } };
  }, [id, options.constraints, bounds]);
  const defaults = useMemo(() => home ? restoreSurfaceLayout(saved, home, bounds, limits) : options.defaults,
    [saved, home, bounds, limits, options.defaults]);
  const layout = useLayout(home ? {
    ...options, bounds, defaults, constraints: limits, grid: undefined,
    externalPersistence: {
      authorityKey: key,
      onChange: async (value: SurfaceLayout) => {
        const serialized = serializeSurfaceLayout(value);
        setSaved(serialized);
        localStorage.setItem(key, serialized);
      },
      onReset: async () => {
        setSaved(null);
        localStorage.removeItem(key);
      },
    },
  } : options);
  const reset = desktop?.reset;
  useLayoutEffect(() => {
    if (reset) reset.current = layout.resetLayout;
  }, [reset, layout.resetLayout]);
  // The writer can still be waiting for a pause when the outer window shrinks.
  if (!id) return layout;
  return { ...layout, layout: { [id]: clampSurfaceRect(layout.layout[id]!, bounds, limits[id]!) } };
}

type FrameProps = ComponentProps<typeof Frame>;

export function InteractiveSurface(props: FrameProps) {
  const desktop = useContext(DesktopWindow);
  return desktop ? <WindowFrame {...props} desktop={desktop} /> : <Frame {...props} />;
}

/** Only touch gets a static title on compact screens. Keep the existing headings and controls. */
function WindowFrame({ desktop, ...props }: FrameProps & { desktop: WindowOptions }) {
  const { icon, aside, dismissible, onDismiss } = desktop;
  const pending = useRef<SurfacePoint>({ x: 0, y: 0 });
  const dragFrame = useFrameLatest<ResizeEdge | null>(edge => {
    const delta = pending.current;
    pending.current = { x: 0, y: 0 };
    if (edge) props.onResize(edge, delta);
    else props.onMove(delta);
  });
  useLayoutEffect(() => { desktop.flush.current = dragFrame.flush; }, [desktop.flush, dragFrame]);
  const drag = (edge: ResizeEdge | null, by: SurfacePoint) => {
    pending.current.x += by.x;
    pending.current.y += by.y;
    dragFrame.push(edge);
  };
  return <Frame {...props} movable resizable pointerStep={1}
    onMove={by => drag(null, by)} onResize={drag}
    chromeClassName={`${props.chromeClassName} fm-window-head fm-surface-head`}
    moveHandleContent={icon ? <span className="fm-window-title fm-surface-title">{icon}{props.label}</span> : props.moveHandleContent}
    actions={icon ? <>{aside}{dismissible !== false && <CloseButton onClose={onDismiss} />}</> : props.actions} />;
}
