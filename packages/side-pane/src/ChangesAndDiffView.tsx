'use client';

import { ArrowClockwise, ArrowCounterClockwise, ArrowDown, ArrowDownLeft, ArrowRight, ArrowUp, ArrowUpRight, CaretDown, CaretRight, Check,
  DotsThree, FileText, GitBranch, Minus, Plus, X } from '@phosphor-icons/react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { surfaceActions } from '@/lib/surface/actions';
import { orcaChatEndpoint as chatEndpoint } from '@/viewmodels/useSwitchBoardVM';
import { DiffView } from '@/shared/transcript-widgets/DiffView';
import { normalizeTextDiff, type NormalizedDiff } from '@/shared/transcript-widgets/diff';
import { Tooltip } from '@elmo/ui/Tooltip';
import { useDismiss } from '@elmo/ui/dismiss';
import { keepMenuWhole } from '@elmo/ui/menu-whole';
import { ChangeHistory } from './ChangeHistory';
import type { HomeSectionViewProps } from './HomeSections';
import { PanelHead } from './PanelHead';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { ViewTextArea } from './ViewTextArea';
import { arrangeChanges, bindChangeAction, changesJson, invokeChange, matchesChangePredicates,
  type BoundChangeAction, type ChangeDisplay, type ChangeSlot, type ChangesDescription } from './changes-and-diff';
import { humanText, readField, type ListCommand, type ListEntity } from './list-with-details';
import { commandCatalogue } from './command-catalogue';
import { refusal } from './view-command';
import './changes-and-diff.css';

type Pending = {
  binding: BoundChangeAction;
  trigger: HTMLButtonElement;
  title?: string;
};
type Menu = { key: string; trigger: HTMLButtonElement };
type DiffState = { key: string; content?: NormalizedDiff; version?: string };
const icons = { add: Plus, remove: Minus, undo: ArrowCounterClockwise, fetch: ArrowClockwise, pull: ArrowDownLeft, push: ArrowUpRight };

