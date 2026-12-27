import { Gear } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SearchField } from '@elmo/ui/SearchField';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import {
  SettingsCard, SettingsCrumbs, SettingsFold, SettingsGroup, SettingsNavigation, SettingsNote, SettingsPage, SettingsPanel, SettingsPending,
  SettingsPicker, SettingsRefresh, SettingsRow as Row, SettingsSections,
} from '@elmo/ui/settings/parts';
import type { HomeSectionViewProps } from './HomeSections';
import type { ListCommand } from './list-with-details';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { SettingsFieldRow, type BatchEdit } from './SettingsFieldRow';
import { SettingsObjectDetail } from './SettingsObject';
import { SettingsSshHosts } from './SettingsSshHosts';
import { ProjectHostLocations } from './ProjectHostLocations';
import { at } from './settings-values';
import { batchCommandFor, canChange, commandFor, handoffCommandFor, matchingSettings, modelRows, settingsFieldLinks, visibleSettings, type JsonValue, type SettingChanges,
  type SettingField, type SettingReading, type SettingsDescription, type SettingsGroup as Group, type SettingsRow, type SettingValue } from './settings-form';
import { commandCatalogue } from './command-catalogue';
import { CommandRefused, postCommand, refusal } from './view-command';
import './settings-form.css';

const unavailable: SettingReading = { state: 'unavailable' };

type BatchDraft = { revision: string; edits: Record<string, BatchEdit> };

async function readJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('Settings didn’t load');
  return response.json();
}

type SettingsFormProps = Pick<HomeSectionViewProps, 'workspace' | 'centerDetail'> & {
  home: Pick<HomeSectionViewProps['home'], 'id'> & Partial<Pick<HomeSectionViewProps['home'], 'state'>>;
  description: SettingsDescription;
  repo?: string;
  /** In Fire's Settings window, whose own navigation and title say which page this is. */
  embedded?: boolean;
  page?: string;
  firstCard?: ReactNode;
  /** Cards after the page's own groups (Orca's Settings › Agents keeps its chat history row there). */
  afterCards?: ReactNode;
  openProject?: (repo: string) => void;
  onPendingChange?: (dirty: boolean, busy: boolean) => void;
};

/** An app's settings from its description alone (settings-form.schema.json), drawn with the standard's parts: as a page of
 *  Fire's Settings window (`embedded`), or as a view of its own beside the app's list. */
