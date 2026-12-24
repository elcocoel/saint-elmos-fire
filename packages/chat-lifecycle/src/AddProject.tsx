// Ported in part from stablyai/orca @ ccd4592: src/renderer/src/components/sidebar/project-admission/dialog/
//   AddRepoStartSteps.tsx and add-repo-local-start-actions.ts (the "Add a project" step: the primary "Browse folder",
//   then "Other ways to add"), AddRepoCreateStep.tsx ("Create a new project": a name, "{kind} in {parent}", the path it
//   makes, "Create project"), NonGitFolderDialog.tsx ("Open as Folder", its sentence, the folder, Cancel / Open as
//   Folder), and store/repos/repo-add-actions.ts (Git first; Orca's "Not a valid git repository" asks "Open as Folder";
//   "Failed to add project" with Orca's words).
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. A step inside the New chat dialog, not a dialog of its own: the folder chosen is where the chat starts.
//   2. "Browse folder" is the Mac's own picker, opened by the engine (POST /api/folders/pick), and a folder can also be
//      typed. "Clone from URL" and SSH hosts are not ported.
//   3. The same step for every app, over the same routes: the engine adds the folder to the projects an app keeps itself
//      (Codex), and an app that keeps none starts its chat there (createSession); "Create new project" makes the
//      folder first. Its words then say "Folder", not "Git repository".
//   4. The look is the dialog's own (the hand-off overlay classes), Phosphor icons for lucide's, English labels.
'use client';

import { useEffect, useState } from 'react';
import { CaretLeft, FolderOpen, FolderSimplePlus } from '@phosphor-icons/react';
import {
  addProject,
  createProject,
  NotGitFolder,
  pickFolder,
  projectDefaults,
  type ProjectWorkspace,
} from '@elmo/orca-client/projects-api';

type Step = { kind: 'start' } | { kind: 'not-git'; folder: string; typed: string } | { kind: 'create' };

export const ADD_PROJECT_TITLE = 'Add a project';

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));
const join = (parent: string, name: string) => `${parent.replace(/\/+$/, '')}/${name}`;

