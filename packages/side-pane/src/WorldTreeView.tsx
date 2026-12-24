'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseButton } from '@elmo/ui/CloseButton';
import { useCompanionValue } from '@elmo/orca-client/companion-projection';
import { allChats, type OrcaTree } from '@elmo/orca-client/orca-tree';
import { reasonForPeople } from '@elmo/orca-client/request-error';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import type { HomeSectionViewProps } from './HomeSections';
import { readField, relativeAge, type ListCommand, type Tone } from './list-with-details';
import { commandCatalogue } from './command-catalogue';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { TreeGlyph, TreeHeader, TreeMenu, TreeNodes, TreeNotice, TreeQuery, TreePicker, TreeTool, treeMenuAt,
  type TreeMenuState, type TreeQuerySpec, type TreeToolSpec } from './TreeView';
import { actionsAt, matchesTreeNode, projectTree, treeRows, type TreeActionSpec, type TreeIcon,
  type TreePredicate, type TreeStates, type TreeWorldNode } from './tree';

type Fields = Record<string, unknown>;
type Actions = TreeActionSpec & {
  command: string; target: 'root' | 'node' | 'none' | 'workspace' | { entity: string; field: string }; icon?: TreeIcon;
  inline?: boolean;
  arguments?: Record<string, { field: string } | { literal: string | number | boolean }>;
  resultChat?: string;
  form?: { argument: string; label: string; submit: string };
  /** The command is given its folder by Fire's own Add a project dialog, the same one for every app. */
  dialog?: 'add-project';
};
type Rule = { label?: string; icon?: TreeIcon; titleMark?: boolean };
export type WorldTreeDescription = {
  version: 1; home: string; section: string; kind: 'tree'; families: string[];
  citation?: string;
  header: {
    title: string; tools: TreeToolSpec[];
    summary?: { one: string; other: string };
    root?: { label: string; entity: string; field: string; fixed?: boolean; where?: TreePredicate[] };
    query?: TreeQuerySpec & { fields: string[] };
    filter?: { label: string; modes: { id: string; label: string; where?: TreePredicate[] }[] };
  };
  source: {
    kind: 'world'; entity: string; scope: 'chat' | 'workspace' | 'home'; key: string; parent: string;
    title: string; type: string; tag?: string; tagMark?: boolean; time?: string; active?: string; current?: string;
    membership?: string;
    where?: TreePredicate[];
    group?: { entity: string; title: string; type: string; includeEmpty?: boolean; where?: TreePredicate[] };
    buckets?: { id: string; label: string }[];
    chat?: string;
    mark?: { field: string; label: string; trimPrefix?: string };
    dot?: { field: string; values: Readonly<Record<string, { label: string; tone: Tone }>> };
    order?: 'active-first' | 'recent-first'; initiallyExpanded?: boolean; indent?: 'branch-points';
  };
  nodes: Record<string, Rule>;
  actions: Actions[];
  open?: { action: string } & ({ placement: 'center' | 'side'; title: string;
    collection: string; text: string; type: string; empty: string; markText?: boolean } | { placement: 'workspace'; resultChat?: string }
    | { placement: 'chat' });
  states: TreeStates & { actionFailed: string };
};
type Bound = { binding: Actions; target?: TreeWorldNode['ref']; arguments: Fields; confirm: boolean };

/** What the app or the engine said, when it is a plain line a person can use. */
class Reason extends Error {}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

/** Which chats and projects an app's tree holds, and how many older ones it leaves out: the same words while a chat only works
 *  on or moves up. */
const listings = new WeakMap<OrcaTree, string>();
function listingOf(tree: OrcaTree | undefined): string {
  if (!tree) return '';
  let known = listings.get(tree);
  if (known === undefined) {
    known = [...tree.projects.map(project => project.id), ...allChats(tree).map(chat => chat.sessionId)].sort().join('\n') + `\n${tree.more ?? 0}`;
    listings.set(tree, known);
  }
  return known;
}

