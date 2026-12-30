// Ported in part from stablyai/orca @ ccd4592: src/renderer/src/components/tab-bar/SortableTabContextMenu.tsx (a tab's
//   right-click menu: rows of an icon and a label, separators between groups, at least 13rem wide, opened at the
//   pointer and kept inside the window).
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (a chat can disappear from view without being stopped):
//   1. Orca's "Close" row is Fire's "Hide" (for a chat in the hidden fold, "Show"): the chat keeps running.
//      "Stop and close" (Orca's close, asked first when the chat works) is its own row, after a separator.
//   2. Split, pin, copy id, rename, colour and "Close Others" are not ported: a pane holds chats only, and they were
//      not asked for.
//   3. The side panel's chat rows (ordinary and hidden) open the same menu.
//   4. Radix's ContextMenu becomes a small menu in our tokens (the "+" menu's pattern, tab-bar-new-chat.css), in a
//      portal on <body> so no strip or panel clips it. Keys: the first row takes focus; ArrowUp/ArrowDown/Home/End
//      move; Enter chooses; Escape, a click away, a resize or leaving the window closes it. After a choice nothing
//      keeps keyboard focus, so a held Space stays push-to-talk.
//   5. Phosphor icons for lucide's; English labels (no i18n).
//   6. Rename by hand: Orca's "Change Title" row is ported (ChatLifecycle.tsx). A row can be greyed with a
//      quiet second line (`detail`): another app's chat whose app doesn't offer it shows that app's own words there,
//      as Orca greys an agent that isn't installed. A greyed row is passed over by the keys and does nothing.
'use client';

import { useDismiss } from '@elmo/ui/dismiss';
import { menuEnd } from '@elmo/ui/signs-edge';
import { CornerClose } from '@elmo/ui/SurfaceHead';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type ChatMenuEntry =
  | Readonly<{ key: string; label: string; icon: ReactNode; onSelect: () => void }>
  | Readonly<{ key: string; label: string; icon: ReactNode; disabled: true; detail: string }>
  | Readonly<{ key: string; palette: readonly (readonly [string, string | null])[]; color: string | null; onSelect: (color: string | null) => void }>
  | 'separator';

const ACTIVE_ROW = '[role="menuitem"]:not([aria-disabled="true"]), [role="menuitemradio"]';

const EDGE = 8; // px kept between the menu and the window's edge

export function ChatMenu({
  at,
  items,
  onClose,
}: {
  at: Readonly<{ x: number; y: number }>;
  items: readonly ChatMenuEntry[];
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ left: at.x, top: at.y });
  useLayoutEffect(() => {
    const box = root.current?.getBoundingClientRect();
    const width = box?.width ?? 0;
    const height = box?.height ?? 0;
    setPlace({
      left: Math.max(EDGE, Math.min(at.x, menuEnd(at.y) - width - EDGE)),
      top: Math.max(EDGE, Math.min(at.y, window.innerHeight - height - EDGE)),
    });
    root.current?.querySelector<HTMLButtonElement>(ACTIVE_ROW)?.focus({ focusVisible: false } as FocusOptions);
  }, [at.x, at.y, items.length]);
  useDismiss(true, onClose, [root]);
  useEffect(() => {
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  const move = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const rows = Array.from(root.current?.querySelectorAll<HTMLButtonElement>(ACTIVE_ROW) ?? []);
    if (!rows.length) return;
    const now = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'ArrowDown' ? (now + 1) % rows.length
        : event.key === 'ArrowUp' ? (now - 1 + rows.length) % rows.length
          : event.key === 'Home' ? 0
            : event.key === 'End' ? rows.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    rows[next].focus();
  };
  return createPortal(
    <div
      ref={root}
      className="fm-chat-menu fm-has-corner-close"
      role="menu"
      aria-label="Chat"
      style={place}
      onKeyDown={move}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <CornerClose onClose={onClose} />
      {items.map((item, index) =>
        item === 'separator' ? (
          <div key={`separator-${index}`} className="fm-chat-menu-separator" role="separator" />
        ) : 'palette' in item ? (
          <div key={item.key} className="fm-tab-color-menu" data-menu-key={item.key}>
            <span>Tab Color</span>
            <div role="group" aria-label="Tab Color">
              {item.palette.map(([label, color]) => <button key={label} type="button" role="menuitemradio"
                aria-label={label} title={label} aria-checked={item.color === color}
                data-clear-color={color === null ? '' : undefined}
                style={color ? { '--fm-tab-choice': color } as CSSProperties : undefined}
                onClick={(event) => { event.currentTarget.blur(); onClose(); item.onSelect(color); }} />)}
            </div>
          </div>
        ) : 'disabled' in item ? (
          <div key={item.key} role="menuitem" aria-disabled="true" className="fm-chat-menu-item" data-menu-key={item.key}>
            <span className="fm-chat-menu-icon" aria-hidden="true">{item.icon}</span>
            <span className="fm-chat-menu-text">
              <span className="fm-chat-menu-label">{item.label}</span>
              <span className="fm-chat-menu-detail">{item.detail}</span>
            </span>
          </div>
        ) : (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            className="fm-chat-menu-item"
            data-menu-key={item.key}
            onClick={(event) => {
              event.stopPropagation();
              event.currentTarget.blur(); // a held Space goes to push-to-talk
              onClose();
              item.onSelect();
            }}
          >
            <span className="fm-chat-menu-icon" aria-hidden="true">{item.icon}</span>
            <span className="fm-chat-menu-label">{item.label}</span>
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
