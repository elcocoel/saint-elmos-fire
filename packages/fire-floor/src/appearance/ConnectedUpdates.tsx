import { SettingsPage } from '@elmo/ui/SettingsPage';
import { useEffect, useState, type ReactNode } from 'react';
import { LockSimple, LockSimpleOpen, Minus } from '@phosphor-icons/react';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import '@elmo/side-pane/settings-form.css';
import './connected-updates.css';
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
  held: { label: 'Held', icon: LockSimple },
  external: { label: 'Outside Fire’s control', icon: LockSimpleOpen },
  uninstalled: { label: 'Unavailable', icon: Minus },
};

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
    <SettingsPage title="Installed apps" navigation={navigation} titleId="fire-updates-heading"
      description={<p>The connected apps on this machine, and the newest version of each.</p>}>
      {apps ? <div className="fm-settings-page-card fm-updates-card">
        <table className="fm-updates-table">
          <thead><tr><th scope="col">App</th><th scope="col">Installed</th>
            <th scope="col" aria-busy={!versions}>Latest</th><th scope="col">Update hold</th></tr></thead>
          <tbody>{apps.filter(app => app.installed).map(app => {
            const { label, icon: Icon } = status[app.hold];
            return <tr key={app.id}>
              <th scope="row">
                <span className="fm-updates-app"><AgentIcon agent={app.home === 'claude-code' ? 'claude' : app.home} size={16} />
                  {app.name}</span>
              </th>
              <td>{app.installed ? app.installed.version ?? 'Unknown' : 'Not installed'}</td>
              <td>{versions?.[app.id] ?? <span className="fm-updates-empty" aria-label="Unavailable">—</span>}</td>
              <td><span className="fm-updates-status" title={app.reason}><Icon size={14} aria-hidden />{label}</span></td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <div className="fm-settings-page-card fm-settings-section-card">
        <p role="status">{error ? 'Fire couldn’t read the app versions.' : 'Reading app versions…'}</p>
      </div>}
    </SettingsPage>
  </>;
}
