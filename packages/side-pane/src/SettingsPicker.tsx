import { useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { PopupMenu } from '@elmo/ui/PopupMenu';

export function SettingsPicker({ label, display, options, id, describedBy, searchLabel, mark, editable = true }: {
  label: string; display: string; id?: string; describedBy?: string; editable?: boolean;
  searchLabel?: string; mark?: boolean;
  options: { label: string; checked: boolean; action: () => void }[];
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <div className="fm-settings-picker">
    <button type="button" id={id} className="fm-picker-trigger" aria-label={label} aria-describedby={describedBy}
      aria-haspopup="menu" aria-expanded={!!anchor} aria-disabled={!editable}
      onClick={event => { if (editable) setAnchor(anchor ? null : event.currentTarget); }}>
      <span className="fm-picker-trigger-label">{mark ? <code>{display}</code> : display}</span><CaretDown className="fm-picker-chevron" aria-hidden />
    </button>
    {anchor && <PopupMenu anchor={anchor} label={label} searchLabel={searchLabel} singleChoice close={() => setAnchor(null)}
      items={options.map((option, index) => ({ ...option, mark, key: String(index), action: () => {
        anchor.focus({ preventScroll: true });
        option.action();
      } }))} />}
  </div>;
}
