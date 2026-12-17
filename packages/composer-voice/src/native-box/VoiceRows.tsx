// fire: with the iPhone's own message box, the voice's other controls are rows of the voice list: Speaker and Voice ID
// first, Voice settings last. Each is today's button in the dock (AppBox.tsx keeps it, out of sight), read and pressed.
import { useEffect, useState } from 'react';

const BUTTON = {
  speaker: '.fm-voice-output-mute',
  id: '.se-voice-id-dock-toggle:not(.fm-voice-output-mute)',
  settings: '.se-voice-settings-trigger',
} as const;
type Row = keyof typeof BUTTON;

const find = (dock: Element | null, row: Row) => dock?.querySelector<HTMLButtonElement>(BUTTON[row]) ?? null;
const read = (dock: Element | null) => {
  const speaker = find(dock, 'speaker'), id = find(dock, 'id');
  return {
    // The button mutes the replies; the row says whether they are heard. It is live only while the voice is on.
    speaker: speaker && { on: speaker.getAttribute('aria-pressed') !== 'true', can: !speaker.disabled },
    id: id && { on: id.getAttribute('aria-pressed') === 'true', can: !id.disabled },
    settings: !!find(dock, 'settings'),
  };
};

function useDock(dock: Element | null) {
  const [now, set] = useState(() => read(dock));
  useEffect(() => {
    const look = () => set((was) => { const next = read(dock); return JSON.stringify(next) === JSON.stringify(was) ? was : next; });
    look();
    if (!dock) return;
    const observer = new MutationObserver(look);
    observer.observe(dock, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
    return () => observer.disconnect();
  }, [dock]);
  return now;
}

function SwitchRow({ name, state, press }: { name: string; state: { on: boolean; can: boolean }; press: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={state.on} className="fm-overlay-item" disabled={!state.can} onClick={press}>
      <span className="fm-overlay-item-body"><span className="fm-overlay-item-name">{name}</span></span>
      <span className="fm-voice-native" aria-hidden="true">{state.on ? 'On' : 'Off'}</span>
    </button>
  );
}

export function VoiceSwitches({ dock }: { dock: Element | null }) {
  const { speaker, id } = useDock(dock);
  if (!speaker && !id) return null;
  return (
    <section className="fm-voice-section" aria-label="Voice">
      {speaker ? <SwitchRow name="Speaker" state={speaker} press={() => find(dock, 'speaker')?.click()} /> : null}
      {id ? <SwitchRow name="Voice ID" state={id} press={() => find(dock, 'id')?.click()} /> : null}
    </section>
  );
}

export function VoiceSettingsRow({ dock, onOpen }: { dock: Element | null; onOpen: () => void }) {
  return useDock(dock).settings ? (
    <section className="fm-voice-section">
      <button type="button" className="fm-overlay-item" onClick={() => { onOpen(); find(dock, 'settings')?.click(); }}>
        <span className="fm-overlay-item-body"><span className="fm-overlay-item-name">Voice settings</span></span>
      </button>
    </section>
  ) : null;
}
