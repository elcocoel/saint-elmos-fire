import { lazy, Suspense, useEffect, useState } from 'react';
import { SettingsButton, SettingsControls, SettingsNote, SettingsPicker, SettingsRow } from '@elmo/ui/settings/parts';
import '@elmo/side-pane/terminal-pane.css';
import './terminal-appearance.css';

const Emulator = lazy(() => import('@elmo/side-pane/TerminalEmulator').then(module => ({ default: module.TerminalEmulator })));
type Terminal = { handle: string; title?: string; workspace: string; state?: string };

export function WorkspaceTerminal({ workspace }: { workspace: string }) {
  const [terminals, setTerminals] = useState<Terminal[]>([]);
  const [linked] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('settings') === 'Terminal' ? params.get('terminal') : null;
  });
  const [selected, select] = useState(linked);
  const [show, setShow] = useState<boolean>();
  const current = terminals.find(row => row.handle === selected) ?? terminals[0];
  const open = show ?? (!!linked && linked === current?.handle);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ home: 'orca', kind: 'terminal', workspace });
    fetch('/api/world?' + query, { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const { entities } = await response.json() as { entities: { entity: Terminal }[] };
      if (!controller.signal.aborted) setTerminals(entities.map(row => row.entity)
        .filter(row => row.workspace === workspace && row.handle && row.state !== 'stopped'));
    }).catch(() => {});
    return () => controller.abort();
  }, [workspace]);
  if (!current) return null;
  const title = current.title || 'Terminal';
  return <section aria-label="Workspace terminal">
    <SettingsRow label="Workspace terminal" description={terminals.length > 1 ? undefined : title}><SettingsControls>
      {terminals.length > 1 && <SettingsPicker label="Workspace terminal" display={title} options={terminals.map(row => ({
        label: row.title || 'Terminal', checked: row.handle === current.handle, action: () => select(row.handle),
      }))} />}
      <SettingsButton expanded={open} onClick={() => setShow(!open)}>{open ? 'Hide terminal' : 'Show terminal'}</SettingsButton>
    </SettingsControls></SettingsRow>
    {open && <div className="fm-workspace-terminal-pane">
      <Suspense fallback={<SettingsNote live>Connecting…</SettingsNote>}>
        <Emulator key={current.handle} home="orca" handle={current.handle} title={title} focused findRequest={0}
          onFocus={() => {}} onStopped={() => setTerminals(rows => rows.filter(row => row.handle !== current.handle))} />
      </Suspense>
    </div>}
  </section>;
}
