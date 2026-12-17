// A workspace group's frame (window-groups.ts: Orca's windows drawn side by side in Fire's one window): a thin header
// naming what it shows, as the sidebar names its block, and its panes. With several groups each is framed and the
// focused one is outlined in the accent, a line over the whole group, so it is clear which panes belong together. A group beside the main one has a close, Orca's
// Move Back to Main Window; a bot's group has its page's show/hide there too (Orca's title-bar toggle). A press on the header makes the group the focused one.
// A phone draws no header and no line (window-group-frame.css): it shows one chat, and the side panel opens the others.
// With several groups the header is the group's handle (window-group-drag.ts): hovered it grows a little and fills with
// the accent, pressed it stays so (selected), dragged it carries the group beside another, whose landing half shows.
import { memo, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { X } from '@phosphor-icons/react';
import TabGroupDropOverlay from '@elmo/transcript/orca/components/tab-group/TabGroupDropOverlay';
import type { GroupSide } from './window-group-drag';
import './window-group-frame.css';

export type GroupStripHandlers = {
  onPointerDown: (key: string, event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

export const WindowGroupFrame = memo(function WindowGroupFrame({ groupKey, name, framed, focused, onFocus, onClose, tools,
  selected, dragging, dropSide, strip, children }: {
  groupKey: string;
  name: string;
  /** More than one group: each draws its frame. */
  framed: boolean;
  focused: boolean;
  onFocus: (key: string) => void;
  /** Move Back (a group beside the main one). */
  onClose?: (key: string) => void;
  /** What the group shows has its own controls on the tab (a bot's page toggle). */
  tools?: ReactNode;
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
  return (
    <section className="fm-window-group" data-window-group={groupKey} data-framed={framed || undefined}
      data-focused={framed && focused ? '' : undefined} data-selected={framed && selected ? '' : undefined}
      data-dragging={dragging || undefined} aria-label={name}>
      <header className="fm-window-group-head"
        onPointerDown={(event) => { onFocus(groupKey); if (framed) strip?.onPointerDown(groupKey, event); }}
        onPointerMove={framed ? strip?.onPointerMove : undefined} onPointerUp={framed ? strip?.onPointerUp : undefined}
        onPointerCancel={framed ? strip?.onPointerCancel : undefined}>
        <span className="fm-window-group-name" title={name}>{name}</span>
        {tools}
        {onClose ? (
          <button type="button" className="fm-ws-action fm-window-group-close" aria-label={`Move ${name} back`} title="Move back"
            onPointerDown={(event) => event.stopPropagation()} onClick={() => onClose(groupKey)}>
            <X aria-hidden="true" />
          </button>
        ) : null}
      </header>
      <div className="fm-window-group-body">{children}</div>
      {/* The focused group's line, drawn over everything in it (window-group-frame.css). */}
      {framed && focused ? <div className="fm-window-group-outline" aria-hidden="true" /> : null}
      {dropSide ? <TabGroupDropOverlay zone={dropSide} /> : null}
    </section>
  );
});