function SummaryField({ item, entity }: { item: ChangeDisplay; entity: unknown }) {
  const value = readField(entity, item.field);
  if (item.format === 'ahead' || item.format === 'behind') {
    if (typeof value !== 'number' || value <= 0) return null;
    const Icon = item.format === 'ahead' ? ArrowUp : ArrowDown;
    return <span className="fm-changes-count" aria-label={`${item.label} ${value}`}><Icon aria-hidden />{value}</span>;
  }
  const text = humanText(value);
  if (!text) return null;
  const label = item.format === 'branch' ? text.replace(/^refs\/heads\//, '') : item.format === 'revision' ? text.slice(0, 8) : text;
  return <span className="fm-changes-scope-value" aria-label={`${item.label} ${label}`} title={label}>
    {item.format === 'upstream' && <ArrowRight aria-hidden />}{item.mark ? <code>{label}</code> : label}
  </span>;
}

export function ChangesAndDiffView({ description, home, workspace, centerDetail, chatId }: HomeSectionViewProps & {
  description: ChangesDescription;
}) {
  const { header, collections: [collection], actions, diff, history, states } = description;
  const workspaceKind = workspace?.kind ?? 'worktree';
  const workspaceId = (!collection.workspaceKind || collection.workspaceKind === workspaceKind) ? workspace?.id : undefined;
  const [snapshot, setSnapshot] = useState<ListEntity | null>();
  const [catalogue, setCatalogue] = useState<ListCommand[]>([]);
  const [selection, select] = useState<string>();
  const [historyOwnsCenter, setHistoryOwnsCenter] = useState(false);
  const [patch, setPatch] = useState<DiffState>();
  const [message, setMessage] = useState('');
  const [revision, setRevision] = useState(0);
  const [mutation, setMutation] = useState(0);
  const [pending, setPending] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const awaitingRefresh = useRef(0);
  const statusRequest = useRef<AbortController>();
  const [failed, setFailed] = useState<string>();
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const [menu, setMenu] = useState<Menu>();
  const menuRoot = useRef<HTMLDivElement>(null);
  const diffId = useId();
  const entity = snapshot?.entity;
  const groups = useMemo(() => arrangeChanges(description, entity), [description, entity]);
  const summary = Object.fromEntries(groups.map(group => [group.id, group.rows.length]));
  const selectedGroup = groups.find(group => group.rows.some(row => row.key === selection));
  const selected = selectedGroup?.rows.find(row => row.key === selection);

  useDismiss(!!menu, how => {
    setMenu(undefined);
    if (how === 'escape') menu?.trigger.focus();
  }, [menuRoot]);
  // The menu hangs under its row inside the list: near the list's end it was cut.
  const popover = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (menu && popover.current) keepMenuWhole(popover.current); }, [menu]);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    statusRequest.current = controller;
    const query = new URLSearchParams({ home: home.id, kind: collection.entity, workspace: workspaceId });
    void changesJson<{ ok: boolean; entities: ListEntity[] }>('/api/world?' + query, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        const next = result.ok && result.entities.find(({ ref, entity }) => ref.home === home.id
          && ref.kind === collection.entity && readField(entity, collection.workspace) === workspaceId);
        setSnapshot(next || null);
        if (next) {
          const keys = new Set(arrangeChanges(description, next.entity).flatMap(group => group.rows.map(row => row.key)));
          select(current => current && keys.has(current) ? current : undefined);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setSnapshot(null); })
      .finally(() => {
        if (statusRequest.current === controller) statusRequest.current = undefined;
        if (controller.signal.aborted || !mutation || awaitingRefresh.current !== mutation) return;
        awaitingRefresh.current = 0;
        inFlight.current = false;
        setBusy(false);
      });
    return () => controller.abort();
  }, [home.id, workspaceId, collection, description, revision, mutation]);

  useEffect(() => {
    if (!workspaceId) return;
    let current = true;
    void commandCatalogue(home).then(commands => { if (current) setCatalogue(commands); }, () => {});
    return () => { current = false; };
  }, [home.id, home.state, workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    const refresh = () => {
      if (!document.hidden && !inFlight.current && !statusRequest.current) setRevision(value => value + 1);
    };
    const timer = window.setInterval(refresh, 4_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [workspaceId]);

  const bindings = (slot: ChangeSlot, context: Partial<Parameters<typeof bindChangeAction>[3]> = {}) => {
    if (!workspaceId || !snapshot) return [];
    return actions.filter(action => action.slot === slot).flatMap(action => bindChangeAction(description, action, catalogue, {
      workspace: { home: home.id, kind: 'workspace', id: workspaceId },
      entity, ref: snapshot.ref, summary, input: header.input && { [header.input.id]: message.trim() }, ...context,
    }) ?? []);
  };
  const loadDiff = selected && bindings('selection', { row: selected }).find(binding => binding.action.id === diff.action);
  // A compact request key survives status polling and rejects stale responses after switching areas.
  const diffRequest = loadDiff && JSON.stringify(loadDiff);
  const selectedKey = selected?.key;
  const selectedPath = selected?.path;
  useEffect(() => {
    if (!selectedKey || !selectedPath || busy) return;
    if (!diffRequest) {
      setPatch({ key: selectedKey });
      return;
    }
    const controller = new AbortController();
    const binding: BoundChangeAction = JSON.parse(diffRequest);
    void invokeChange(binding, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const before = readField(result, diff.before);
      const after = readField(result, diff.after);
      const content = typeof before === 'string' && typeof after === 'string' && matchesChangePredicates(diff.when, { result })
        ? normalizeTextDiff(selectedPath, before, after) : undefined;
      const version = readField(result, diff.selectionVersion);
      setPatch({ key: selectedKey, content, version: typeof version === 'string' ? version : undefined });
    }).catch(() => { if (!controller.signal.aborted) setPatch({ key: selectedKey }); });
    return () => controller.abort();
  }, [selectedKey, selectedPath, diffRequest, diff, revision, busy]);

  async function run({ binding, trigger }: Pending) {
    if (inFlight.current || !binding.enabled) return;
    inFlight.current = true;
    setBusy(true);
    setPending(undefined);
    setFailed(undefined);
    try {
      await invokeChange(binding);
      if (binding.action.id === header.input?.action) setMessage('');
    } catch (refused) {
      setFailed(refusal(refused, states.actionFailed));
    } finally {
      // Keep a completed write's patch and line actions off screen until the live diff comes back.
      setPatch(undefined);
      awaitingRefresh.current = mutation + 1;
      setMutation(mutation + 1);
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    }
  }

  const request = (binding: BoundChangeAction, trigger: HTMLButtonElement, title?: string) => {
    setMenu(undefined);
    const operation = { binding, trigger, title };
    if (binding.confirm) setPending(operation);
    else void run(operation);
  };
  const actionButtons = (items: BoundChangeAction[], title?: string, anchor?: HTMLButtonElement) =>
    items.map(binding => {
      const { id, label, icon } = binding.action;
      const Icon = icon && icons[icon];
      const control = <button type="button" className={anchor ? 'fm-overlay-item' : Icon ? 'fm-ws-action' : 'fm-changes-text-action'}
        aria-label={label} disabled={busy || !binding.enabled} data-danger={binding.confirm || undefined}
        onClick={event => request(binding, anchor ?? event.currentTarget, title)}>
        {Icon && <Icon aria-hidden />}{(anchor || !Icon) && label}
      </button>;
      return anchor || !Icon ? <span key={id}>{control}</span> : <Tooltip key={id} label={label} side="left">{control}</Tooltip>;
    });
  const overflow = (key: string, label: string, items: BoundChangeAction[], title?: string, split?: boolean) => {
    if (!items.length) return null;
    const Icon = split ? CaretDown : DotsThree;
    const open = menu?.key === key;
    return <div className="fm-changes-menu" ref={open ? menuRoot : undefined}>
      <Tooltip label={label} side="left"><button type="button" className="fm-ws-action" aria-label={label} aria-expanded={open}
        disabled={busy} onClick={event => setMenu(open ? undefined : { key, trigger: event.currentTarget })}>
        <Icon aria-hidden />
      </button></Tooltip>
      {open && <div className="fm-changes-popover" role="group" aria-label={label} ref={popover}>{actionButtons(items, title, menu.trigger)}</div>}
    </div>;
  };

  async function prepareDraft(text: string) {
    if (!chatId) return false;
    const endpoint = chatEndpoint(chatId);
    const draft = await surfaceActions.execute(endpoint, {
      conversationId: chatId, request: { operation: 'invoke', action: 'composer.readDraft' },
    });
    const existing = readField(draft.result, 'text');
    if (!draft.ok || typeof existing !== 'string') return false;
    const written = await surfaceActions.execute(endpoint, {
      conversationId: chatId,
      request: { operation: 'invoke', action: 'composer.setDraft', arguments: {
        expectedText: existing, text: existing ? `${existing}

${text}` : text,
      } },
    });
    return written.ok;
  }

  const { input } = header;
  const workspaceActions = bindings('workspace');
  const primary = workspaceActions.find(binding => binding.action.id === input?.action);
  const remote = bindings('workspace-menu');
  const showRevision = !humanText(readField(entity, header.scope.field)) && header.revision;
  const status = !workspaceId || snapshot === null ? states.unavailable : !snapshot ? states.loading
    : !groups.some(group => group.rows.length) ? states.empty : undefined;
  const selectedPatch = patch?.key === selectedKey ? patch : undefined;
  const rowTrigger = useRef<HTMLButtonElement>();
  const detail = selected && selectedGroup && <section className="fm-changes-diff" id={diffId} aria-label={diff.label}>
    <header className="fm-changes-diff-head">
      <FileText aria-hidden /><h3 title={selected.path}>{collection.row.pathMark ? <code>{selected.path}</code> : selected.path}</h3>
      <span>{selectedGroup.label}</span>
      <Tooltip label="Close diff" side="left"><button type="button" className="fm-ws-action" aria-label="Close diff" onClick={() => {
        select(undefined);
        rowTrigger.current?.focus();
      }}><X aria-hidden /></button></Tooltip>
    </header>
    <div className="fm-changes-diff-body">
      {!selectedPatch?.content ? <p className="fm-world-note" role="status">{selectedPatch ? states.noDiff : states.diffLoading}</p>
        : <DiffView key={JSON.stringify([selected.key, selectedPatch.version])} path={selected.path} diff={selectedPatch.content}
            lineSelection={!!selectedPatch.version && !!bindings('lines', { row: selected }).length}
            hunkTools={(_, range, { edits, selected: picked }) => {
              const version = selectedPatch.version;
              const hunk = { ...range, ...(version && { version, edits }) };
              const items = bindings('hunk', { row: selected, hunk }).filter(item =>
                version || !Object.hasOwn(item.action.arguments ?? {}, 'version'));
              if (version && picked.length) items.push(...bindings('lines', { row: selected, lines: { version, edits: picked } }));
              return items.length ? <span className="fm-changes-hunk-tools">{actionButtons(items, selected.path)}</span> : null;
            }} />}
    </div>
  </section>;

  return <section className="fm-changes" aria-label={header.title}>
    <header className="fm-changes-head">
      <PanelHead home={home} title={header.title} own={<h2>{header.title}</h2>} />
      {snapshot && <>
        <div className="fm-changes-scope">
          <div><GitBranch aria-hidden /><SummaryField item={showRevision || header.scope} entity={entity} /></div>
          <div>{header.summary?.map(item => <SummaryField key={item.field} item={item} entity={entity} />)}</div>
        </div>
        {input && primary ? <form className="fm-changes-composer" onSubmit={event => {
          event.preventDefault();
          const submitter = (event.nativeEvent as SubmitEvent).submitter;
          if (message.trim() && submitter instanceof HTMLButtonElement) request(primary, submitter);
        }}>
          <ViewTextArea rows={2} aria-label={input.label} placeholder={input.label} value={message}
            onChange={event => setMessage(event.target.value)} />
          <div className="fm-changes-submit">
            <button type="submit" className="fm-changes-primary" disabled={busy || !primary.enabled || !message.trim()}>
              <Check aria-hidden />{primary.action.label}
            </button>
            {overflow('workspace', 'More workspace actions', remote, undefined, true)}
          </div>
        </form> : overflow('workspace', 'Workspace actions', remote)}
        {actionButtons(workspaceActions.filter(binding => binding !== primary))}
      </>}
    </header>
    <div className="fm-changes-scroll" aria-busy={busy || (!!workspaceId && snapshot === undefined)}>
      {failed && <p className="fm-world-note" role="alert">{failed}</p>}
      {status && <p className="fm-world-note" role="status">{status}</p>}
      {groups.filter(group => group.rows.length).map(group => <section className="fm-changes-group" key={group.id}>
        <header>
          <h3><button type="button" aria-expanded={!closed.has(group.id)} onClick={() => {
            setClosed(previous => {
              const next = new Set(previous);
              if (next.has(group.id)) next.delete(group.id); else next.add(group.id);
              return next;
            });
            setMenu(undefined);
          }}><CaretRight aria-hidden />{group.label}<small>{group.rows.length}</small></button></h3>
          {actionButtons(bindings('group', { group }), group.label)}
        </header>
        {!closed.has(group.id) && <ul aria-label={group.label}>
          {group.rows.map(row => {
            const name = row.path.replace(/\/+$/, '');
            const slash = name.lastIndexOf('/');
            const active = row.key === selectedKey;
            const PathLabel = collection.row.pathMark ? 'code' : 'span';
            const DirectoryLabel = collection.row.pathMark ? 'code' : 'small';
            return <li key={row.key} data-selected={active || undefined}>
              <button type="button" className="fm-changes-row" title={row.priorPath ? `${row.priorPath} → ${row.path}` : row.path}
                aria-label={row.path} aria-description={row.status?.label} aria-pressed={active} aria-controls={active ? diffId : undefined}
                onClick={event => { rowTrigger.current = event.currentTarget;
                  if (!active) setPatch(undefined);
                  select(row.key);
                  setHistoryOwnsCenter(false);
                  setMenu(undefined); }}>
                <FileText aria-hidden data-tone={row.status?.tone} />
                <PathLabel className="fm-changes-name">{name.slice(slash + 1)}</PathLabel>
                {slash >= 0 && <DirectoryLabel className="fm-changes-directory">{name.slice(0, slash)}</DirectoryLabel>}
                <span className="fm-changes-stats">
                  {!!row.added && <span data-tone="add">+{row.added}</span>}
                  {!!row.removed && <span data-tone="remove">−{row.removed}</span>}
                  {row.status && <strong data-tone={row.status.tone} aria-label={row.status.label}>{row.status.mark}</strong>}
                </span>
              </button>
              <div className="fm-changes-file-tools" data-open={menu?.key === row.key || undefined}>
                {actionButtons(bindings('file', { row }), row.path)}
                {overflow(row.key, `Actions for ${row.path}`, bindings('file-menu', { row }), row.path)}
              </div>
            </li>;
          })}
        </ul>}
      </section>)}
      {centerDetail === undefined && detail}
    </div>
    {history && workspaceId && snapshot && <ChangeHistory key={JSON.stringify([home.id, workspaceId])}
      spec={history} home={home.id} workspace={workspaceId} describe={bindings} mutation={mutation}
      historyVersion={JSON.stringify([readField(entity, header.scope.field), readField(entity, header.revision?.field)])}
      centerDetail={centerDetail} detailActive={historyOwnsCenter}
      openDetail={() => { select(undefined); setMenu(undefined); setHistoryOwnsCenter(true); }}
      diffLoading={states.diffLoading} noDiff={states.noDiff}
      request={request} busy={busy}
      prepareDraft={chatId && workspace?.chats?.some(chat => chat.sessionId === chatId) ? prepareDraft : undefined}
      statuses={collection.row.statuses} />}
    {centerDetail && detail && createPortal(detail, centerDetail)}
    {pending && <WorldCommandConfirm
      pending={{ ...pending, action: { label: pending.binding.action.label } }}
      onClose={() => setPending(undefined)} onConfirm={() => void run(pending)} />}
  </section>;
}