export function SettingsFormView({ home, workspace, centerDetail, description: spec, repo, embedded, firstCard, afterCards, openProject, onPendingChange, page }: SettingsFormProps) {
  const [rows, setRows] = useState<SettingsRow[]>();
  const [catalogue, setCatalogue] = useState<ListCommand[]>([]);
  const [scope, setScope] = useState('');
  const [category, setCategory] = useState(spec.categoryLabel ? spec.groups[0]?.id ?? '' : '');
  const pageId = page ?? spec.defaultPage ?? spec.pages?.[0]?.id;
  const [fieldPick, setFieldPick] = useState('');
  const [query, setQuery] = useState('');
  const [changes, setChanges] = useState<Record<string, SettingChanges>>({});
  const [batch, setBatch] = useState<BatchDraft>();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const [resets, setResets] = useState(0);
  // A map's or list's own page inside the panel (Orca's "value ›"): which setting, and the path inside it.
  const [opened, setDetail] = useState<{ field: SettingField; path: string[] }>();
  const saving = useRef(false);
  const [confirming, setConfirming] = useState<{
    changes: SettingChanges; trigger: HTMLElement; label: string; field?: SettingField; batchRevision?: string; undo?: () => void;
  }>();
  const life = useRef<AbortController>();
  const selected = rows?.find(row => row.ref.id === (scope || (spec.inventory && workspace?.id))) ?? rows?.[0];
  const command = commandFor(spec, catalogue);
  const applyCommand = batchCommandFor(spec, catalogue);
  const canBatch = !!applyCommand && !!selected?.entity.batchRevision && selected.entity.access === 'editable';
  const draft = (selected && changes[selected.ref.id]) ?? {};
  // No Save where nothing can be saved: the page says it is read-only instead, once.
  const savable = !!command && selected?.entity.access === 'editable'
    && spec.groups.some(group => group.fields.some(field => canChange(field, selected.entity.values[field.id] ?? unavailable, true)));
  const headLocked = !embedded && !spec.note && (!spec.commit || catalogue.length > 0 && !savable);
  const pending = Object.entries(batch?.edits ?? {}).filter(([, edit]) => edit.value !== undefined || edit.error);
  const dirty = pending.length > 0 || Object.values(changes).some(fields => Object.keys(fields).length > 0);
  useEffect(() => { onPendingChange?.(dirty, busy); }, [onPendingChange, dirty, busy]);
  useEffect(() => () => onPendingChange?.(false, false), [onPendingChange]);
  const pendingValues = Object.fromEntries(pending.flatMap(([key, edit]) => edit.value === undefined ? [] : [[key, edit.value]]));
  const configured = spec.groups.flatMap(group => {
    // Orca's own list still leaves out what Fire sets once for every app; every other app shows all of its settings.
    const fields = group.fields.filter(field => (spec.home !== 'orca' || field.unified !== 'notifications' && field.unified !== 'terminal')
      && (!spec.configuredOnly || selected?.entity.values[field.id] !== undefined));
    return fields.length ? [{ ...group, fields }] : [];
  });
  const matching = matchingSettings(configured, category, query);
  const links = settingsFieldLinks(modelRows(configured, spec.groups), selected?.entity.values ?? {}, !!spec.fieldNavigation);
  const activeField = !query && links.some(field => field.id === fieldPick) ? fieldPick : '';
  const groups = activeField ? matching.flatMap(group => {
    const fields = group.fields.filter(field => field.id === activeField);
    return fields.length ? [{ ...group, fields }] : [];
  }) : matching;
  const scopes = rows && rows.length > 1 ? rows : [];
  const useScopeList = !spec.categoryLabel && !links.length && scopes.length > 0;
  const centerFill = centerDetail !== undefined && !spec.categoryLabel && !links.length && !scopes.length;
  const kind = spec.inventory ?? 'settingsScope';
  const url = '/api/world?' + new URLSearchParams({ home: home.id, kind, ...(repo ? { repo } : {}),
    ...((spec.workspaceScoped || spec.scope === 'workspace') && workspace ? { workspace: workspace.id } : {}) });
  const hasActions = !!(spec.commit || spec.batch) || spec.groups.some(group => group.fields.some(field => field.kind === 'handoff' && !!field.launch));
  // `data-sidebar-center-fill` on the shell while this view fills the center from the side panel (shell.css folds the
  // panel then). Set here, before paint, rather than by `.fm-shell:has(.fm-sidebar [data-center-fill])`: in Chromium that
  // rule made every change anywhere in the window restyle all of it (focusing the other pane of a split: two thirds of
  // its style work).
  const settingsRoot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shell = centerFill && settingsRoot.current?.closest('.fm-sidebar') ? settingsRoot.current.closest('.fm-shell') : null;
    if (!shell) return;
    shell.setAttribute('data-sidebar-center-fill', '');
    return () => shell.removeAttribute('data-sidebar-center-fill');
  }, [centerFill]);
  const currentPage = spec.pages?.find(page => page.id === pageId);
  const pageScroll = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (pageScroll.current) pageScroll.current.scrollTop = 0;
  }, [pageId, query, repo]);
  useLayoutEffect(() => {
    // A detail page opens at its top, in whichever panel scrolls it (this page's, or Fire's settings window's).
    const scroller = pageScroll.current?.closest('.fm-settings-page-scroll') ?? pageScroll.current;
    if (scroller) scroller.scrollTop = 0;
  }, [opened]);
  useEffect(() => { setDetail(undefined); }, [pageId, category, fieldPick, query, repo, selected?.ref.id]);
  const closeDetail = (fieldId: string) => {
    setDetail(undefined);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(fieldId)}"] button`)?.focus());
  };

  async function refresh(signal: AbortSignal) {
    const snapshot = await readJson<{ entities: SettingsRow[]; unavailable: unknown[] }>(url, { signal });
    if (snapshot.unavailable.length) throw new Error('Settings didn’t load');
    if (!signal.aborted) setRows(snapshot.entities.filter(row => row.ref.home === home.id && row.ref.kind === kind));
  }

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    setRows(undefined);
    setFeedback(undefined);
    setBusy(false);
    void refresh(controller.signal).catch(() => { if (!controller.signal.aborted) setRows([]); });
    if (hasActions) void commandCatalogue(home).then(commands => { if (!controller.signal.aborted) setCatalogue(commands); },
      () => { if (!controller.signal.aborted) setCatalogue([]); });
    return () => controller.abort();
  }, [home.id, home.state, url, hasActions]);

  async function save(values: SettingChanges, field?: SettingField, batchRevision?: string) {
    const signal = life.current?.signal;
    const action = batchRevision ? applyCommand : command;
    if (!action || !selected || saving.current || !signal || signal.aborted) return;
    saving.current = true;
    setBusy(true);
    setFeedback(undefined);
    let saved = false;
    try {
      const response = await fetch('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ operation: 'invoke', action: action.name, target: selected.ref,
          arguments: { revision: batchRevision ?? selected.entity.revision, changes: values, ...(batchRevision ? { confirmed: true } : {}) } }),
      });
      const answer: { ok: boolean; code?: string; message?: string; result?: { view?: { saved?: boolean } } } | undefined
        = await response.json().catch(() => undefined);
      if (batchRevision && answer?.code === 'stale' && !signal.aborted) setBatch(undefined);
      if (answer?.code === 'read_only_preview' && !signal.aborted) {
        // A read-only preview refuses every change: the controls go back to the real values.
        setBatch(undefined);
        setChanges(drafts => ({ ...drafts, [selected.ref.id]: {} }));
        setResets(count => count + 1);  // typed text too
      }
      if (!response.ok || !answer?.ok || !answer.result?.view?.saved) throw new CommandRefused(answer?.message, answer?.code);
      saved = true;
      await refresh(signal);
      if (signal.aborted) return;
      if (batchRevision) setBatch(undefined);
      else setChanges(drafts => ({ ...drafts, [selected.ref.id]: {} }));
      const needsRestart = field?.restart || spec.groups.some(group => group.fields.some(item => item.restart && item.id in values));
      setFeedback({ text: needsRestart ? 'Saved. Restart the app to use it' : 'Saved.' });
    } catch (error) {
      const refreshed = await refresh(signal).then(() => true, () => false);
      if (!signal.aborted) {
        if (batchRevision && saved) {
          setBatch(undefined);
          if (!refreshed) setRows([]);
          setFeedback({ text: refreshed ? 'Saved.' : 'Saved. Refresh to see it', error: !refreshed });
        } else {
          setFeedback({ text: refusal(error, 'Not saved'), error: true });
        }
      }
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  async function launch(action: ListCommand) {
    const signal = life.current?.signal;
    if (!selected || !signal || signal.aborted || saving.current) return;
    saving.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const view = await postCommand<{ opened?: boolean }>({ operation: 'invoke', action: action.name, target: selected.ref, arguments: {} }, signal);
      if (!view?.opened) throw new Error();
      if (!signal.aborted) setFeedback({ text: 'Opened in the terminal.' });
    } catch (error) {
      if (!signal.aborted) setFeedback({ text: refusal(error, 'The terminal didn’t open'), error: true });
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const hostAction = (action: string) => catalogue.find(entry => entry.name === `projectHostSetup.${action}`
    && entry.support.state === 'supported');
  async function invokeHost(action: string, args: Record<string, string | boolean>) {
    const signal = life.current?.signal;
    const command = hostAction(action);
    if (!command || !selected || selected.entity.access !== 'editable' || saving.current || !signal || signal.aborted) return false;
    saving.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const view = await postCommand<{ result?: { repo?: { id?: string } } }>({ operation: 'invoke', action: command.name, arguments: args }, signal);
      const savedRepo = view?.result?.repo?.id;
      if (savedRepo && openProject && (action === 'setupExistingFolder' || action === 'clone')) {
        if (!signal.aborted) openProject(savedRepo);
      } else {
        await refresh(signal);
        if (!signal.aborted) setFeedback({ text: 'Saved.' });
      }
      return true;
    } catch (error) {
      if (!signal.aborted) setFeedback({ text: refusal(error, 'Not changed'), error: true });
      return false;
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function requestSave(values: SettingChanges, trigger: HTMLElement, field?: SettingField, undo?: () => void) {
    const turningOff = field?.kind === 'toggle' && values[field.id] === false;
    const label = (turningOff ? undefined : field?.confirm) ?? (command?.confirm === 'human' ? spec.commit?.label : undefined);
    if (label) setConfirming({ changes: values, trigger, field, label, undo });
    else void save(values, field);
  }

  function edit(field: SettingField, value: SettingValue | null, trigger: HTMLElement, undo?: () => void) {
    if (!selected || !command || busy) return;
    if (spec.commit?.mode === 'immediate') requestSave({ [field.id]: value }, trigger, field, undo);
    else setChanges(current => ({ ...current, [selected.ref.id]: { ...current[selected.ref.id], [field.id]: value } }));
  }

  function stage(field: SettingField, next: BatchEdit) {
    const revision = selected?.entity.batchRevision;
    if (!revision || !canBatch || saving.current) return;
    const currentValue = field.dependsOn && pendingValues[field.dependsOn] !== undefined
      ? field.default : selected.entity.values[field.id]?.value;
    setBatch(current => {
      const edits = { ...current?.edits };
      if (next.value !== (edits[field.id]?.value ?? currentValue)) {
        for (const group of spec.groups) for (const dependent of group.fields) {
          if (dependent.dependsOn === field.id) delete edits[dependent.id];
        }
      }
      const sameValue = next.value === null ? currentValue === undefined
        : JSON.stringify(next.value) === JSON.stringify(currentValue);
      if (sameValue && !next.error && next.input === undefined) delete edits[field.id];
      else edits[field.id] = sameValue ? { input: next.input, error: next.error } : next;
      return { revision: pending.length ? current?.revision ?? revision : revision, edits };
    });
    setFeedback(undefined);
  }

  function chooseScope(id: string) {
    setScope(id);
    setFieldPick('');
    setFeedback(undefined);
  }

  const scopeLabel = spec.scopeLabel ?? 'Scope';
  const scopeName = (row: SettingsRow) => row.entity.label + (row.entity.detail ? ' · ' + row.entity.detail : '');
  const search = spec.searchLabel && <div className="fm-list-search fm-world-toolbar">
    <SearchField label={spec.searchLabel} value={query} change={setQuery} />
  </div>;

  function drawFields(fields: SettingField[]) {
    if (!selected) return null;
    return fields.map(field => {
      const handoff = handoffCommandFor(spec, field, catalogue);
      const isBatch = field.access === 'batch';
      let reading = selected.entity.values[field.id] ?? unavailable;
      if (field.dependsOn && pendingValues[field.dependsOn] !== undefined) {
        reading = { ...reading, value: field.default };
      }
      if (field.kind === 'choice' && field.dependsOn && reading.choicesByValue) {
        const parent = pendingValues[field.dependsOn] ?? selected.entity.values[field.dependsOn]?.value ?? 'default';
        reading = { ...reading, options: [{ label: field.unsetLabel ?? 'Default', value: '' },
          ...(reading.choicesByValue[String(parent)] ?? [])] };
      }
      const effortId = field.kind === 'choice' ? field.effortField : undefined;
      const effort = effortId && spec.groups.flatMap(group => group.fields).find(item => item.id === effortId);
      return <SettingsFieldRow key={selected.ref.id + ':' + field.id + ':' + resets} field={field} spec={spec}
        reading={reading} draft={isBatch ? pendingValues[field.id] : draft[field.id]} busy={busy}
        writable={isBatch ? canBatch : !!command && selected.entity.access === 'editable'}
        refuse={() => setFeedback(undefined)}
        batchEdit={isBatch ? batch?.edits[field.id] : undefined}
        stage={isBatch && canBatch ? next => stage(field, next) : undefined}
        launch={handoff ? () => void launch(handoff) : undefined}
        edit={(value, trigger, undo) => isBatch ? stage(field, { value }) : edit(field, value, trigger, undo)}
        reset={trigger => edit(field, null, trigger)}
        openDetail={() => setDetail({ field, path: [] })}
        headLocked={headLocked}
        effort={effort ? { field: effort, reading: selected.entity.values[effort.id] ?? unavailable, draft: draft[effort.id],
          edit: (value, trigger) => edit(effort, value, trigger) } : undefined}
        pageNote={embedded ? currentPage?.description : spec.note} />;
    });
  }

  /** The app's groups, each a titled card. Its rarer rows (`collapsed`) fold, as the last rows of the card above them. */
  function drawGroups(shownGroups: Group[]) {
    const groups = modelRows(shownGroups, spec.groups);
    const icon = (group: Group) => group.agent && <AgentIcon agent={group.agent} />;
    const fold = (group: Group) => <SettingsFold key={group.id} label={group.label} icon={icon(group)}>{drawFields(group.fields)}</SettingsFold>;
    const cards: { group: Group; folds: Group[] }[] = [];
    for (const group of groups) {
      const above = cards.at(-1);
      if (group.collapsed && above) above.folds.push(group);
      else cards.push({ group, folds: [] });
    }
    return cards.map(({ group, folds }) => {
      if (group.collapsed) return <SettingsGroup key={group.id}>{[group, ...folds].map(fold)}</SettingsGroup>;
      const all = spec.groups.find(candidate => candidate.id === group.id)?.fields ?? [];
      return <SettingsGroup key={group.id} title={group.label} icon={icon(group)}>
        {group.presentation === 'ssh-hosts' && selected ? <SettingsSshHosts readings={selected.entity.values} pending={pendingValues} editable={canBatch && !busy}
          stage={(id, value) => {
            const field = all.find(candidate => candidate.id === id);
            if (field) stage(field, { value });
          }} />
          : group.presentation === 'project-hosts' ? drawHosts(group, all) : drawFields(group.fields)}
        {folds.map(fold)}
      </SettingsGroup>;
    });
  }

  function drawHosts(group: Group, all: SettingField[]) {
    if (!selected) return null;
    const path = all.find(field => field.kind === 'path' && field.access === 'read-only');
    const others = all.find(field => field.kind === 'list' && field.presentation === 'host-locations');
    const current = path && selected.entity.values[path.id];
    const reading = others && selected.entity.values[others.id];
    const currentHost = current?.hostLocations?.[0];
    return <>
      <ProjectHostLocations current={currentHost ? { location: currentHost, path: String(current?.value ?? '') } : undefined}
        locations={reading?.hostLocations ?? []} paths={Array.isArray(reading?.value) ? reading.value : []}
        enabled={!busy && !!command && selected.entity.access === 'editable'} setup={reading?.hostSetup}
        supports={action => !!hostAction(action)} invoke={invokeHost} open={openProject} />
      {drawFields(group.fields.filter(field => field !== path && field !== others))}
    </>;
  }

  // A write the connection refuses outright (a session that may not write), or a read-only preview, says so, once.
  const limit = catalogue.find(entry => (entry.name === spec.commit?.command || entry.name === spec.batch?.command)
    && spec.families.includes(entry.family) && (entry.support.state === 'denied' || 'note' in entry.support))?.support as
    { reason?: string; note?: string } | undefined;
  const limitText = limit?.note ?? limit?.reason;
  const note = feedback ?? (limitText ? { text: limitText, error: false } : undefined);
  const said = note && <SettingsNote tone={note.error ? 'error' : undefined} live>{note.text}</SettingsNote>;
  const refreshButton = <SettingsRefresh busy={busy} onRefresh={() => {
    const signal = life.current?.signal;
    if (signal) void refresh(signal).then(() => setFeedback(undefined), () => setFeedback({ text: 'Didn’t refresh', error: true }));
  }} />;
  const confirmation = confirming && selected && <WorldCommandConfirm pending={{
    action: { label: confirming.label }, trigger: confirming.trigger,
    title: confirming.batchRevision || confirming.field?.confirm ? undefined : selected.entity.label,
    question: confirming.batchRevision ? spec.batch?.confirm : undefined,
    cancelLabel: confirming.batchRevision ? 'Cancel' : undefined,
  }} onClose={() => { confirming.undo?.(); confirming.trigger.focus(); setConfirming(undefined); }} onConfirm={() => {
    setConfirming(undefined);
    confirming.trigger.focus();
    void save(confirming.changes, confirming.field, confirming.batchRevision);
  }} />;
  const loading = rows ? embedded ? 'Settings didn’t load' : 'Settings didn’t load' : 'Loading settings…';

  // A map or list has a page of its own: the way back, then what it holds.
  const objectPage = () => {
    if (!opened || !selected) return null;
    const root = selected.entity.values[opened.field.id]?.value as JsonValue | undefined;
    const names = [opened.field.label, ...opened.path];
    return <SettingsPage humanOnly scrollRef={pageScroll} description={!opened.path.length && opened.field.help ? opened.field.help : undefined}
      title={<SettingsCrumbs above={[
        { label: currentPage?.label ?? spec.title, go: () => closeDetail(opened.field.id) },
        ...names.slice(0, -1).map((name, index) => ({ label: name, go: () => setDetail({ field: opened.field, path: opened.path.slice(0, index) }) })),
      ]}>{names.at(-1)}</SettingsCrumbs>}
      actions={embedded ? <>{said}{refreshButton}</> : undefined}>
      <SettingsObjectDetail value={at(root, opened.path)} parent={opened.path.at(-1) ?? opened.field.id.split('.').at(-1) ?? ''}
        open={name => setDetail({ field: opened.field, path: [...opened.path, name] })} />
    </SettingsPage>;
  };
  const choosing = selected && scopes.length > 0 && <SettingsPicker label={scopeLabel} display={scopeName(selected)} editable={!busy}
    options={scopes.map(row => ({ label: scopeName(row), checked: row.ref.id === selected.ref.id, action: () => chooseScope(row.ref.id) }))} />;

  // An app that takes a whole scope's changes at once: they wait here until the user applies them.
  const scopeFooter = selected && spec.commit?.mode === 'scope' && savable && <SettingsPending discard="Discard changes" apply={spec.commit.label}
    busy={busy || !Object.keys(draft).length} onDiscard={() => { setChanges(current => ({ ...current, [selected.ref.id]: {} })); setFeedback(undefined); }}
    onApply={event => requestSave(draft, event.currentTarget)} />;

  if (embedded) {
    if (opened && selected) return objectPage();
    const available = selected ? configured.flatMap(group => {
      const fields = group.fields.filter(field => {
        const reading = selected.entity.values[field.id];
        return field.kind === 'handoff' ? !!handoffCommandFor(spec, field, catalogue) : reading && reading.state !== 'unavailable';
      });
      return fields.length ? [{ ...group, fields }] : [];
    }) : [];
    const visible = visibleSettings(available, selected?.entity.values ?? {}, { ...draft, ...pendingValues });
    const pageGroups = currentPage ? currentPage.groups.flatMap(id => visible.filter(group => group.id === id)) : visible;
    const batchSpec = spec.batch;
    return <SettingsPage title={null} scrollRef={pageScroll} humanOnly
      description={currentPage?.description || (selected?.entity.detail ? <p><code>{selected.entity.detail}</code></p> : undefined)}
      actions={(rows || feedback) && <>{said}{refreshButton}</>}
      footer={<>
        {Object.keys(draft).length > 0 && scopeFooter}
        {batch && batchSpec && pending.length > 0 && <SettingsPending busy={busy} blocked={!canBatch || pending.some(([, edit]) => !!edit.error)} apply="Apply"
          status={busy ? 'Applying settings…' : `${pending.length} pending ${pending.length === 1 ? 'change' : 'changes'}`}
          onDiscard={() => { setBatch(undefined); setFeedback(undefined); }} onApply={event => {
            const values: SettingChanges = {};
            for (const group of spec.groups) {
              for (const field of group.fields) {
                const value = pendingValues[field.id];
                if (value !== undefined) values[field.id] = typeof value === 'number' && field.batchMultiplier
                  ? value * field.batchMultiplier : value;
              }
            }
            setConfirming({ changes: values, trigger: event.currentTarget, label: batchSpec.label, batchRevision: batch.revision });
          }} />}
        {confirmation}
      </>}>
      {firstCard}
      {/* Where the app writes (Gemini's "Apply To", a settings source): the app's own choice, as a row. */}
      {choosing && <SettingsCard><Row label={scopeLabel}>{choosing}</Row></SettingsCard>}
      {!selected ? <SettingsNote live>{loading}</SettingsNote>
        : pageGroups.length ? drawGroups(pageGroups) : <SettingsNote live>{spec.emptyLabel ?? 'No settings'}</SettingsNote>}
      {afterCards}
    </SettingsPage>;
  }

  // Beside the app's list, the head names the view; in the list's own column the list's title does.
  const detail = <SettingsPanel data-surface-human-only="" title={centerDetail === undefined ? undefined : spec.title} icon={centerDetail !== undefined && <Gear aria-hidden />} scrollRef={pageScroll}
    actions={selected && <>{said}{headLocked && <SettingsNote>Read-only</SettingsNote>}{refreshButton}</>}
    footer={scopeFooter}>
    {centerFill && search}
    {!selected ? <SettingsNote live>{loading}</SettingsNote> : opened ? <SettingsSections>{objectPage()}</SettingsSections> : <>
      <SettingsNote>{selected.entity.label}{selected.entity.detail && <> · <code>{selected.entity.detail}</code></>}</SettingsNote>
      {spec.note && <SettingsNote>{spec.note}</SettingsNote>}
      {groups.length ? drawGroups(groups) : <SettingsNote>{query ? 'No matches' : spec.emptyLabel ?? 'No matches'}</SettingsNote>}
    </>}
  </SettingsPanel>;

  // The user's alone: an agent reading the window sees an app's settings, and presses none of them.
  return <div ref={settingsRoot} className="fm-settings" data-center-fill={centerFill || undefined} data-surface-human-only="">
    {!centerFill && <div className="fm-settings-navigation">
      <div className="fm-list-title"><h2>{spec.title}</h2></div>
      {!useScopeList && choosing}
      {search}
      {useScopeList && <SettingsNavigation label={scopeLabel} items={scopes.map(row => ({ value: row.ref.id, label: scopeName(row),
        current: row.ref.id === selected?.ref.id, disabled: busy, open: () => chooseScope(row.ref.id) }))} />}
      {spec.categoryLabel && <SettingsNavigation label={spec.categoryLabel} items={spec.groups.map(group => ({ value: group.id, label: group.label ?? group.id,
        current: !query && group.id === category, open: () => { setCategory(group.id); setFieldPick(''); setQuery(''); setFeedback(undefined); } }))} />}
      {links.length > 0 && <SettingsNavigation label={spec.fieldNavigation?.label ?? 'Events'} code={spec.fieldNavigation?.mark} items={links.map(field => ({
        value: field.id, label: field.kind === 'records' ? <code>{field.label}</code> : field.label, current: field.id === activeField, open: () => {
          setFieldPick(field.id === activeField ? '' : field.id);
          if (spec.categoryLabel) setCategory(configured.find(group => group.fields.includes(field))?.id ?? '');
          setQuery('');
        } }))} />}
    </div>}
    {centerDetail === undefined ? detail : centerDetail && createPortal(detail, centerDetail)}
    {confirmation}
  </div>;
}
