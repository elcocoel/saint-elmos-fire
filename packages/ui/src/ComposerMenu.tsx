// fire: the one list that opens over the message box while the user types: an app's "/" commands and prompts
// (composer-voice's LiveChatControls.tsx), the workspace's files and skills (files' FileMentions.tsx). It is a pop-over
// (NativeChatPopover) on the box's own edges (in a narrow pane as wide as the model picker), its rows the menus' own
// (.fm-overlay-item): names in one column, what they say in the next. The typing stays in the box, so the keys are the
// caller's; the box's field names the list and the chosen row to a screen reader. No second drawing:
// tools/check-composer-menu.mjs.
'use client';

import { useEffect, useId, type ReactNode, type Ref } from 'react';
import { Popover, type PopoverPlace } from './orca/components/native-chat/NativeChatPopover';

export type ComposerMenuRow = Readonly<{
  key: string;
  name: string;
  /** Before the name: a file's type. */
  icon?: ReactNode;
  detail?: string;
  /** A button of its own at the row's end. */
  action?: ReactNode;
}>;

/** The model picker's width is the least it has (ChatSettingsPicker.tsx). */
export const COMPOSER_MENU_WIDTH = { least: 396 };

export function ComposerMenu({ place, panel, field, label, rows, chosen, onChoose, empty }: {
  place: PopoverPlace | null;
  panel: Ref<HTMLDivElement>;
  /** The message box's text field. */
  field: HTMLTextAreaElement | null;
  label: string;
  rows: readonly ComposerMenuRow[];
  chosen: number;
  onChoose: (index: number) => void;
  /** Said when there are no rows. */
  empty?: string;
}) {
  const id = useId();
  const active = rows[chosen] ? id + chosen : null, shown = !!place;
  useEffect(() => {
    if (!field || !shown) return;
    const said = { 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox', 'aria-controls': id, ...(active ? { 'aria-activedescendant': active } : {}) };
    for (const [name, value] of Object.entries(said)) field.setAttribute(name, value);
    return () => { for (const name of Object.keys(said)) field.removeAttribute(name); };
  }, [field, shown, id, active]);
  useEffect(() => {
    if (shown && active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' });
  }, [shown, active, rows.length]);
  return (
    <Popover place={place} panel={panel} role="presentation" className="fm-composer-menu">
      <div role="listbox" id={id} aria-label={label} className="fm-composer-menu-rows" onMouseDown={(event) => event.preventDefault()}>
        {rows.map((row, index) => (
          <div key={row.key} role="presentation" className="fm-composer-menu-row">
            <button type="button" role="option" tabIndex={-1} id={id + index} aria-selected={index === chosen}
              className="fm-overlay-item" title={row.detail || undefined} onClick={() => onChoose(index)}>
              <span className="fm-composer-menu-name">{row.icon}<span className="fm-overlay-item-name">{row.name}</span></span>
              {row.detail ? <span className="fm-overlay-item-secondary">{row.detail}</span> : null}
            </button>
            {row.action}
          </div>
        ))}
        {!rows.length && empty ? <span role="status" className="fm-overlay-label">{empty}</span> : null}
      </div>
    </Popover>
  );
}
