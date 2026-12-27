import { useRef, useState } from 'react';
import { DownloadSimple, FolderOpen, Plus } from '@phosphor-icons/react';
import { pickFolder as pickProjectFolder } from '@elmo/orca-client/projects-api';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import {
  SettingsBadge, SettingsButton, SettingsControls, SettingsField, SettingsForm, SettingsNote, SettingsPicker, SettingsRow,
} from '@elmo/ui/settings/parts';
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
      setProblem(error instanceof Error ? error.message : 'The folder window didn’t open');
    } finally {
      setPicking(false);
    }
  }

  const rows = [
    ...(current ? [{ location: current.location, path: current.path, current: true }] : []),
    ...locations.map((location, index) => ({ location, path: paths[index], current: false })),
  ];
  return <div ref={card} tabIndex={-1}>
    {rows.map(row => {
      const { location, path } = row;
      const repository = location.repo;
      return <SettingsRow key={`${location.id}:${location.host}`} label={location.label} description={<code title={path || undefined}>{path || 'Path pending'}</code>}
        mark={(location.status || row.current) && <>{location.status && <SettingsBadge muted>{location.status}</SettingsBadge>}
          {row.current && <SettingsBadge muted>Current</SettingsBadge>}</>}>
        {row.current ? null : repository && open && repository !== current?.location.repo ? <SettingsButton onClick={() => open(repository)}>Open</SettingsButton>
          : location.editable && supports('delete') ? <SettingsButton disabled={!enabled} humanOnly label={`Remove location on ${location.label}`}
            onClick={event => setPending({ action: 'delete', label: 'Remove', trigger: event.currentTarget, detail: location.label,
              args: { setupId: location.id, hostId: location.host, force: false } })}>Remove</SettingsButton> : null}
      </SettingsRow>;
    })}
    {setup && host && (canPlan || canBrowse || canClone) && (!adding ? <SettingsRow label="Host availability" humanOnly>
      <SettingsButton icon={<Plus aria-hidden />} disabled={!canAdd} onClick={() => setAdding(true)}>Add to another host</SettingsButton>
    </SettingsRow> : <div data-surface-human-only="">
      <SettingsRow label="Add project to host"><SettingsControls>
        <SettingsPicker label="Host" display={host.label} editable={canAdd} options={options.map(option => ({
          label: option.label, checked: host.value === option.value,
          action: () => { setHostChoice(option.value); resetStep(); },
        }))} />
        <SettingsButton disabled={picking} onClick={finishAdd}>Cancel</SettingsButton>
      </SettingsControls></SettingsRow>
      {step === 'planned' ? <SettingsRow label="Add host placeholder"><SettingsControls>
        <SettingsButton onClick={resetStep}>Back</SettingsButton>
        <SettingsButton tone="primary" disabled={!canAdd} onClick={event => setPending({
          action: 'create', label: 'Add ' + host.label, detail: host.label, trigger: event.currentTarget,
          args: { projectId: setup.project, hostId: host.value, setupState: 'not-set-up', setupMethod: 'provisioned' },
        })}>Add {host.label}</SettingsButton>
      </SettingsControls></SettingsRow> : step ? <SettingsForm key={step} columns submit={step === 'existing' ? 'Add project' : 'Clone'} disabled={!canAdd || !ready}
        cancel="Back" busy={picking} onCancel={resetStep} onSubmit={event => {
          if (!canAdd || !ready || !(event.nativeEvent instanceof SubmitEvent) || !(event.nativeEvent.submitter instanceof HTMLElement)) return;
          const args = { projectId: setup.project, hostId: host.value };
          const trigger = event.nativeEvent.submitter;
          if (step === 'existing') setPending({ action: 'setupExistingFolder', label: 'Add project', trigger, detail: path,
            args: { ...args, path, kind: projectKind } });
          else setPending({ action: 'clone', label: 'Clone', trigger, detail: destination.trim(),
            args: { ...args, url: cloneUrl.trim(), destination: destination.trim() } });
        }}>
        {step === 'existing' ? <div data-wide="">
          <SettingsRow label="Kind"><SettingsPicker label="Kind" display={projectKind === 'git' ? 'Git repo' : 'Folder'} editable={canAdd} options={[
            { label: 'Git repo', checked: projectKind === 'git', action: () => setProjectKind('git') },
            { label: 'Folder', checked: projectKind === 'folder', action: () => setProjectKind('folder') },
          ]} /></SettingsRow>
          <SettingsRow label="Folder" description={<code>{path}</code>}>
            <SettingsButton disabled={!canAdd} onClick={() => void chooseFolder()}>Browse folder</SettingsButton></SettingsRow>
        </div> : <>
          <SettingsField width="wide" label="Repository URL" placeholder="Repository URL" value={cloneUrl} required onChange={event => setCloneUrl(event.target.value)} />
          <SettingsField width="wide" label="Destination" placeholder="/destination/on/host" value={destination} required onChange={event => setDestination(event.target.value)} />
        </>}
      </SettingsForm> : <SettingsRow label="Where it comes from"><SettingsControls>
        {supports('setupExistingFolder') && <SettingsButton icon={<FolderOpen aria-hidden />} disabled={!canAdd || !canBrowse}
          onClick={() => void chooseFolder()}>Browse folder</SettingsButton>}
        {supports('clone') && <SettingsButton icon={<DownloadSimple aria-hidden />} disabled={!canAdd || !canClone}
          onClick={() => setStep('clone')}>Clone from URL</SettingsButton>}
        {canPlan && <SettingsButton icon={<Plus aria-hidden />} disabled={!canAdd} onClick={() => setStep('planned')}>Add host placeholder</SettingsButton>}
      </SettingsControls></SettingsRow>}
      {problem && <SettingsNote tone="error">{problem}</SettingsNote>}
    </div>)}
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
