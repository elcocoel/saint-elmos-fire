import { useRef, useState } from 'react';
import { DownloadSimple, FolderOpen, Plus, X } from '@phosphor-icons/react';
import { pickFolder as pickProjectFolder } from '@elmo/orca-client/projects-api';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { SettingsPicker } from './SettingsPicker';
import type { HostLocation, SettingReading } from './settings-form';

type HostAction = 'create' | 'delete' | 'setupExistingFolder' | 'clone';
type PendingAction = {
  action: HostAction; label: string; trigger: HTMLElement; detail: string; args: Record<string, string | boolean>;
};

export function ProjectHostLocations({ current, locations, paths, enabled, setup, supports, invoke, open }: {
  current?: { location: HostLocation; path: string };
  locations: HostLocation[]; paths: string[]; enabled: boolean;
  setup?: SettingReading['hostSetup'];
  supports: (action: HostAction) => boolean;
  invoke: (action: HostAction, args: PendingAction['args']) => Promise<boolean>;
  open?: (repo: string) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<PendingAction>();
  const [adding, setAdding] = useState(false);
  const [hostChoice, setHostChoice] = useState('');
  const [step, setStep] = useState<'existing' | 'clone' | 'planned'>();
  const [path, setPath] = useState('');
  const [projectKind, setProjectKind] = useState<'git' | 'folder'>('git');
  const [cloneUrl, setCloneUrl] = useState('');
  const [destination, setDestination] = useState('');
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState('');
  const options = setup?.options ?? [];
  const host = options.find(option => option.value === hostChoice)
    ?? options.find(option => option.value === 'local') ?? options[0];
  const canPlan = supports('create');
  const canBrowse = host?.value === 'local' && supports('setupExistingFolder');
  const canClone = host?.value === 'local' && supports('clone');
  const canAdd = enabled && !picking;
  const ready = step === 'clone' ? !!cloneUrl.trim() && !!destination.trim() : !!path;
  function resetStep() { setStep(undefined); setPath(''); setProjectKind('git'); setCloneUrl(''); setDestination(''); setProblem(''); }
  function finishAdd() { setAdding(false); resetStep(); }

  async function chooseFolder() {
    setPicking(true);
    setProblem('');
    try {
      const folder = await pickProjectFolder(path || undefined);
      if (folder) { setPath(folder); setStep('existing'); }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not choose a folder.');
    } finally {
      setPicking(false);
    }
  }

  const rows = [
    ...(current ? [{ location: current.location, path: current.path, current: true }] : []),
    ...locations.map((location, index) => ({ location, path: paths[index], current: false })),
  ];
  return <div className="fm-project-host-locations" ref={card} tabIndex={-1}>
    {rows.map(row => {
      const { location, path } = row;
      const repository = location.repo;
      return <div className="fm-project-host-location" key={`${location.id}:${location.host}`} data-current={row.current || undefined}>
        <div className="fm-project-host-label">
          <span>{location.label}</span>
          {location.status && <small className="fm-project-host-badge">{location.status}</small>}
        </div>
        {row.current ? <small className="fm-project-host-badge">Current</small>
          : repository && open && repository !== current?.location.repo ? <button type="button" className="fm-overlay-control"
            onClick={() => open(repository)}>Open</button>
          : location.editable && supports('delete') ? <button type="button" className="fm-overlay-control"
            disabled={!enabled} data-surface-human-only="" aria-label={`Remove location on ${location.label}`}
            onClick={event => setPending({ action: 'delete', label: 'Remove', trigger: event.currentTarget, detail: location.label,
              args: { setupId: location.id, hostId: location.host, force: false } })}>Remove</button> : null}
        <code title={path || undefined}>{path || 'Path pending'}</code>
      </div>;
    })}
    {setup && host && (canPlan || canBrowse || canClone) && <div className="fm-project-host-add" data-surface-human-only="">
      {!adding ? <div className="fm-project-host-actions">
        <span>Host availability</span>
        <button type="button" className="fm-overlay-control" disabled={!canAdd} onClick={() => setAdding(true)}>
          <Plus aria-hidden />Add to another host</button>
      </div> : <>
        <div className="fm-project-host-actions"><span>Add project to host</span>
          <button type="button" className="fm-overlay-control" disabled={picking} onClick={finishAdd} aria-label="Close"><X aria-hidden /></button>
        </div>
        <SettingsPicker label="Host" display={host.label} editable={canAdd} options={options.map(option => ({
          label: option.label, checked: host.value === option.value,
          action: () => { setHostChoice(option.value); resetStep(); },
        }))} />
        {step === 'planned' ? <div className="fm-project-host-actions">
          <button type="button" className="fm-overlay-control" onClick={resetStep}>Back</button>
          <span>Add host placeholder</span>
          <button type="button" className="fm-overlay-control" disabled={!canAdd} onClick={event => setPending({
            action: 'create', label: 'Add ' + host.label, detail: host.label, trigger: event.currentTarget,
            args: { projectId: setup.project, hostId: host.value, setupState: 'not-set-up', setupMethod: 'provisioned' },
          })}>Add {host.label}</button>
        </div> : step ? <form key={step} className="fm-project-host-form" onSubmit={event => {
          event.preventDefault();
          if (!canAdd || !ready || !(event.nativeEvent instanceof SubmitEvent) || !(event.nativeEvent.submitter instanceof HTMLElement)) return;
          const args = { projectId: setup.project, hostId: host.value };
          const trigger = event.nativeEvent.submitter;
          if (step === 'existing') setPending({ action: 'setupExistingFolder', label: 'Add project', trigger, detail: path,
            args: { ...args, path, kind: projectKind } });
          else setPending({ action: 'clone', label: 'Clone', trigger, detail: destination.trim(),
            args: { ...args, url: cloneUrl.trim(), destination: destination.trim() } });
        }}>
          {step === 'existing' ? <>
            <div className="fr-row"><span>Kind</span>
              <SettingsPicker label="Kind" display={projectKind === 'git' ? 'Git repo' : 'Folder'} editable={canAdd}
                options={[
                  { label: 'Git repo', checked: projectKind === 'git', action: () => setProjectKind('git') },
                  { label: 'Folder', checked: projectKind === 'folder', action: () => setProjectKind('folder') },
                ]} />
            </div>
            <div className="fm-project-host-actions">
              <code aria-label="Folder">{path}</code>
              <button type="button" className="fm-overlay-control" disabled={!canAdd} onClick={() => void chooseFolder()}>Browse folder</button>
            </div>
          </> : <div className="fm-project-clone-fields">
            <input className="fm-setting-field" aria-label="Repository URL" placeholder="Repository URL" value={cloneUrl} required
              onChange={event => setCloneUrl(event.target.value)} />
            <input className="fm-setting-field" aria-label="Destination" placeholder="/destination/on/host" value={destination} required
              onChange={event => setDestination(event.target.value)} />
          </div>}
          <div className="fm-project-host-actions">
            <button type="button" className="fm-overlay-control" disabled={picking} onClick={resetStep}>Back</button>
            <button type="submit" className="fm-overlay-control" disabled={!canAdd || !ready}>
              {step === 'existing' ? 'Add project' : 'Clone'}</button>
          </div>
        </form> : <div className="fm-project-host-form fm-project-host-choices">
          {supports('setupExistingFolder') && <button type="button" className="fm-overlay-control"
            disabled={!canAdd || !canBrowse} onClick={() => void chooseFolder()}><FolderOpen aria-hidden />Browse folder</button>}
          <small>Other ways to add</small>
          <div>
            {supports('clone') && <button type="button" className="fm-overlay-control"
              disabled={!canAdd || !canClone} onClick={() => setStep('clone')}><DownloadSimple aria-hidden />Clone from URL</button>}
            {canPlan && <button type="button" className="fm-overlay-control" disabled={!canAdd}
              onClick={() => setStep('planned')}><Plus aria-hidden />Add host placeholder</button>}
          </div>
        </div>}
        {problem && <p role="alert" className="fm-settings-error">{problem}</p>}
      </>}
    </div>}
    {pending && <ActionConfirm pending={{ action: { label: pending.label }, title: pending.detail, trigger: pending.trigger, cancelLabel: 'Cancel' }}
      destructive={pending.action === 'delete'} onClose={() => { setPending(undefined); pending.trigger.focus(); }} onConfirm={() => {
        setPending(undefined);
        pending.trigger.focus();
        void invoke(pending.action, pending.args).then(saved => {
          if (!saved) return;
          if (pending.action !== 'delete') finishAdd();
          requestAnimationFrame(() => { if (!pending.trigger.isConnected) card.current?.focus({ preventScroll: true }); });
        });
      }} />}
  </div>;
}
