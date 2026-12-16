// fire (new): every door offers agents commands. Fire mounts its own surface (packages/fire-floor/src/FireSurface.tsx:
// split panes); any other door mounts this one component inside its chat lifecycle provider and gets the same things:
// the page's command socket (useSurfaceBridge), the window's controls walk, the shared door actions (door-actions.ts:
// chats, roles, voice, themes, undo, the read-back), its layout's layout.read/switch/clone when it has a layout store,
// and its own actions, made with the same kit. A door with one chat in front passes the chat it
// shows and how to show another; undo puts that chat back, and the layout before.
import { useEffect, useRef } from 'react';
import type { OrcaTree } from '@elmo/orca-client/orca-tree';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { frameView, layoutActions } from '@elmo/layout/actions';
import type { FrameSnap, LayoutStore } from '@elmo/layout/store';
import { setBrief, type SurfaceAction } from './actions';
import { useSurfaceActions, useSurfaceBridge, useSurfaceControlActions } from './bridge';
import { makeDoorActions, type DoorKit, type DoorUndo } from './door-actions';

export type DoorSurfaceProps = {
  /** The door's name, as the engine knows it ('myapp'). */
  door: string;
  /** Its name in a sentence ('My App'). */
  label: string;
  tree: OrcaTree | null;
  refreshTree: () => Promise<void>;
  /** The chat in front, or null. */
  selectedId: string | null;
  /** Show a chat in front, as a click on its row does. */
  select: (sessionId: string) => void;
  /** The door's layouts (@elmo/layout/store), when it draws its own: layout.read, layout.switch, layout.clone. */
  layouts?: LayoutStore;
  /** The door's own part of view.read. */
  view?: () => Record<string, unknown>;
  /** The door's own actions, made with the kit (door-actions.ts), read once at mount. */
  own?: (kit: DoorKit<DoorSnap>) => readonly SurfaceAction[];
  /** The door's brief for its agents (how to serve in it), read at each discover: the window tool gives it to every agent app. */
  brief?: () => string;
};

/** What the door's undo puts back: the chat in front and the layout shown. */
export type DoorSnap = { selected: string | null; frame?: FrameSnap };
type Snap = DoorSnap;

/** Mount inside the door's ChatLifecycleProvider. Renders nothing. */
export function DoorSurface(props: DoorSurfaceProps) {
  const lifecycle = useChatLifecycle();
  const latest = useRef({ ...props, lifecycle });
  latest.current = { ...props, lifecycle };
  const undos = useRef<DoorUndo<Snap>[]>([]);
  useSurfaceBridge(true);
  useSurfaceControlActions(props.door);
  useSurfaceActions(() => doorSurfaceActions(() => latest.current, undos));
  const briefs = !!props.brief;
  useEffect(() => (briefs ? setBrief(() => latest.current.brief?.() ?? '') : undefined), [briefs]);
  return null;
}

function doorSurfaceActions(now: () => DoorSurfaceProps & { lifecycle: ReturnType<typeof useChatLifecycle> },
  undos: { current: DoorUndo<Snap>[] }): SurfaceAction[] {
  const first = now();
  const layouts = first.layouts;
  const { actions, kit } = makeDoorActions<Snap>({
    door: first.door,
    label: first.label,
    tree: () => now().tree,
    refreshTree: () => now().refreshTree(),
    lifecycle: () => now().lifecycle,
    bringToFront: (sessionId) => now().select(sessionId),
    inFront: (sessionId) => now().selectedId === sessionId,
    whereIs: (sessionId) => (now().selectedId === sessionId ? 'in front' : ''),
    layoutView: () => ({ ...(layouts ? { frame: frameView(layouts) } : {}), front: now().selectedId, ...(now().view?.() ?? {}) }),
    chatPlace: (sessionId) => ({ front: now().selectedId === sessionId }),
    snapshot: () => ({ selected: now().selectedId }),
    restore: ({ selected, frame }) => {
      if (selected && selected !== now().selectedId) now().select(selected);
      if (frame && layouts) layouts.restore(frame);
    },
  }, undos);
  return [
    ...actions,
    ...(layouts ? layoutActions({
      store: layouts, label: first.label, view: kit.view,
      remember: (label, frame) => kit.remember(label, { selected: now().selectedId, frame }),
    }) : []),
    ...(first.own?.(kit) ?? []),
  ];
}
