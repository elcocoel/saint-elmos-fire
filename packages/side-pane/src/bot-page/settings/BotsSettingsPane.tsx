// Settings › Bots, as Orca 1.4.309 has it (components/settings/bots/BotsSettingsPane.tsx, BotSettingsGroups.tsx,
// workspace-cleanup-settings-search.ts; packages/orca-bots/lift/ref), one of Orca's pages in Fire's Settings:
//   row 48: Enable bots (settings.update {botsEnabled});
//   row 49: Ask before removing access, which Orca shows only with Orca Cloud team sharing and keeps as each window's
//           own preference (its settings.update refuses the key); Fire keeps it the same way, in this window;
//   row 50: Automatic cleanup's bot rule, Delete finished bot workspaces (settings.update {workspaceCleanupPolicy}, the
//           host's whole rules with that one flipped, as Orca's WorkspaceCleanupSettingsPane sends them);
//   row 51: this computer's connectors, each with Orca's line; signing in to them and the Composio key happen in Orca
//           (Fire never takes a key or a token).
'use client';

import { useEffect, useState } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { useBotsChanged } from '@elmo/orca-client/orca-live';
import { readBotsGlobal, writeBot, type BotsGlobal } from '@elmo/orca-client/bot-settings';
import { accountRows, globalRows, label, type GlobalRow } from '@elmo/orca-bots/generated/bot-settings';
import { SettingsPage, SettingsRow, SettingsSwitchRow } from '@elmo/ui/SettingsPage';

const ASK_KEY = 'fire.orca.bots.askRemoveAccess';

function readAsk(): boolean {
  try { return globalThis.localStorage?.getItem(ASK_KEY) !== 'no'; } catch { return true; }
}

export function BotsSettingsPane({ openOrca }: { openOrca: () => void }) {
  const changes = useBotsChanged();
  const [read, setRead] = useState<BotsGlobal | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(readAsk);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    readBotsGlobal().then((next) => { if (live) { setRead(next); setFailed(null); } }, (error: Error) => { if (live) setFailed(error.message); });
    return () => { live = false; };
  }, [changes, again]);
  if (!read) return <SettingsPage title="Bots" card><p className="fm-bot-note" role="status">{failed ?? 'Loading…'}</p></SettingsPage>;
  const toggle = (row: GlobalRow) => {
    if (row.local) {
      setAsk(!ask);
      try { globalThis.localStorage?.setItem(ASK_KEY, ask ? 'no' : 'yes'); } catch { /* a window without storage asks */ }
      return;
    }
    if (!row.write || busy) return;
    setBusy(true);
    setSaid(null);
    writeBot(null, row.write).then(() => setAgain((n) => n + 1), (error: Error) => setSaid(error.message)).finally(() => setBusy(false));
  };
  const rows = globalRows(read, ask);
  const cleanup = rows.find((row) => row.id === 'cleanup-bot-workspaces');
  return (
    <>
      <SettingsPage title="Bots" card>
        {rows.filter((row) => row !== cleanup).map((row) => (
          <SettingsSwitchRow key={row.id} label={row.title} description={row.detail} checked={row.on} busy={busy} onToggle={() => toggle(row)} />
        ))}
        {said ? <p className="fm-bot-note" role="alert" data-bots-settings-refused="">{said}</p> : null}
      </SettingsPage>
      {cleanup ? (
        <SettingsPage title={label('components.settings.workspaceCleanup.automatic.title')} card>
          <SettingsSwitchRow label={cleanup.title} description={cleanup.detail} checked={cleanup.on} busy={busy} onToggle={() => toggle(cleanup)} />
        </SettingsPage>
      ) : null}
      {read.botsEnabled ? (
        <SettingsPage title="This computer" card>
          {accountRows(read).map((row) => (
            <SettingsRow key={row.id} label={row.title} description={row.line}>
              <button type="button" className="fm-overlay-control" data-bots-account={row.id} onClick={openOrca}>
                Open in Orca<ArrowSquareOut aria-hidden="true" />
              </button>
            </SettingsRow>
          ))}
          <SettingsRow label={label('settings.bots.composioKey')} description={label('settings.bots.composioKeyDescription')}>
            <button type="button" className="fm-overlay-control" data-bots-account="composio" onClick={openOrca}>
              Open in Orca<ArrowSquareOut aria-hidden="true" />
            </button>
          </SettingsRow>
        </SettingsPage>
      ) : null}
    </>
  );
}