/** The shortest time between two readings of a list; a slow reading is followed by ten times its own length. */
const READ_AGAIN_MS = 2_000;

/** Counts up when the app's list has changed. An app is connected before its chats and projects are read, which can take a
 *  minute: a section that is open meanwhile fills as they come. */
function useListingChanges(home: string, busyMs: { readonly current: number }): number {
  const listing = useCompanionValue(snapshot => listingOf(snapshot?.trees[home]));
  const [seen, setSeen] = useState({ listing, count: 0 });
  const last = useRef(0);
  useEffect(() => {
    if (listing === seen.listing) return;
    const timer = setTimeout(() => {
      last.current = Date.now();
      setSeen(was => ({ listing, count: was.count + 1 }));
    }, Math.max(0, last.current + Math.max(READ_AGAIN_MS, busyMs.current * 10) - Date.now()));
    return () => clearTimeout(timer);
  }, [listing, seen, busyMs]);
  return seen.count;
}

function useWorldRows(home: string, kind: string | undefined, scope?: [string, string], revision = 0, changes = 0,
  busyMs?: { current: number }) {
  const scopeKey = scope?.[0], scopeId = scope?.[1];
  const url = '/api/world?' + new URLSearchParams({ home, kind: kind ?? '', ...(scopeKey ? { [scopeKey]: scopeId ?? '' } : {}) });
  const [snapshot, setSnapshot] = useState<{ url: string; revision: number; rows: TreeWorldNode[] | null }>();
  useEffect(() => {
    if (!kind || (scopeKey && !scopeId)) return;
    const controller = new AbortController();
    const began = Date.now();
    const store = (rows: TreeWorldNode[] | null) => {
      if (controller.signal.aborted) return;
      if (busyMs) busyMs.current = Date.now() - began;
      // The rows on screen stay while the changed list is read, and when that reading fails.
      setSnapshot(was => (rows === null && was?.url === url && was.revision === revision && was.rows ? was : { url, revision, rows }));
    };
    void json<{ entities: TreeWorldNode[]; unavailable: unknown[] }>(url, { signal: controller.signal })
      .then(result => {
        const rows = result.entities.filter(row => row.ref.kind === kind);
        store(!rows.length && result.unavailable.some(item => (item as { status: number }).status >= 400) ? null : rows);
      }, () => store(null));
    return () => controller.abort();
  }, [kind, revision, changes, busyMs, scopeId, scopeKey, url]);
  return snapshot?.url === url && snapshot.revision === revision ? snapshot.rows : undefined;
}

function bind(spec: WorldTreeDescription, binding: Actions, catalog: readonly ListCommand[],
  root: TreeWorldNode | undefined, node: TreeWorldNode | undefined, workspace?: string): Bound | undefined {
  const command = catalog.find(entry => entry.name === binding.command && entry.support.state === 'supported' && !entry.subscribe);
  const reference = typeof binding.target === 'object' ? binding.target : undefined;
  const id = reference && node && readField(node.entity, reference.field);
  const target = binding.target === 'workspace' && workspace ? { home: spec.home, kind: 'workspace', id: workspace }
    : binding.target === 'root' ? root?.ref : binding.target === 'node' ? node?.ref
    : reference && typeof id === 'string' && id ? { home: spec.home, kind: reference.entity, id } : undefined;
  if (!command || !spec.families.includes(command.family) || command.target !== (target?.kind ?? 'none')
      || (binding.target !== 'none' && !target)) return;
  const args: Fields = {};
  for (const [name, input] of Object.entries(binding.arguments ?? {})) {
    const value = 'literal' in input ? input.literal : node && readField(node.entity, input.field);
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return;
    args[name] = value;
  }
  return { binding, target, arguments: args, confirm: command.confirm === 'human' || command.effect === 'destructive' };
}

const defaultRule: Rule = {};
const read = (node: TreeWorldNode, field: string) => String(readField(node.entity, field) ?? '');
const noRows: TreeWorldNode[] = [];

