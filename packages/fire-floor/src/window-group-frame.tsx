// A workspace group's frame (window-groups.ts: Orca's windows drawn side by side in Fire's one window): a thin header
// naming what it shows, as the sidebar names its block, and its panes. With several groups each is framed and the
// focused one is outlined in the accent, a line over the whole group, so it is clear which panes belong together. Every group has a close, Orca's
// Move Back to Main Window; the button of a bot's page is at the end of its tab row (BotGroupSurface.tsx). A press on the header makes the group the focused one.
// A phone draws no header and no line (window-group-frame.css): it shows one chat, and the side panel opens the others.
// With several groups the header is the group's handle (window-group-drag.ts): hovered it grows a little and fills with
// the accent, pressed it stays so (selected), dragged it carries the group beside another, whose landing half shows.
// When the window can't hold every group at its panes' minimum the groups scroll sideways (window-group-frame.css), and
// the group that takes focus (a chat opened, the voice going there) scrolls into view, whole, on a snap point. On
// touch its chat in use also comes back whole when another chat opens there and when the row gets narrower (useChatInView).
import { memo, useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { X } from '@phosphor-icons/react';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import TabGroupDropOverlay from '@elmo/transcript/orca/components/tab-group/TabGroupDropOverlay';
import type { GroupSide } from './window-group-drag';
import { touchLayout } from '@elmo/ui/client-platform';
import { keepInView, revealInRow, revealInUse } from './group-snap';
import './window-group-frame.css';

export type GroupStripHandlers = {
  onPointerDown: (key: string, event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

/** On touch: the chat in use of a group (or of a row of panes) comes back whole when another opens there and when the row
 *  gets narrower. With a mouse the row rests on its groups' starts, and only there. */
function useChatInView(at: RefObject<HTMLElement | null>, focused: boolean, front: string | null | undefined): void {
  useEffect(() => { if (focused && at.current && touchLayout()) revealInUse(at.current); }, [at, focused, front]);
  useEffect(() => (focused && at.current && touchLayout() ? keepInView(at.current) : undefined), [at, focused]);
}

export const WindowGroupFrame = memo(function WindowGroupFrame({ groupKey, name, framed, focused, front, onFocus, onClose,
  selected, dragging, dropSide, strip, children }: {
  groupKey: string;
  name: string;
  /** More than one group: each draws its frame. */
  framed: boolean;
  focused: boolean;
  /** The tab in front in its focused pane. */
  front?: string | null;
  onFocus: (key: string) => void;
  /** Move Back. */
  onClose?: (key: string) => void;
  /** The strip was pressed: it stays filled. */
  selected?: boolean;
  /** The group is being dragged by its strip. */
  dragging?: boolean;
  /** Another group dragged over this one: the side it would land on. */
  dropSide?: GroupSide | null;
  /** The strip as the group's handle (several groups). */
  strip?: GroupStripHandlers;
  children: ReactNode;
}) {
  const frame = useRef<HTMLElement>(null);
  useEffect(() => {
    const group = frame.current;
    if (!framed || !focused || !group) return;
    const reveal = () => (touchLayout() ? revealInUse(group) : revealInRow(group));
    reveal();
    // A group that widens while focused (a bot's page arriving beside its chat) is brought into view whole again.
    if (typeof ResizeObserver === 'undefined') return;
    let width = -1;
    const watch = new ResizeObserver(([entry]) => {
      const now = entry?.contentRect.width ?? width;
      if (width >= 0 && now > width) reveal();
      width = now;
    });
    watch.observe(group);
    return () => watch.disconnect();
  }, [framed, focused]);
  useChatInView(frame, focused, front);
  return (
    <section ref={frame} className="fm-window-group" data-window-group={groupKey} data-framed={framed || undefined}
      data-focused={framed && focused ? '' : undefined} data-selected={framed && selected ? '' : undefined}
      data-dragging={dragging || undefined} aria-label={name}>
      <header className="fm-window-group-head" {...framed ? FINGER_HOLD : undefined}
        onPointerDown={(event) => { onFocus(groupKey); if (framed) strip?.onPointerDown(groupKey, event); }}
        onPointerMove={framed ? strip?.onPointerMove : undefined} onPointerUp={framed ? strip?.onPointerUp : undefined}
        onPointerCancel={framed ? strip?.onPointerCancel : undefined}>
        <span className="fm-window-group-name" title={name}>{name}</span>
        {onClose ? (
          <button type="button" className="fm-ws-action fm-window-group-close" aria-label={`Move ${name} back`} title="Move back"
            onPointerDown={(event) => event.stopPropagation()} onClick={() => onClose(groupKey)}>
            <X aria-hidden="true" />
          </button>
        ) : null}
      </header>
      <div className="fm-window-group-body">{children}</div>
      {/* The line around the focused group, or the one whose strip is pointed at, over everything in it (window-group-frame.css). */}
      {framed ? <div className="fm-window-group-outline" aria-hidden="true" /> : null}
      {dropSide ? <TabGroupDropOverlay zone={dropSide} /> : null}
    </section>
  );
});

/** A row of panes with no group around it (no workspace yet): its chat in use comes back whole in the same way. */
export function PanesInView({ front, children }: { front: string | null; children: ReactNode }) {
  const panes = useRef<HTMLDivElement>(null);
  useChatInView(panes, true, front);
  return <div ref={panes} className="fm-panes flex min-h-0 min-w-0 flex-1 overflow-hidden">{children}</div>;
}
