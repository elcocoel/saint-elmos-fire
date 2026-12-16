'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CaretDown, CaretUp, FunnelSimple, MagnifyingGlass, SlidersHorizontal, X } from '@phosphor-icons/react';
import { useDismiss } from '@elmo/ui/dismiss';
import { CornerClose } from '@elmo/ui/SurfaceHead';
import { Tooltip } from '@elmo/ui/Tooltip';
import type { SidebarPreferences, TreeProject, TreeWorkspace } from '@elmo/orca-client/orca-tree';
import type { WorkspaceField } from '@elmo/orca-client/workspace-api';
import { browseWorkspaces, type WorkspaceEntry } from './workspace-sidebar';

type PreferenceWriter = (patch: SidebarPreferences) => void;

export function WorkspacePopover({ label, icon, children, inProjectBand }: {
  label: string;
  icon: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  inProjectBand: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  const button = <button type="button" className="fm-ws-action" aria-label={label} title={inProjectBand ? undefined : label}
    aria-expanded={open} onClick={() => setOpen(!open)}>{icon}</button>;
  return <div className="fm-workspace-popover" ref={root}>
    {inProjectBand ? <Tooltip label={label} side="bottom">{button}</Tooltip> : button}
    {open ? <div className="fm-ws-menu fm-workspace-options fm-has-corner-close" role="group" aria-label={label} data-surface-human-only="">
      <CornerClose onClose={() => setOpen(false)} />
      {typeof children === 'function' ? children(() => setOpen(false)) : children}
    </div> : null}
  </div>;
}

const FILTERS = [
  ['hideDefaultBranchWorkspace', 'Hide default branch'],
  ['hideAutomationGeneratedWorkspaces', 'Hide automation-created'],
  ['hideCliCreatedWorkspaces', 'Hide CLI-created'],
  ['hideDetachedHeadWorkspaces', 'Hide detached HEAD'],
  ['hideWorkspacesFromOtherDevices', 'Hide from other devices'],
] as const;

export function WorkspaceControls({ projects, prefs, update, openPalette, toggleGroups, groupsFolded,
  revealActive, band, orcaOptions }: {
  projects: readonly TreeProject[];
  prefs: SidebarPreferences;
  update: PreferenceWriter;
  openPalette: () => void;
  toggleGroups: () => void;
  groupsFolded: boolean;
  revealActive?: () => void;
  band?: { title: string; leading?: ReactNode; trailing?: ReactNode;
    /** Orca's Projects head folds the projects while Bots is shown (SidebarHeader.tsx `collapsible`). */
    fold?: { open: boolean; toggle: () => void } };
  /** Orca's organization: Orca's own Workspace options menu (OrcaWorkspaceOptions) in place of Fire's two. */
  orcaOptions?: ReactNode;
}) {
  const choices = projects.filter((project) => project.repo);
  const selected = (prefs.filterRepoIds ?? []).filter((id) => choices.some((project) => project.repo === id));
  const [query, setQuery] = useState('');
  const toggle = (repo: string) => update({ filterRepoIds: selected.includes(repo)
    ? selected.filter((id) => id !== repo) : [...selected, repo] });
  const collapseLabel = groupsFolded ? 'Expand all projects' : 'Collapse all projects';
  const collapse = (
    <button type="button" className="fm-ws-action" aria-label={collapseLabel}
      title={band ? undefined : collapseLabel} data-command="projects.toggleCollapse" onClick={toggleGroups}>
      {groupsFolded ? <CaretDown aria-hidden="true" /> : <CaretUp aria-hidden="true" />}
    </button>
  );
  const options = orcaOptions ?? (
    <>
      <WorkspacePopover label="Filter workspaces" icon={<FunnelSimple aria-hidden="true" />} inProjectBand={!!band}>
        <label className="fm-ws-pref"><input type="checkbox" checked={prefs.showSleepingWorkspaces === false}
          onChange={(event) => update({ showSleepingWorkspaces: !event.target.checked })} /> Hide sleeping</label>
        {prefs.showSleepingWorkspaces === false ? <label className="fm-ws-pref"><input type="checkbox"
          checked={!!prefs.alwaysShowDefaultBranchWorkspace}
          onChange={(event) => update({ alwaysShowDefaultBranchWorkspace: event.target.checked })} /> Except default branch</label> : null}
        {FILTERS.map(([key, label]) => <label className="fm-ws-pref" key={key}><input type="checkbox" checked={!!prefs[key]}
          onChange={(event) => update({ [key]: event.target.checked })} /> {label}</label>)}
        {choices.length > 1 ? <div className="fm-ws-projects" role="group" aria-label="Projects">
          <input type="search" aria-label="Find projects" placeholder="Find projects" value={query} onChange={(event) => setQuery(event.target.value)} />
          {choices.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase())).map((project) =>
            <label className="fm-ws-pref" key={project.id}><input type="checkbox" checked={selected.includes(project.repo!)}
              onChange={() => toggle(project.repo!)} /> {project.name}</label>)}
          {selected.length ? <button type="button" className="fm-ws-menu-item" onClick={() => update({ filterRepoIds: [] })}>Clear projects</button> : null}
        </div> : null}
      </WorkspacePopover>
      <WorkspacePopover label="Workspace options" icon={<SlidersHorizontal aria-hidden="true" />} inProjectBand={!!band}>
        {(close) => <>
        {revealActive ? <button type="button" className="fm-ws-menu-item"
          onClick={() => { close(); revealActive(); }}>Reveal active workspace</button> : null}
        <label className="fm-ws-pref">Group by
          <select aria-label="Group by" value={prefs.groupBy ?? 'repo'}
            onChange={(event) => update({ groupBy: event.target.value as SidebarPreferences['groupBy'] })}>
            <option value="repo">Project</option><option value="workspace-status">Status</option><option value="none">Host</option>
          </select>
        </label>
        <label className="fm-ws-pref">Sort by
          <select aria-label="Sort by" value={prefs.sortBy ?? 'recent'}
            onChange={(event) => update({ sortBy: event.target.value as SidebarPreferences['sortBy'] })}>
            <option value="recent">Recent</option><option value="smart">Attention</option>
            <option value="manual">Manual</option><option value="name">Name</option>
          </select>
        </label>
        <label className="fm-ws-pref"><input type="checkbox" checked={!prefs.showActiveOnly}
          onChange={(event) => update({ showActiveOnly: !event.target.checked })} /> Show full list</label>
        <label className="fm-ws-pref"><input type="checkbox" checked={prefs.showWorkspaceLineage !== false}
          onChange={(event) => update({ showWorkspaceLineage: event.target.checked })} /> Show child workspaces</label>
        </>}
      </WorkspacePopover>
    </>
  );
  return <>
    {band ? (
      <WorkspaceBand title={band.title} fold={band.fold} collapse={<Tooltip label={collapseLabel} side="bottom">{collapse}</Tooltip>}>
        {band.leading}
        {options}
        {band.trailing}
      </WorkspaceBand>
    ) : (
      <div className="fm-workspace-tools">
        <button type="button" className="fm-ws-action" aria-label="Switch worktree" title="Switch worktree" onClick={openPalette}>
          <MagnifyingGlass aria-hidden="true" />
        </button>
        {options}
        {collapse}
      </div>
    )}
    {selected.length && !orcaOptions ? <div className="fm-ws-chips" aria-label="Selected projects">
      {choices.filter((project) => selected.includes(project.repo!)).map((project) => <button key={project.id} type="button" data-surface-human-only=""
        className="fm-ws-action" onClick={() => toggle(project.repo!)} aria-label={`Remove ${project.name} filter`}>
        <span>{project.name}</span><X aria-hidden="true" />
      </button>)}
    </div> : null}
  </>;
}

