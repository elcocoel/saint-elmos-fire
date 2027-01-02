'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { menuEnd } from './signs-edge';
import { createPortal } from 'react-dom';
import { Check } from '@phosphor-icons/react';
import { useDismiss } from './dismiss';

export type PopupMenuItem = { key?: string; label: string; icon?: ReactNode; action: () => void; checked?: boolean; disabled?: boolean; mark?: boolean;
  /** A rule above the row, between groups (Orca's DropdownMenuSeparator); dropped while a search filters the rows. */
  separatorBefore?: boolean;
  /** One line on what the choice means, shown on hover. */
  title?: string;
  /** A quiet second line under the label, whole (a long one wraps). */
  detail?: string;
  /** The user's alone: no agent presses it. */
  userOnly?: boolean };

export function PopupMenu({ anchor, point, label, items, singleChoice, searchLabel, close, portal }: {
  anchor: HTMLElement;
  point?: { x: number; y: number } | 'bottom-end';
  label: string;
  items: readonly PopupMenuItem[];
  singleChoice?: boolean;
  searchLabel?: string;
  close: () => void;
  portal?: HTMLElement;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const placeAgain = useRef<() => void>();
  useDismiss(true, (how) => {
    close();
    if (how === 'escape') anchor.focus({ preventScroll: true });
  }, point ? [ref] : [ref, { current: anchor }]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      if (!point) node.style.width = rect.width + 'px';
      const left = point === 'bottom-end' ? rect.right - node.offsetWidth : point?.x ?? rect.left;
      const top = point === 'bottom-end' ? rect.bottom : point?.y ?? rect.bottom;
      const x = Math.max(8, Math.min(left, menuEnd(top) - node.offsetWidth - 8));
      const y = Math.max(8, Math.min(top, window.innerHeight - node.offsetHeight - 8));
      node.style.left = x + 'px';
      node.style.top = y + 'px';
      // Inside a transformed dialog, "fixed" counts from the dialog, not the window: take its offset back.
      const placed = node.getBoundingClientRect();
      if (placed.left !== x) node.style.left = 2 * x - placed.left + 'px';
      if (placed.top !== y) node.style.top = 2 * y - placed.top + 'px';
    };
    place();
    placeAgain.current = place;
    node.querySelector<HTMLElement>(searchLabel ? 'input' : 'button')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, point, searchLabel]);
  // Rows that come once the menu is open (a terminal's rows for its agent wait for an answer) make it taller where it
  // stands: placed again, its last rows don't lie past the window's lower edge, or under a phone's keyboard.
  useLayoutEffect(() => { placeAgain.current?.(); }, [items.length]);
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const options = items.filter(item => terms.every(term => item.label.toLocaleLowerCase().includes(term)));
  const rows = options.map(({ key, label, icon, action, checked, disabled, mark, separatorBefore, title, detail, userOnly }, index) => [
    separatorBefore && index > 0 && !terms.length && <div key={`separator-${key ?? label}`} className="fm-popup-menu-separator" role="separator" />,
    <button type="button" key={key ?? label} disabled={disabled} title={title} data-surface-human-only={userOnly ? '' : undefined}
    className="fm-overlay-item" role={checked === undefined ? 'menuitem' : singleChoice ? 'menuitemradio' : 'menuitemcheckbox'}
    aria-checked={checked} onClick={() => { close(); action(); }}>
    {icon}{detail ? <span className="fm-overlay-item-body">
      <span className="fm-overlay-item-name">{label}</span><span className="fm-overlay-item-secondary">{detail}</span>
    </span> : <span className="fm-overlay-item-name">{mark ? <code>{label}</code> : label}</span>}{checked && <Check aria-hidden />}
  </button>]);
  const menu = <div ref={ref} className="fm-overlay fm-overlay--menu fm-popup-menu" role={searchLabel ? undefined : 'menu'}
    data-surface-human-only={anchor.closest('[data-surface-human-only]') ? '' : undefined /* a menu is its button's: the user's, where that is */}
    aria-label={searchLabel ? undefined : label} onKeyDown={(event) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      if (event.target instanceof HTMLInputElement && (event.key === 'Home' || event.key === 'End')) return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (Math.max(current, event.key === 'ArrowDown' ? -1 : 0) + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[index]?.focus();
      event.preventDefault();
    }}>
    {searchLabel ? <>
      <input className="fm-popup-menu-search" role="searchbox" aria-label={searchLabel} placeholder={searchLabel}
        value={query} onChange={event => setQuery(event.target.value)} />
      <div role="menu" aria-label={label}>{rows}</div>
    </> : rows}
  </div>;
  // A menu at a point is drawn in the window's body. Under a modal dialog that is behind it and out of reach, for a mouse
  // and a finger alike: there it is drawn in the dialog its anchor is in.
  return point ? createPortal(menu, portal ?? anchor.closest<HTMLElement>('dialog:modal') ?? document.body) : menu;
}
