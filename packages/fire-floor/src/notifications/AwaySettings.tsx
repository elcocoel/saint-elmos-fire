// "When you're away": the alerts that reach the user away from this machine (engine/fire_engine/notify_away.py).
// The channel is the user's own Telegram bot (its token is sent once and never comes back); each kind of alert the open
// doors declare is a switch, on or off as the user chose, else as its door suggests.
import { SettingsPage, SettingsRow, SettingsSwitchRow } from '@elmo/ui/SettingsPage';
import { useCallback, useEffect, useState } from 'react';
import type { Notifications } from './useNotifications';

type Kind = { key: string; door: string; label: string; on: boolean };
type Away = { telegram: { set: boolean; chat?: string }; last: { at: number; ok: boolean; error?: string } | null; kinds: Kind[] };

async function call(path: string, body?: unknown): Promise<Away & { ok?: boolean; error?: string }> {
  const response = await fetch(`/api/notifications/away${path}`, body === undefined ? undefined
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Fire couldn’t reach its notification settings.');
  return data;
}

export function AwaySettings({ notifications }: { notifications: Notifications }) {
  const { settings, update } = notifications;
  const [away, setAway] = useState<Away>();
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState('');
  const [chat, setChat] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const read = useCallback(() => call('').then(setAway).catch(() => setAway(undefined)), []);
  useEffect(() => { void read(); }, [read, settings]);

  async function run(action: () => Promise<string | void>) {
    if (busy) return;
    setBusy(true);
    setSaid('');
    try { setSaid((await action()) || ''); }
    catch (error) { setSaid(error instanceof Error ? error.message : 'Fire couldn’t save that.'); }
    finally { setBusy(false); }
  }

  if (!away || !settings) return null;
  const set = away.telegram.set;
  const off = busy || !settings.enabled;
  return <SettingsPage title="When you’re away" contentClass="fm-notification-settings" humanOnly card
    description={<p>Alerts that reach you on Telegram, through your own bot.</p>}>
    <SettingsRow label="Telegram" description={said || (set ? `To chat ${away.telegram.chat}` + (away.last && !away.last.ok ? ` · last send failed: ${away.last.error}` : '')
      : 'Make a bot with @BotFather, start a chat with it, then add its token and your chat id.')}>
      <button type="button" className="fm-overlay-control" disabled={busy}
        onClick={() => { setEditing(!editing); setChat(away.telegram.chat ?? ''); setToken(''); }}>{editing ? 'Cancel' : set ? 'Change' : 'Set up'}</button>
    </SettingsRow>
    {editing && <SettingsRow label="Bot token and chat id">
      <form className="fm-settings-edit fm-settings-edit--stack" noValidate onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          setAway(await call('', { telegram: { token, chat } }));
          setEditing(false);
          setToken('');
          return 'Saved.';
        });
      }}>
        <input aria-label="Bot token" type="password" autoComplete="off" spellCheck={false} value={token} maxLength={120}
          placeholder={set ? 'Token (kept as it is if empty)' : 'Bot token'} onChange={event => setToken(event.target.value)} />
        <input aria-label="Chat id" autoComplete="off" spellCheck={false} value={chat} maxLength={40} placeholder="Your chat id"
          onChange={event => setChat(event.target.value)} />
        <button className="fm-overlay-control" type="submit" disabled={busy || !chat || (!set && !token)}>Save</button>
      </form>
    </SettingsRow>}
    {set && <SettingsRow label="Test message" description="Sends one message to the chat.">
      <button type="button" className="fm-overlay-control" disabled={busy}
        onClick={() => void run(async () => {
          const result = await call('/test', { confirmed: true });
          return result.ok ? 'Telegram took the test message.' : `Telegram refused it: ${result.error}`;
        })}>Send</button>
    </SettingsRow>}
    {set && <SettingsRow label="Remove Telegram" description="Nothing more is sent.">
      <button type="button" className="fm-overlay-control" disabled={busy}
        onClick={() => void run(async () => { setAway(await call('', { telegram: null })); return 'Removed.'; })}>Remove</button>
    </SettingsRow>}
    {away.kinds.length === 0 && <p>No open door says alerts yet.</p>}
    {away.kinds.map(kind => <SettingsSwitchRow key={kind.key} label={kind.label} description={kind.door}
      checked={kind.on} disabled={off || !set}
      onToggle={() => void run(async () => { await update({ away: { [kind.key]: !kind.on } }); await read(); })} />)}
  </SettingsPage>;
}
