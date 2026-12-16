import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { useCommand } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { useWindowPreferences, windowCall, windowCapability } from './window-preferences';
import { allChats, allHiddenChats } from '@elmo/orca-client/orca-tree';
import { useConnectedTrees } from '@elmo/orca-client/connected-trees';
import { useHomes } from '@elmo/orca-client/homes';

const states = { working: 'Working', blocked: 'Needs attention', waiting: 'Waiting', done: 'Done', idle: 'Idle' } as const;

export default function AgentDashboard() {
  const trees = useConnectedTrees();
  const homes = useHomes();
  const sections = Object.entries(trees ?? {}).map(([id, tree]) => ({
    id, label: homes.homes.find(home => home.id === id)?.name || id,
    chats: [...allChats(tree), ...allHiddenChats(tree)].filter(chat => chat.state !== 'idle' && chat.state !== 'done'),
  })).filter(home => home.chats.length > 0);
  return <section className="fm-window-agent-dashboard" aria-label="Agent Dashboard">
    <h2>Agent Dashboard</h2>
    {!sections.length && <p role="status">{trees ? 'No active agents.' : 'Reading connected apps…'}</p>}
    {sections.map(home => <section key={home.id} aria-label={home.label}>
      <h3>{home.label}</h3>
      <ul>{home.chats.map(chat => <li key={chat.sessionId}>
        <span>{chat.title}</span><small>{chat.workspace.name}</small><span>{states[chat.state]}</span>
      </li>)}</ul>
    </section>)}
  </section>;
}

export function AgentDashboardWindow() {
  return <AgentDashboard />;
}

const dashboardUrl = '/?view=agent-dashboard';

export async function popOutAgentDashboard() {
  if (windowCapability('window.action')) {
    if (await windowCall('window.action', { action: 'agentDashboard', confirmed: true }) !== true)
      throw new Error('Could not open Agent Dashboard.');
  } else window.open(dashboardUrl, '_blank', 'popup,noopener,noreferrer');
}

export function AgentDashboardShortcut() {
  const preferences = useWindowPreferences();
  const [show, setShow] = useState(false);
  const [confirm, setConfirm] = useState<HTMLElement>();
  const [error, setError] = useState('');
  const windowRef = useRef<HTMLDialogElement>(null);
  // Its key runs this command (the window as data). The dashboard is the user's own to open, as its key was.
  useCommand('dashboard.toggle', 'Show or hide the Agent Dashboard, in the window or popped out as the user chose (Toggle Agent Dashboard). The user’s own.', {}, [], (_args, context) => {
    if (context.key && !context.key.event.isTrusted) return fail('unavailable', 'Only the user’s own key opens the dashboard.');
    if (document.querySelector('.fm-connected-settings, dialog[open]:not(.fm-dashboard-dialog)')) return fail('unavailable', 'A window is open over the chats.');
    if (preferences.dashboard === 'in-window') setShow(value => !value);
    else setConfirm(document.activeElement instanceof HTMLElement ? document.activeElement : document.body);
    return ok({ said: preferences.dashboard === 'in-window' ? 'The Agent Dashboard is toggled.' : 'Fire asks whether to open the Agent Dashboard.' });
  }, { userOnly: 'Only the user opens the Agent Dashboard.' });
  useEffect(() => {
    if (!show) return;
    const frame = windowRef.current;
    frame?.showModal();
    return () => frame?.close();
  }, [show]);
  return <>
    {show && createPortal(<dialog ref={windowRef} aria-label="Agent Dashboard" className="fm-dashboard-dialog"
      onCancel={event => { event.preventDefault(); setShow(false); }}><AgentDashboard />
      <button type="button" className="fm-overlay-control" onClick={() => setShow(false)}>Close</button>
    </dialog>, document.body)}
    {confirm && <ActionConfirm pending={{ action: { label: 'Open Agent Dashboard' }, trigger: confirm, cancelLabel: 'Cancel' }}
      onClose={() => setConfirm(undefined)} destructive={false} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setConfirm(undefined);
        setError('');
        void popOutAgentDashboard().catch(problem => setError(problem instanceof Error ? problem.message : 'Unavailable'));
      }} />}
    {error && <p className="fm-status-note" role="alert">{error}</p>}
  </>;
}
