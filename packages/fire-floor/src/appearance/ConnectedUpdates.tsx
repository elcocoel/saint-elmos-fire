import { SettingsCard, SettingsCell, SettingsNote, SettingsPage, SettingsTable } from '@elmo/ui/settings/parts';
import { useEffect, useState, type ReactNode } from 'react';
import { Check, LockSimple, LockSimpleOpen, Minus } from '@phosphor-icons/react';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { ReleaseUpdates } from './ReleaseUpdates';

type AppUpdate = {
  id: string;
  home: string;
  name: string;
  installed: { version: string | null } | null;
  mappedVersion: string;
  hold: 'held' | 'external' | 'uninstalled';
  reason: string;
};

const status = {
  newest: { label: 'Up to date', icon: Check },
  held: { label: 'Held', icon: LockSimple },
  external: { label: 'Outside Fire’s control', icon: LockSimpleOpen },
  uninstalled: { label: 'Unavailable', icon: Minus },
};

/** How the app stands beside its newest version: only an app that has one waiting is held. Null: not known. */
function standing(app: AppUpdate, latest: string | null | undefined): keyof typeof status | null {
  const installed = app.installed?.version;
  if (app.hold === 'uninstalled') return app.hold;
  if (installed && latest && installed.localeCompare(latest, 'en', { numeric: true }) >= 0) return 'newest';
  return app.hold === 'held' && !(installed && latest) ? null : app.hold;
}

async function read<T>(suffix: string, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/settings/updates' + suffix, { signal });
  if (!response.ok) throw new Error('Updates unavailable');
  return response.json();
}

export default function ConnectedUpdates({ navigation }: { navigation: ReactNode }) {
  const [apps, setApps] = useState<AppUpdate[]>();
  const [versions, setVersions] = useState<Record<string, string | null>>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void read<{ apps: AppUpdate[] }>('', abort.signal).then(({ apps }) => {
      setApps(apps);
      return read<{ versions: Record<string, string | null> }>('/latest', abort.signal)
        .then(({ versions }) => setVersions(versions))
        .catch(() => { if (!abort.signal.aborted) setVersions({}); });
    }).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, []);

  return <>
    <ReleaseUpdates />
    <SettingsPage title="Installed apps" navigation={navigation} titleId="fire-updates-heading">
      <SettingsCard>
        {apps ? <SettingsTable columns={['App', 'Installed', 'Latest', 'Updates']} rows={apps.filter(app => app.installed).map(app => {
          const its = versions && standing(app, versions[app.id]);
          const { label, icon: Icon } = its ? status[its] : { label: null, icon: Minus };
          return { key: app.id, name: true, cells: [
            <SettingsCell><AgentIcon agent={app.home === 'claude-code' ? 'claude' : app.home} size={16} />{app.name}</SettingsCell>,
            app.installed?.version ?? 'Unknown',
            versions?.[app.id] ?? <span aria-label="Unavailable">—</span>,
            label ? <SettingsCell tip={its === 'newest' ? undefined : app.reason}><Icon size={14} aria-hidden />{label}</SettingsCell>
              : <span aria-label="Unknown">—</span>,
          ] };
        })} /> : <SettingsNote live>{error ? 'Versions didn’t load' : 'Loading versions…'}</SettingsNote>}
      </SettingsCard>
    </SettingsPage>
  </>;
}
