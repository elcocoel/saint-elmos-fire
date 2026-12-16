import { useRef, useState } from 'react';

/** A list setting as rows the user adds to and removes from (Fire's Development folders pattern), never one text box
 *  holding them all. At most 100 items, as the apps take. */
export function SettingsListRows({ label, items, enabled, describedBy, empty, edit }: {
  label: string; items: readonly string[]; enabled: boolean; describedBy?: string;
  /** What an empty list says in its Add field: the app's default, or that it isn't set. */
  empty?: string;
  edit: (items: string[], trigger: HTMLElement) => void;
}) {
  const [input, setInput] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const entry = input.trim();
  const duplicate = items.includes(entry);
  const full = items.length >= 100;
  return <div className="fm-settings-list-rows" role="group" aria-label={label} aria-describedby={describedBy}>
    {items.map((item, index) => <div className="fm-development-path" key={`${item}-${index}`}>
      <code title={item}>{item}</code>
      {enabled && <button className="fm-overlay-control" type="button" aria-label={`Remove ${item}`}
        onClick={event => {
          edit(items.filter((_, other) => other !== index), event.currentTarget);
          field.current?.focus({ preventScroll: true });
        }}>Remove</button>}
    </div>)}
    {enabled && <form className="fm-settings-edit" noValidate onSubmit={event => {
      event.preventDefault();
      const button = event.currentTarget.querySelector('button');
      if (!entry || duplicate || full || !button) return;
      edit([...items, entry], button);
      setInput('');
    }}>
      <input ref={field} aria-label={`Add to ${label}`} value={input} spellCheck={false} maxLength={4096}
        placeholder={items.length ? undefined : empty}
        onChange={event => setInput(event.target.value)} />
      <button className="fm-overlay-control" type="submit" disabled={!entry || duplicate || full}>Add</button>
    </form>}
  </div>;
}