export function AddProject({
  app,
  start,
  canGoBack,
  onAdded,
  onBack,
  onTitle,
  alternative,
}: {
  /** Another app's id; null for Orca. The engine knows which apps keep projects. */
  app: string | null;
  /** Where the Mac's picker opens. */
  start: string | null;
  /** There is a workspace to go back to (the dialog was opened from one). */
  canGoBack: boolean;
  onAdded: (workspace: ProjectWorkspace) => void;
  onBack: () => void;
  /** The step's title, for the dialog's head. */
  onTitle: (title: string) => void;
  alternative?: { label: string; onSelect: () => void };
}) {
  const [step, setStep] = useState<Step>({ kind: 'start' });
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const orca = app === null;

  useEffect(() => {
    onTitle(step.kind === 'not-git' ? 'Open as Folder' : step.kind === 'create' ? 'Create a new project' : ADD_PROJECT_TITLE);
  }, [step.kind, onTitle]);
  useEffect(() => {
    if (step.kind !== 'create' || parent !== null) return;
    let live = true;
    projectDefaults().then((d) => live && setParent(d.parent)).catch(() => live && setParent(''));
    return () => { live = false; };
  }, [step.kind, parent]);

  const add = async (folder: string, kind?: 'folder') => {
    setBusy(true);
    setProblem(null);
    try {
      onAdded(await addProject({ folder, kind, app }));
    } catch (error) {
      if (error instanceof NotGitFolder) setStep({ kind: 'not-git', folder: error.folder || folder, typed: folder });
      else setProblem(`Failed to add project. ${words(error)}`);
    } finally {
      setBusy(false);
    }
  };
  const browse = async () => {
    setProblem(null);
    try {
      const folder = await pickFolder(start);
      if (folder) await add(folder);
    } catch (error) {
      setProblem(words(error));
    }
  };
  const browseParent = async () => {
    try {
      const folder = await pickFolder(parent || start);
      if (folder) setParent(folder);
    } catch (error) {
      setProblem(words(error));
    }
  };
  const create = async () => {
    if (!name.trim() || !parent || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      onAdded(await createProject({ name: name.trim(), parent, app }));
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  };
  const errorLine = problem ? <p className="fm-handoff-note fm-handoff-note--error" role="status">{problem}</p> : null;

  if (step.kind === 'not-git') {
    return (
      <>
        <div className="fm-handoff-body">
          <p className="fm-handoff-description">Not a Git repository</p>
          <div className="fm-handoff-source"><span className="fm-handoff-path">{step.folder}</span></div>
          {errorLine}
        </div>
        <div className="fm-handoff-foot">
          <button type="button" className="fm-handoff-button" disabled={busy}
            onClick={() => { setProblem(null); setStep({ kind: 'start' }); }}>Cancel</button>
          <button type="button" className="fm-handoff-button fm-handoff-button--primary" disabled={busy}
            onClick={() => void add(step.folder, 'folder')}>Open as Folder</button>
        </div>
      </>
    );
  }

  if (step.kind === 'create') {
    const target = parent && name.trim() ? join(parent, name.trim()) : '';
    return (
      <>
        <div className="fm-handoff-body">
          <div className="fm-handoff-field">
            <label className="fm-handoff-label" htmlFor="fm-addproject-name">Name</label>
            <input id="fm-addproject-name" className="fm-addproject-input" data-project-name="" value={name}
              placeholder="my-project" autoComplete="off" spellCheck={false} disabled={busy}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void create(); } }} />
          </div>
          <div className="fm-handoff-source fm-addproject-where">
            <span className="fm-addproject-where-text">
              <span className="fm-handoff-source-name">{orca ? 'Git repository' : 'Folder'} in {parent || 'location not selected'}</span>
              {target ? <span className="fm-handoff-path fm-addproject-preview">{target}</span> : null}
            </span>
            <button type="button" className="fm-handoff-button" disabled={busy} onClick={() => void browseParent()}>Browse</button>
          </div>
          {errorLine}
        </div>
        <div className="fm-handoff-foot">
          <button type="button" className="fm-handoff-button" disabled={busy}
            onClick={() => { setProblem(null); setStep({ kind: 'start' }); }}>Back</button>
          <button type="button" className="fm-handoff-button fm-handoff-button--primary" data-create-project=""
            disabled={!name.trim() || !parent || busy} onClick={() => void create()}>
            {busy ? 'Creating…' : 'Create project'}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="fm-handoff-body">
        <button type="button" className="fm-addproject-action fm-addproject-action--primary" data-add-action="browse"
          disabled={busy} onClick={() => void browse()}>
          <FolderOpen aria-hidden="true" />
          <span className="fm-addproject-action-text">
            <span className="fm-addproject-action-title">Browse folder</span>
          </span>
        </button>
        <div className="fm-addproject-typed">
          <input className="fm-addproject-input" data-add-path="" value={typed} placeholder="/path/to/folder"
            aria-label="Folder path" autoComplete="off" spellCheck={false} disabled={busy}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && typed.trim()) { event.preventDefault(); void add(typed.trim()); } }} />
          <button type="button" className="fm-handoff-button" data-add-action="path" disabled={busy || !typed.trim()}
            onClick={() => void add(typed.trim())}>Add</button>
        </div>
        <div className="fm-handoff-field">
          <span className="fm-handoff-label">Other</span>
          <button type="button" className="fm-addproject-action" data-add-action="create" disabled={busy}
            onClick={() => { setProblem(null); setStep({ kind: 'create' }); }}>
            <FolderSimplePlus aria-hidden="true" />
            <span className="fm-addproject-action-text">
              <span className="fm-addproject-action-title">Create new project</span>
            </span>
          </button>
          {alternative && <button type="button" className="fm-addproject-action" disabled={busy} onClick={alternative.onSelect}>
            <FolderSimplePlus aria-hidden="true" />
            <span className="fm-addproject-action-text">
              <span className="fm-addproject-action-title">{alternative.label}</span>
            </span>
          </button>}
        </div>
        {errorLine}
      </div>
      <div className="fm-handoff-foot">
        {canGoBack ? (
          <button type="button" className="fm-handoff-button fm-addproject-back" disabled={busy} onClick={onBack}>
            <CaretLeft aria-hidden="true" />Back
          </button>
        ) : (
          <button type="button" className="fm-handoff-button" disabled={busy} onClick={onBack}>Cancel</button>
        )}
      </div>
    </>
  );
}