export function WorldTreeView({ home, workspace, chatId, centerDetail, description,
  onActivateWorkspace, onOpenChat, onCloseSection, refreshSectionTree, startWorkspace }: HomeSectionViewProps & {
  description: WorldTreeDescription;
}) {
  const { source, header, nodes, states, actions, open } = description;
  const lifecycle = useChatLifecycle();
  const rootPicker = header.root;
  const [revision, setRevision] = useState(0);
  const [rootChoice, setRootChoice] = useState('');
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState(header.filter?.modes[0]?.id ?? '');
  const [folds, setFolds] = useState<Record<string, Record<string, boolean>>>({});
  const [catalogue, setCatalogue] = useState<ListCommand[]>([]);
  const [menu, setMenu] = useState<TreeMenuState | null>(null);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<{ action: Bound; trigger: HTMLButtonElement; title?: string }>();
  const [form, setForm] = useState<Bound>();
  const [value, setValue] = useState('');
  const [detail, setDetail] = useState<{ root: string; key: string; title: string; entries?: Fields[] }>();
  const request = useRef<AbortController>();
  const writing = useRef(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const busyMs = useRef(0);
  const changes = useListingChanges(home.id, busyMs);
  const rootRows = useWorldRows(home.id, rootPicker?.entity, undefined, revision, changes);
  const roots = useMemo(() => rootRows?.filter(row => matchesTreeNode(row, rootPicker?.where)) ?? rootRows,
    [rootRows, rootPicker?.where]);
  const current = source.scope === 'chat' ? chatId : workspace?.id;
  const root = (roots ?? []).find(row => row.ref.id === (rootChoice || current)) ?? (rootPicker?.fixed ? undefined : roots?.[0]);
  const rootId = root?.ref.id ?? '';
  const snapshot = useWorldRows(home.id, source.entity, source.scope === 'home' ? undefined : [source.scope, rootId], revision, changes, busyMs);
  const hasPreview = open?.placement === 'center' || open?.placement === 'side';
  const groups = useWorldRows(home.id, source.group?.entity, undefined, revision, changes);
  const members = useMemo(() => (snapshot ?? noRows).filter(row =>
    matchesTreeNode(row, source.where) && (!source.membership || read(row, source.membership) === rootId)),
    [snapshot, source, rootId]);
  const data = useMemo(() => {
    if (source.buckets) return [...source.buckets.map(bucket => ({
      ref: { home: home.id, kind: 'bucket', id: bucket.id }, entity: { title: bucket.label },
    })), ...members];
    if (!source.group) return members;
    const parents = new Set(members.map(row => read(row, source.parent)));
    return [...(groups ?? noRows).filter(row => matchesTreeNode(row, source.group?.where)
      && (source.group?.includeEmpty || parents.has(row.ref.id))), ...members];
  }, [members, groups, source, home.id]);
  const groupMember = (node: TreeWorldNode) => node.ref.kind === 'bucket' || source.group?.entity === node.ref.kind;
  const typeOf = (node: TreeWorldNode) => node.ref.kind === 'bucket' ? 'bucket'
    : groupMember(node) ? source.group!.type : read(node, source.type);
  const keyOf = (node: TreeWorldNode) => groupMember(node) ? node.ref.id : read(node, source.key);
  const titleOf = (node: TreeWorldNode) => read(node, node.ref.kind === 'bucket' ? 'title'
    : groupMember(node) ? source.group!.title : source.title);

  useEffect(() => {
    if (!actions.length) return;
    let current = true;
    void commandCatalogue(home, { refresh: revision > 0 }).then(commands => { if (current) setCatalogue(commands); },
      () => { if (current) setCatalogue([]); });
    return () => { current = false; };
  }, [actions.length, home.id, home.state, revision]);
  useEffect(() => () => request.current?.abort(), []);

  const conditions = header.filter?.modes.find(option => option.id === mode)?.where;
  const tree = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return projectTree(data, keyOf, row => groupMember(row) ? '' : read(row, source.parent), row =>
      (row.ref.kind === 'bucket' || matchesTreeNode(row, conditions)
      && tokens.every(token => header.query?.fields.some(field => read(row, field).toLowerCase().includes(token)))));
  }, [data, query, conditions, source, header.query]);
  const keys = data.map(keyOf);
  const opened = keys.filter(key => folds[rootId]?.[key] ?? source.initiallyExpanded);
  const compare = source.order === 'active-first' && source.active
    ? (a: TreeWorldNode, b: TreeWorldNode) => Number(!!readField(b.entity, source.active!)) - Number(!!readField(a.entity, source.active!))
    : source.order === 'recent-first' && source.time
      ? (a: TreeWorldNode, b: TreeWorldNode) => groupMember(a) || groupMember(b)
        ? Number(groupMember(b)) - Number(groupMember(a))
        : Number(read(b, source.time!)) - Number(read(a, source.time!))
    : () => 0;
  const bucketIds = new Set(source.buckets?.map(bucket => bucket.id));
  const rows = treeRows('', parent => tree.get(parent) ?? (bucketIds.has(parent) ? [] : undefined),
    keyOf, row => tree.has(keyOf(row)) || bucketIds.has(keyOf(row)),
    query.trim() ? keys : opened, undefined, compare);
  const indentation = new Map<string, number>();
  for (const row of rows) {
    indentation.set(row.key, row.parent ? (indentation.get(row.parent) ?? 0) + (Number(tree.get(row.parent)?.length) > 1 ? 1 : 0) : 0);
  }
  const activeDetail = detail?.root === rootId ? detail : undefined;
  const activeKey = activeDetail?.key || rows.findLast(({ node }) => source.active && readField(node.entity, source.active))?.key;
  const label = (role: string) => nodes[role]?.label;
  const toggle = (key: string) => setFolds(current => ({
    ...current, [rootId]: { ...current[rootId], [key]: !(current[rootId]?.[key] ?? source.initiallyExpanded) },
  }));
  const reset = () => {
    request.current?.abort();
    setDetail(undefined);
    setNotice('');
  };

  const run = async (action: Bound, node?: TreeWorldNode, value?: string) => {
    setNotice('');
    const shouldOpen = open && action.binding.id === open.action && node;
    const previewOpen = hasPreview && shouldOpen;
    if (!previewOpen && writing.current) return;
    const controller = new AbortController();
    if (previewOpen) {
      request.current?.abort();
      request.current = controller;
    } else {
      writing.current = true;
      setBusy(true);
    }
    const args = action.binding.form ? { ...action.arguments, [action.binding.form.argument]: value } : action.arguments;
    const selected = previewOpen ? { root: rootId, key: keyOf(previewOpen), title: titleOf(previewOpen) } : undefined;
    if (selected) setDetail(selected);
    try {
      const response = await fetch('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ operation: 'invoke', action: action.binding.command, target: action.target, arguments: args }),
      });
      const reply = await response.json() as { ok: boolean; message?: unknown; result?: { view?: Fields } };
      if (controller.signal.aborted) return;
      if (!response.ok || !reply.ok) throw new Reason(reasonForPeople(reply.message) ?? '');
      if (shouldOpen && open?.placement === 'workspace') {
        if (action.target?.kind !== 'workspace') throw new Error('Unavailable');
        onActivateWorkspace(action.target.id);
        void refreshSectionTree?.();
        const chat = readField(reply.result?.view, open.resultChat);
        if (typeof chat === 'string' && chat) onOpenChat(chat);
        onCloseSection?.();
      } else if (action.binding.resultChat || shouldOpen && open?.placement === 'chat') {
        const chat = action.binding.resultChat ? readField(reply.result?.view, action.binding.resultChat) : action.target?.id;
        if (typeof chat !== 'string' || !chat) throw new Error('Unavailable');
        await refreshSectionTree?.();
        onOpenChat(chat);
        setRevision(value => value + 1);
      } else if (selected && (open?.placement === 'center' || open?.placement === 'side')) {
        const records = reply.result?.view?.[open.collection];
        if (!Array.isArray(records)) throw new Error('Unavailable');
        setDetail({ ...selected, entries: records.filter(row => row && typeof row === 'object') });
      } else {
        setRevision(value => value + 1);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setNotice(error instanceof Reason && error.message || states.actionFailed.replace('{app}', () => home.name));
        if (selected) setDetail(undefined);
      }
    } finally {
      if (!previewOpen) {
        writing.current = false;
        setBusy(false);
      }
    }
  };

  const activate = (action: Bound, trigger: HTMLButtonElement, node?: TreeWorldNode) => {
    if (action.binding.dialog) {
      setNotice('');
      lifecycle?.startIn({ worktreeId: '', name: '', path: null, app: home.id, onlyAdd: () => setRevision(value => value + 1) });
    } else if (action.binding.form) { setValue(''); setForm(action); }
    else if (action.confirm) setPending({ action, trigger, title: node ? read(node, source.title) : undefined });
    else void run(action, node);
  };
  const create = actionsAt(actions, 'header', (binding) => bind(description, binding, catalogue, root, undefined, workspace?.id ?? startWorkspace));
  const tools = [...header.tools, ...create.flatMap(({ binding }) => binding.icon ? [
    { id: binding.id, label: binding.label, icon: binding.icon },
  ] : [])];
  const rootStatus = source.scope === 'home' ? '' : roots === undefined ? states.loading : roots === null ? states.unavailable : !root ? states.noRoot : '';
  const status = rootStatus || (snapshot === undefined || source.group && groups === undefined ? states.loading
      : snapshot === null || source.group && groups === null ? states.unavailable
      : !rows.length ? query.trim() ? states.noMatches : states.empty : '');

  const preview = activeDetail && (open?.placement === 'center' || open?.placement === 'side')
    && <section className="fm-tree-preview" aria-label={open.title}>
    <header><div><h3>{open.title}</h3><p>{activeDetail.title}</p></div><CloseButton small onClose={reset} /></header>
    {activeDetail.entries ? activeDetail.entries.length ? activeDetail.entries.map((entry, i) => {
      const role = String(readField(entry, open.type) ?? '');
      const text = readField(entry, open.text);
      return typeof text === 'string' ? <article key={i}>{label(role) && <h4>{label(role)}</h4>}<p>{open.markText ? <code>{text}</code> : text}</p></article> : null;
    }) : <TreeNotice>{open.empty}</TreeNotice> : <TreeNotice status>{states.loading}</TreeNotice>}
  </section>;

  return <div className="fm-explorer fm-world-tree">
    <TreeHeader title={root && rootPicker && header.summary ? read(root, rootPicker.field) || header.title : header.title}
      subtitle={root && header.summary && snapshot ? `${members.length.toLocaleString()} ${members.length === 1 ? header.summary.one : header.summary.other}` : undefined}
      tools={tools} disabled={id => id === 'collapse' ? !opened.length : busy && id !== 'refresh'} run={(id, event) => {
      if (id === 'refresh') setRevision(value => value + 1);
      else if (id === 'collapse') setFolds(current => ({ ...current, [rootId]: Object.fromEntries(keys.map(key => [key, false])) }));
      else {
        const action = create.find(action => action.binding.id === id);
        if (action) activate(action, event.currentTarget);
      }
    }} />
    {rootPicker && !rootPicker.fixed && !!roots?.length && <TreePicker label={rootPicker.label} value={rootId} choices={roots.map(row => ({
      value: row.ref.id, label: read(row, rootPicker.field) || rootPicker.label,
    }))} onChange={value => { setRootChoice(value); setQuery(''); reset(); }} />}
    {header.query && <TreeQuery modes={[header.query]} mode={header.query} input={input} value={query} onChange={setQuery} />}
    {header.filter && <TreePicker label={header.filter.label} value={mode} onChange={setMode}
      choices={header.filter.modes.map(item => ({ value: item.id, label: item.label }))} />}
    {form?.binding.form && <form className="fm-explorer-edit" onSubmit={event => {
      event.preventDefault();
      if (!value.trim()) return;
      setForm(undefined);
      void run(form, undefined, value.trim());
    }}><label>{form.binding.form.label}<input autoFocus value={value} onChange={event => setValue(event.target.value)} /></label>
      <button className="fm-overlay-control" type="submit" disabled={!value.trim()}>{form.binding.form.submit}</button>
      <CloseButton small onClose={() => setForm(undefined)} />
    </form>}
    {notice && <TreeNotice status>{notice}</TreeNotice>}
    <div className="fm-explorer-list" role="tree" aria-label={header.title}>
      {status && <TreeNotice status>{status}</TreeNotice>}
      <TreeNodes rows={rows} states={states} toggle={toggle} toggleOnChevron present={row => {
        const { node, key } = row;
        const type = typeOf(node);
        const rule = nodes[type] ?? defaultRule;
        const title = titleOf(node);
        const mark = source.mark && read(node, source.mark.field);
        const prefix = source.mark?.trimPrefix;
        const status = source.dot && read(node, source.dot.field);
        const dot = status && source.dot && Object.hasOwn(source.dot.values, status) ? source.dot.values[status] : undefined;
        const content = rule.titleMark ? <code>{title}</code> : title;
        const inline = actionsAt(actions, type, binding =>
          binding.inline && binding.icon ? bind(description, binding, catalogue, root, node) : undefined);
        return {
          label: rule.label ? <><strong>{rule.label}</strong>{' '}{content}</> : content,
          title, dot, icon: rule.icon, tag: source.tag ? read(node, source.tag) : undefined, tagMark: source.tagMark,
          caption: mark ? prefix && mark.startsWith(prefix) ? mark.slice(prefix.length) : mark
            : source.time ? relativeAge(readField(node.entity, source.time), Date.now()) : undefined,
          captionMark: mark ? source.mark?.label : undefined,
          onPath: source.active ? !!readField(node.entity, source.active) : undefined,
          current: source.current ? !!readField(node.entity, source.current) : undefined,
          selected: key === activeKey || Boolean(chatId && source.chat && read(node, source.chat) === chatId),
          indent: source.indent ? indentation.get(key) : undefined,
          actions: inline.length ? inline.map(action => <TreeTool key={action.binding.id}
            label={action.binding.label} disabled={busy} onClick={event => activate(action, event.currentTarget, node)}>
            <TreeGlyph icon={action.binding.icon!} />
          </TreeTool>) : undefined,
        };
      }} choose={({ node, branch, key }, event) => {
        const binding = open && actions.find(item => item.id === open.action && item.slots.includes(typeOf(node)));
        const action = binding && bind(description, binding, catalogue, root, node);
        if (action) activate(action, event.currentTarget, node);
        else if (branch) toggle(key);
      }} onMenu={({ node }, event) => {
        const anchor = event.currentTarget;
        const choices = actionsAt(actions, typeOf(node), (binding) => {
          const action = bind(description, binding, catalogue, root, node);
          return action ? { label: binding.label, disabled: busy && binding.id !== open?.action, action: () => activate(action, anchor, node) } : undefined;
        });
        if (choices.length) setMenu(treeMenuAt(event, titleOf(node), choices));
      }} />
    </div>
    {menu && <TreeMenu menu={menu} close={() => setMenu(null)} />}
    {pending && <WorldCommandConfirm pending={{ ...pending, action: pending.action.binding }}
      onClose={() => setPending(undefined)} onConfirm={() => { setPending(undefined); void run(pending.action); }} />}
    {preview && (open?.placement === 'center' ? centerDetail && createPortal(preview, centerDetail) : preview)}
  </div>;
}