export function WorkspaceBand({ title, collapse, children, fold }: { title: string; collapse?: ReactNode; children?: ReactNode;
  fold?: { open: boolean; toggle: () => void } }) {
  return (
    <div className="fm-project-band fm-section-band">
      <div className="fm-project-title">
        <h2 className="fm-section-label">{fold ? (
          <button type="button" className="fm-project-fold" aria-expanded={fold.open} data-orca-projects-fold="" onClick={fold.toggle}>
            <span className="fm-shead-title">{title}</span>
          </button>
        ) : <span className="fm-shead-title">{title}</span>}</h2>
        {collapse}
      </div>
      <div className="fm-project-actions">{children}</div>
    </div>
  );
}

export function WorkspacePalette({ projects, visits, active, choose, close }: {
  projects: readonly TreeProject[];
  visits: readonly string[];
  active: string | null;
  choose: (entry: WorkspaceEntry) => void;
  close: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const results = browseWorkspaces(projects, query);
  const recent = [...visits].reverse();
  if (!query.trim()) results.sort((a, b) => score(a.workspace.id) - score(b.workspace.id));
  function score(id: string) { const at = recent.indexOf(id); return at < 0 ? recent.length : at; }
  const cursor = Math.min(index, results.length - 1);
  useEffect(() => { input.current?.focus(); }, []);
  useDismiss(true, close, [root]);
  return <div ref={root} className="fm-workspace-palette" role="dialog" aria-label="Switch worktree">
    <div className="fm-filter">
      <input type="search" ref={input} aria-label="Search workspaces" placeholder="Search workspaces…"
        role="combobox" aria-controls="fm-workspace-results" aria-expanded={true}
        aria-activedescendant={cursor >= 0 ? `fm-workspace-result-${cursor}` : undefined}
        value={query} onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' && cursor >= 0) { event.preventDefault(); choose(results[cursor]); }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            const next = Math.max(0, Math.min(cursor + (event.key === 'ArrowUp' ? -1 : 1), results.length - 1));
            setIndex(next);
            document.getElementById(`fm-workspace-result-${next}`)?.scrollIntoView({ block: 'nearest' });
          }
        }} />
    </div>
    <div id="fm-workspace-results" role="listbox" aria-label="Workspaces">
      {results.map((entry, i) => <button type="button" id={`fm-workspace-result-${i}`} key={entry.workspace.id}
        role="option" aria-selected={i === cursor} aria-current={active === entry.workspace.id || undefined}
        className="fm-row fm-workspace-result" onPointerMove={() => setIndex(i)} onClick={() => choose(entry)}>
        <span className="fm-label">{entry.workspace.name}</span>
        <span className="fm-trail">{entry.project.name}</span>
      </button>)}
    </div>
    {results.length ? null : <p className="fm-empty__title">No results match your search</p>}
  </div>;
}

