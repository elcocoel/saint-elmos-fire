import { useEffect, useRef, type TouchEvent as ReactTouchEvent } from 'react';

/** Said on the window when a chat is to be seen now: the sheet goes, and a page over the chats too. */
export const TO_CHAT = 'fire:to-chat';

/** The sheet and its scrim share a parent so a swipe can start on either. */
export function usePhoneSheet(open: boolean, onClose: () => void, side: 'left' | 'right' = 'left') {
  useEffect(() => {
    if (!open) return;
    const away = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', away);
    return () => window.removeEventListener('keydown', away);
  }, [open, onClose]);
  const swipe = useSwipeAway(open, onClose, side);
  return {
    root: { 'data-sheet': open ? 'open' : 'closed', 'data-sheet-side': side === 'right' ? side : undefined, ...swipe },
    scrim: <span className="fm-phone-scrim" aria-hidden="true" onClick={onClose} />,
  };
}

/** The sheet's offset under the finger, written on the two elements that move (the rail and the panel): not
 *  inherited (@property in shell.css), so a move restyles them alone, not the whole window as a variable on the shell
 *  did (the divider-drag pattern). The shell is marked once while the finger is down. */
export function sheetDrag(shell: HTMLElement, px: number | null): void {
  const movers = shell.querySelectorAll<HTMLElement>(':scope .fm-rail, :scope .fm-sidebar');
  if (px === null) {
    for (const el of movers) el.style.removeProperty('--fm-sheet-drag');
    shell.removeAttribute('data-sheet-dragging');
    return;
  }
  for (const el of movers) el.style.setProperty('--fm-sheet-drag', `${px}px`);
  if (!shell.hasAttribute('data-sheet-dragging')) shell.setAttribute('data-sheet-dragging', '');
}

/** A swipe back toward the sheet's edge puts the sheet away: the sheet follows the finger (--fm-sheet-drag, sheetDrag) and
 *  goes when let go past a third of its width or flicked; else it settles back. Touch only; a vertical scroll is left
 *  alone. Returns the handlers for the shell (the sheet and the scrim both start it). */
function useSwipeAway(open: boolean, away: () => void, side: 'left' | 'right') {
  const start = useRef<{ x: number; y: number; t: number; on: boolean | null } | null>(null);
  const setDrag = (target: EventTarget | null, px: number | null) => {
    const shell = (target as HTMLElement | null)?.closest?.('.fm-shell') as HTMLElement | null;
    if (!shell) return;
    sheetDrag(shell, px);
  };
  return {
    onTouchStart: (event: ReactTouchEvent) => {
      if (!open || event.touches.length !== 1) { start.current = null; return; }
      const touch = event.touches[0]!;
      start.current = { x: touch.clientX, y: touch.clientY, t: event.timeStamp, on: null };
    },
    onTouchMove: (event: ReactTouchEvent) => {
      const from = start.current;
      if (!from) return;
      const touch = event.touches[0]!;
      const dx = touch.clientX - from.x;
      const dy = touch.clientY - from.y;
      // the first clear move decides: sideways is the sheet's, up and down is the list's scroll
      if (from.on === null && Math.hypot(dx, dy) > 8) from.on = Math.abs(dx) > Math.abs(dy);
      if (from.on) setDrag(event.currentTarget, side === 'right' ? Math.max(0, dx) : Math.min(0, dx));
    },
    onTouchEnd: (event: ReactTouchEvent) => {
      const from = start.current;
      start.current = null;
      if (!from?.on) return;
      const touch = event.changedTouches[0]!;
      const dx = touch.clientX - from.x;
      const sheet = (event.currentTarget as HTMLElement).closest?.('.fm-shell')?.querySelector('.fm-sidebar') as HTMLElement | null;
      const bounds = sheet?.getBoundingClientRect();
      // The panel's inner edge includes the rail, where there is one.
      const width = !bounds ? window.innerWidth : side === 'right' ? window.innerWidth - bounds.left : bounds.right;
      const distance = side === 'right' ? dx : -dx;
      const flick = distance / Math.max(1, event.timeStamp - from.t) > 0.5;
      setDrag(event.currentTarget, null);
      if (distance > width / 3 || (flick && distance > 24)) away();
    },
    onTouchCancel: (event: ReactTouchEvent) => { start.current = null; setDrag(event.currentTarget, null); },
  };
}