export function WorkspaceMenuItems({ workspace, statuses, set, edit }: {
  workspace: TreeWorkspace;
  statuses: readonly { id: string; label: string }[];
  set: (field: WorkspaceField, value: string | boolean) => void;
  edit: (field: 'name' | 'comment') => void;
}) {
  const [statusOpen, setStatusOpen] = useState(false);
  return <>
    <button type="button" className="fm-ws-menu-item" role="menuitem" onClick={() => set('unread', !workspace.unread)}>
      {workspace.unread ? 'Mark Read' : 'Mark Unread'}
    </button>
    <button type="button" className="fm-ws-menu-item" role="menuitem" onClick={() => edit('name')}>Edit Details…</button>
    <button type="button" className="fm-ws-menu-item" role="menuitem" onClick={() => edit('comment')}>Edit Comment…</button>
    <button type="button" className="fm-ws-menu-item" role="menuitem" onClick={() => set('pinned', !workspace.pinned)}>
      {workspace.pinned ? 'Unpin' : 'Pin'}
    </button>
    <button type="button" className="fm-ws-menu-item" role="menuitem" aria-expanded={statusOpen}
      onClick={() => setStatusOpen(!statusOpen)}>Set Status</button>
    {statusOpen ? <div role="group" aria-label="Workspace status">
      {statuses.map((status) => <button key={status.id} type="button" className="fm-ws-menu-item" role="menuitemradio"
        aria-checked={workspace.status === status.id} onClick={() => set('status', status.id)}>{status.label}</button>)}
    </div> : null}
  </>;
}

export function WorkspaceEditor({ label, initial, multiline, save, cancel }: {
  label: string;
  initial: string;
  multiline?: boolean;
  save: (value: string) => void;
  cancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  function submit(event: FormEvent) { event.preventDefault(); save(value); }
  return <form className="fm-workspace-editor fm-filter" onSubmit={submit}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }}>
    <label>{label}
      {multiline ? <textarea autoFocus value={value} onChange={(event) => setValue(event.target.value)} maxLength={4000} />
        : <input autoFocus value={value} onChange={(event) => setValue(event.target.value)} maxLength={200}
          onFocus={(event) => event.currentTarget.select()} />}
    </label>
    <div className="fm-connect-actions">
      <button type="button" className="fm-connect-copy" onClick={cancel}>Cancel</button>
      <button type="submit" className="fm-connect-copy">Save</button>
    </div>
  </form>;
}
