'use client';

import { lazy, memo, Suspense, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowClockwise, ArrowUpRight, CaretDown, CaretRight, FileText, ChatCircleText, Chats, Code, Copy, DotsThree, Folder, MagnifyingGlass, Pause, PencilSimple, Play, Plus, SlidersHorizontal, Stop, Trash } from '@phosphor-icons/react';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { shortcutsEnabled } from '@elmo/ui/shortcuts';
import { useDismiss } from '@elmo/ui/dismiss';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { Tooltip } from '@elmo/ui/Tooltip';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import type { HomeSectionViewProps } from './HomeSections';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { asksBeforeAction } from '@elmo/ui/deletion-preferences';
import { ListCommandForm } from './ListCommandForm';
import { ListCommandPageForm } from './ListCommandPageForm';
import { ListActionReview, type ActionReview } from './ListActionReview';
import { ListTerminal } from './ListTerminal';
import { invokeViewCommand as invokeCommand, refusal } from './view-command';
import { ListBrowser, type ListBrowserTarget } from './ListBrowser';
import { WorkspaceFolderMark } from '@elmo/ui/WorkspaceFolderMark';
import { ViewTextArea } from './ViewTextArea';
import { TreePicker } from './TreeView';
import { GalleryImage, GalleryView } from './GalleryView';
import type { GalleryDescription } from './gallery';
import { PanelHead } from './PanelHead';
import { SectionPageHead, usePageEscape } from './SectionPage';
import { SearchField } from '@elmo/ui/SearchField';
import { SettingsCard, SettingsRow, SettingsSwitchRow, SettingsValue } from '@elmo/ui/settings/parts';
import { commandCatalogue } from './command-catalogue';
import { useListingChanges } from './listing-changes';
import { useWindowedList } from './windowed-list';
import { useOlderByWords, useOlderOnScroll } from '@elmo/orca-client/older-chats';
import { arrangeList, displayValue, humanText, loadWorldOptions, matchesCondition, readField, relativeAge, resolveListAction, rowKey, scopedListTitle, scopeOptions, scopePaths, webLink, workspaceDisplay,
  type BoundListAction, type Display, type FormArguments, type FormOption, type ListCommand, type ListEntity, type ListWithDetailsDescription, type RecordsBlock, type Scope, type TerminalResultBinding } from './list-with-details';

type Snapshot = { ok: boolean; entities: ListEntity[]; unavailable: { status: number }[];
  page?: { offset: number; limit: number | null; total: number } };
/** What stands at the end of the list: under the last row drawn, or that row. */
const listEnd = (list: HTMLElement) => [list.querySelector('[data-list-end]') ?? [...list.querySelectorAll('.fm-world-rows > li')].at(-1)]
  .filter((end): end is Element => !!end);

/** Past this many items a list draws only what is in view (windowed-list.ts); a shorter one draws every row. */
const WINDOW_FROM = 120;
const OVERSCAN = 8;
const estimateItem = (kind: string) => kind === 'group' ? 32 : 72;
type Item = { kind: 'group' | 'row'; key: string; group: number; row?: ListEntity };

const windowSlot = (key: string, { measure, gap }: { measure: (element: HTMLElement | null) => void; gap: number }) =>
  ({ ref: measure, 'data-window-key': key, style: gap ? { marginBlockStart: gap } : undefined });

/** One row, drawn again only when something it shows changed (`deps`); `draw` reads the view's latest state. */
const ListRow = memo(function ListRow({ draw }: { draw: () => ReactNode; deps: readonly unknown[] }) {
  return <>{draw()}</>;
}, (before, after) => before.deps.length === after.deps.length && before.deps.every((value, index) => Object.is(value, after.deps[index])));
export type ListActionDialogProps = {
  result: unknown;
  workspaceLocations?: HomeSectionViewProps['workspaceLocations'];
  onDismiss: () => void;
  onSubmit: (arguments_: BoundListAction['arguments']) => Promise<boolean>;
};
type Props = HomeSectionViewProps & { description: ListWithDetailsDescription | GalleryDescription;
  actionDialogs?: Readonly<Record<string, ComponentType<ListActionDialogProps>>> };
type Pending = { action: BoundListAction; trigger: HTMLButtonElement; title?: string; variant?: string; caption?: string;
  defaults?: Record<string, string>; preview?: string; onSuccess?: () => void };
type Prepared = Pending & { component: ComponentType<ListActionDialogProps>; command: string; result: unknown };
const detailIcons = { play: Play, chat: Chats, handoff: ChatCircleText, add: Plus, pause: Pause, edit: PencilSimple, stop: Stop, delete: Trash };

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

function ListRecords({ row, block, catalogue, onOpen }: {
  row: ListEntity; block: RecordsBlock; catalogue?: readonly ListCommand[]; onOpen?: (id: string, trigger: HTMLElement) => void;
}) {
  const command = catalogue?.find(entry => entry.name === block.command && entry.target === row.ref.kind
     && entry.effect === 'read' && !entry.subscribe && entry.support.state === 'supported');
  const [result, setResult] = useState<unknown>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const { home, kind, id } = row.ref;
  useEffect(() => {
    if (!command) return;
    const controller = new AbortController();
    void invokeCommand(block.command, { home, kind, id }, {}, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      const items = readField(value, block.items);
      if (!Array.isArray(items)) throw new Error('Unavailable');
      setResult(items);
      setStatus('ready');
    }).catch(() => { if (!controller.signal.aborted) setStatus('unavailable'); });
    return () => controller.abort();
  }, [block.command, block.items, Boolean(command), home, kind, id]);

  return <section className="fm-list-detail-block">
    <h4>{block.label}</h4>
    {status === 'ready' && Array.isArray(result) && result.length ? <ul className="fm-list-records">
      {result.map((item, index) => {
        const key = readField(item, block.key);
        if (typeof key !== 'string') return null;
        const leading = block.leading && displayValue(item, block.leading, {});
        const title = humanText(readField(item, block.title)) ?? humanText(readField(item, block.titleFallback));
        const Meta = block.disclosure ? "span" : "div";
        const line = <>
          {leading && <span className="fm-list-record-status">{leading}</span>}
          <b className="fm-list-record-title">{title}</b>
          <Meta className="fm-list-record-meta">{block.fields.map(field => {
            const value = displayValue(item, field, {});
            return value && <span key={field.label} aria-label={field.label + ' ' + value}>
              {field.format === 'mark' || field.mark ? <code>{value}</code> : value}
            </span>;
          })}</Meta>
        </>;
        const text = readField(item, block.disclosure?.text);
        const additional = block.disclosure?.fields?.flatMap(field => {
          const value = displayValue(item, field, {});
          return value ? [{ field, value }] : [];
        });
        if (block.disclosure && (typeof text === 'string' && text.trim() || additional?.length)) {
          return <li key={key}><details className="fm-list-record-disclosure" open={index === 0 && block.disclosure.firstOpen || undefined}>
            <summary className="fm-list-detail-card" data-layout={block.layout}>{line}<CaretRight aria-hidden /></summary>
            <dl className="fm-list-detail-fields">{additional?.map(({ field, value }) =>
              <div key={field.label}><dt>{field.label}</dt><dd>{field.format === 'mark' || field.mark ? <code>{value}</code> : value}</dd></div>)}</dl>
            {typeof text === 'string' && text.trim() && <p>{text}</p>}
          </details></li>;
        }
        if (onOpen) return <li key={key}><button type="button" className="fm-list-detail-card" data-layout={block.layout}
          onClick={event => onOpen(key, event.currentTarget)}>{line}</button></li>;
        return <li key={key} className="fm-list-detail-card" data-layout={block.layout}>{line}</li>;
      })}
    </ul> : <p role="status">{catalogue && !command || status === 'unavailable' ? block.unavailable
      : status === 'ready' ? block.empty : block.loading}</p>}
  </section>;
}

type CopyLabels = { label: string; success: string; failure: string };

function CopyText({ text, labels }: { text: string; labels: CopyLabels }) {
  const [status, setStatus] = useState<string>();
  return <div className="fm-list-copy">
    <span aria-live="polite">{status}</span>
    <button type="button" onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setStatus(labels.success);
      } catch {
        setStatus(labels.failure);
      }
    }}><Copy aria-hidden />{labels.label}</button>
  </div>;
}

const RichCommentEditor = lazy(() => import('./RichCommentEditor'));

function DetailComposer({ action, busy, onSubmit }: {
  action: BoundListAction;
  busy: boolean;
  onSubmit: (trigger: HTMLButtonElement, argument: string, content: string, clear: () => void) => void;
}) {
  const form = action.binding.form!;
  const field = form.fields[0];
  const [content, setContent] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const placeholder = field.kind === 'textarea' ? field.placeholder : undefined;
  if (form.markdown) return <Suspense fallback={<p role="status">Loading editor…</p>}>
    <RichCommentEditor label={field.label} placeholder={placeholder} submitLabel={form.submitLabel} busy={busy}
      onSubmit={(trigger, markdown, clear) => onSubmit(trigger, field.id, markdown, clear)} />
  </Suspense>;
  return <form className="fm-list-detail-composer" onSubmit={event => {
    event.preventDefault();
    if (button.current && content.trim() && !busy) {
      onSubmit(button.current, field.id, content, () => setContent(''));
    }
  }}>
    <ViewTextArea aria-label={field.label} placeholder={placeholder}
      value={content} required={field.required} onChange={event => setContent(event.target.value)} />
    <div className="fm-list-action-buttons">
      <button ref={button} type="submit" data-appearance="primary" disabled={busy || !content.trim()}>{form.submitLabel}</button>
    </div>
  </form>;
}

function DetailFieldMenu({ label, value, actions, onSelect }: {
  label: string; value: string; actions: readonly BoundListAction[];
  onSelect: (action: BoundListAction, trigger: HTMLButtonElement) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <div className="fm-list-detail-picker">
    <button type="button" className="fm-picker-trigger" aria-label={label + ', ' + value}
      aria-haspopup="menu" aria-expanded={!!anchor} onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
      <span className="fm-picker-trigger-label">{value}</span><CaretDown className="fm-picker-chevron" aria-hidden />
    </button>
    {anchor && <PopupMenu anchor={anchor} label={label} close={() => setAnchor(null)}
      items={actions.map(action => ({ key: action.binding.id, label: action.binding.label,
        action: () => onSelect(action, anchor) }))} />}
  </div>;
}

function DetailLinkTools({ href, labels }: { href: string; labels: NonNullable<NonNullable<ListWithDetailsDescription['detail']['heading']>['link']> }) {
  const [status, setStatus] = useState<string>();
  return <>
    <span className="fm-list-link-feedback" aria-live="polite">{status}</span>
    <Tooltip label={labels.copy.label} side="bottom"><button type="button" className="fm-ws-action" aria-label={labels.copy.label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(href);
          setStatus(labels.copy.success);
        } catch {
          setStatus(labels.copy.failure);
        }
      }}><Copy aria-hidden size={15} /></button></Tooltip>
    <Tooltip label={labels.open} side="bottom"><a className="fm-ws-action" aria-label={labels.open}
      href={href} target="_blank" rel="noreferrer"><ArrowUpRight aria-hidden size={15} /></a></Tooltip>
  </>;
}

export function ListWithDetailsView(props: Props) {
  const { description: spec, home, workspace, workspaceLocations, chatId } = props;
  const filterSpec = spec.header.filter;
  const [filterChoice, setFilter] = useState(filterSpec?.all ? '' : filterSpec?.options?.[0]?.value ?? '');
  const [browse, setBrowse] = useState(true);
  const layout = spec.kind === 'gallery' ? spec.gallery : undefined;
  const installed = layout?.installed;
  const canBrowse = layout && (!installed?.tabs || installed.tabs.includes(filterChoice));
  const gallery = canBrowse && browse ? layout : undefined;
  const description = useMemo<ListWithDetailsDescription>(() => spec.kind === 'list-with-details' ? spec : {
    ...spec, kind: 'list-with-details',
    ...(!gallery && installed ? {
      collections: installed.collections, actions: installed.actions, detail: installed.detail, states: installed.states,
      header: { ...spec.header, search: spec.header.search && { ...spec.header.search, server: false } },
    } : {}),
  }, [spec, gallery, installed]);
  const { header, detail: sharedDetail, actions, states, supplement } = description;
  const { collections } = description;
  // A page (SectionPage.tsx) draws the same list and details in Settings' own parts, its details in the list's place.
  const page = props.page === true;
  const [pageDetail, setPageDetail] = useState<HTMLDivElement | null>(null);
  const centerDetail = page ? pageDetail : props.centerDetail;
  const centered = page || props.centerDetail !== undefined;
  const calendarGroups = header.fixedGroup?.format === 'calendar-day';
  const showRelativeTime = calendarGroups || Boolean(sharedDetail.heading?.attribution) || collections.some(collection => collection.row.meta?.some(field => field.format.startsWith('relative-time')));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!showRelativeTime) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [showRelativeTime]);
  const { startWorkspace } = props;
  const context = useMemo(() => ({ workspace, workspaceLocations, startWorkspace, chatId }), [workspace, workspaceLocations, startWorkspace, chatId]);
  const scopedChat = collections[0].scope === 'chat' && (!states.noChat || chatId?.startsWith(home.id + '~')) ? chatId : undefined;
  const needsChat = Boolean(states.noChat && collections[0].scope === 'chat' && !scopedChat);
  const scopes = scopeOptions(description, context);
  const [scopePick, setScope] = useState<Scope>();
  const scope = scopes.find(({ id }) => id === scopePick)?.id ?? scopes[0]?.id ?? 'all';
  const [query, setQuery] = useState('');
  const listQuery = useDeferredValue(query);
  const [galleryShelf, setGalleryShelf] = useState('');
  const [galleryPage, setGalleryPage] = useState(0);
  const [browseFacets, setBrowseFacets] = useState<{ url: string; facets: ReturnType<typeof arrangeList>['facets'] }>();
  const [facetValues, setFacetValues] = useState<Record<string, string>>({});
  const [loadedSnapshot, setSnapshot] = useState<Snapshot & { url: string; next?: number }>();
  const [serverQuery, setServerQuery] = useState('');
  const searchServer = header.search?.server;
  useEffect(() => {
    if (!searchServer) { setServerQuery(''); return; }
    const timer = window.setTimeout(() => setServerQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query, searchServer]);
  const chatsOf = collections.some(collection => collection.entity === 'chat') ? home.id : null;
  useOlderByWords(chatsOf, query);
  const readingMs = useRef(0);
  const terminals = collections.some(collection => collection.entity === 'terminal');
  const listing = useListingChanges(home.id, readingMs, terminals);
  const changes = chatsOf || terminals ? listing : 0;
  const listed = useRef(changes);
  const connected = home.state === 'connected', wasConnected = useRef(connected);
  const [loadedOptions, setFilterOptions] = useState<FormOption[]>([]);
  const filterOptions = header.filter?.options ?? loadedOptions;
  const [filterAnchor, setFilterAnchor] = useState<HTMLButtonElement | null>(null);
  const filterField = header.filter?.field;
  const filteredOptions = header.filter?.presentOnly && filterField
    ? filterOptions.filter(option => loadedSnapshot?.entities.some(row => readField(row.entity, filterField) === option.value))
    : filterOptions;
  const selectedFilter = filteredOptions.find(({ value }) => value === filterChoice);
  const filter = selectedFilter?.value ?? '';
  const filterLabel = selectedFilter?.label ?? header.filter?.all;
  const [workspaceChoice, setWorkspaceChoice] = useState('');
  const [sectionWorkspaces, setSectionWorkspaces] = useState<FormOption[]>([]);
  const scopedWorkspace = [workspaceChoice, sectionWorkspaces.find(option => option.preferred)?.value,
    workspace?.id, startWorkspace].find(id =>
    sectionWorkspaces.some(option => option.value === id)) ?? sectionWorkspaces[0]?.value;
  const [group, setGroup] = useState(header.group?.[0]?.id);
  const [sort, setSort] = useState(header.sort?.[0]?.id);
  const [sortAnchor, setSortAnchor] = useState<HTMLButtonElement | null>(null);
  const [revision, reload] = useState(0);
  const [loadState, setLoadState] = useState<'loading' | 'unavailable' | 'ready'>('loading');
  const [failure, setFailure] = useState<number>();
  const [supplementState, setSupplement] = useState<{ url: string; rows: ListEntity[]; failed: boolean }>();
  const [catalogue, setCatalogue] = useState<readonly ListCommand[]>();
  const [selection, select] = useState<string | null>();
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [optionsOpen, showOptions] = useState(false);
  const [menu, setMenu] = useState<{ key: string; trigger: HTMLButtonElement; point?: { x: number; y: number } }>();
  const [confirming, setConfirming] = useState<Pending>();
  const [reviewing, setReviewing] = useState<{ pending: Pending; review: ActionReview; scope?: string }>();
  const latestScope = useRef(scopedWorkspace);
  latestScope.current = scopedWorkspace;
  useEffect(() => { setReviewing(undefined); }, [scopedWorkspace]);
  const [dialog, setDialog] = useState<Prepared>();
  const [browserTab, setBrowserTab] = useState<ListBrowserTarget>();
  const [form, setForm] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<string>();
  const optionsRef = useRef<HTMLDivElement>(null);
  const optionsTrigger = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailId = useId();

  useDismiss(optionsOpen, how => {
    showOptions(false);
    if (how === 'escape') optionsTrigger.current?.focus();
  }, [optionsRef]);
  useDismiss(!!menu && !page, how => {
    setMenu(undefined);
    if (how === 'escape') menu?.trigger.focus();
  }, [menuRef]);

  const remote = gallery?.remote;
  const galleryCategory = remote?.categoryFacet && facetValues[remote.categoryFacet];
  const gallerySource = remote?.sourceFacet && facetValues[remote.sourceFacet];
  const worldParams = new URLSearchParams({ home: home.id, kind: collections.map(collection => collection.entity).join(','),
    ...(scopedWorkspace ? { workspace: scopedWorkspace }
      : collections[0].scope === 'workspace' && workspace ? { workspace: workspace.id } : {}),
    ...(scopedChat ? { chat: scopedChat } : {}),
    ...(header.filter?.query ? { [header.filter.query]: filter } : {}),
    ...(remote && filter ? { galleryTab: filter } : {}),
    ...(header.page?.omit?.length ? { omit: header.page.omit.join(',') } : {}),
  });
  if (header.scope?.server && scope !== 'all') {
    for (const root of scopePaths(description, context, scope)) worldParams.append('scopePath', root.path);
  }
  const baseBrowseURL = '/api/world?' + worldParams;
  if (searchServer && serverQuery) worldParams.set('query', serverQuery);
  if (remote) {
    if (galleryShelf) worldParams.set('galleryShelf', galleryShelf);
    if (galleryPage) worldParams.set('galleryPage', String(galleryPage));
    if (galleryCategory) worldParams.set('galleryCategory', galleryCategory);
    if (gallerySource) worldParams.set('gallerySource', gallerySource);
  }
  const worldURL = '/api/world?' + worldParams;
  const snapshot = loadedSnapshot?.url === worldURL ? loadedSnapshot : undefined;
  const pageSize = header.page?.size;
  // a reload keeps as many rows as were in: the pages already read come back in one answer
  const loadedRows = useRef(0);
  loadedRows.current = loadedSnapshot?.url === worldURL ? loadedSnapshot.entities.length : 0;
  const keepRows = (value: Snapshot) => value.entities.filter(({ ref }) => ref.home === home.id && collections.some(collection => collection.entity === ref.kind));
  useEffect(() => {
    if (needsChat || (header.workspace && !scopedWorkspace)) return;
    const request = new AbortController(), began = Date.now();
    // read again because the app's chats changed, or it came or went: the rows on screen stay, also when that reading fails
    const again = (listed.current !== changes || wasConnected.current !== connected) && loadedRows.current > 0;
    listed.current = changes;
    wasConnected.current = connected;
    if (!again) setLoadState('loading');
    const first = pageSize ? '&limit=' + Math.max(pageSize, revision > 0 || changes > 0 ? loadedRows.current : 0) : '';
    const path = (header.refresh && revision > 0 ? worldURL + '&refresh=true' : worldURL) + first;
    void json<Snapshot>(path, { signal: request.signal }).then(value => {
      if (!value.ok || !Array.isArray(value.entities) || !Array.isArray(value.unavailable)) throw new Error('Unavailable');
      if (!request.signal.aborted) {
        readingMs.current = Date.now() - began;
        const rows = keepRows(value);
        const refusal = value.unavailable.find(({ status }) => status >= 400)?.status, failed = refusal !== undefined;
        setFailure(refusal);
        const known = !!states.byStatus?.[String(refusal)]; // signed out, not set up: the rows read before are no longer the user's to see
        const next = value.page && value.page.offset + value.entities.length < value.page.total ? value.page.offset + value.entities.length : undefined;
        if (!failed || known || rows.length) {
          setSnapshot({ ...value, url: worldURL, next, entities: [...new Map(rows.map(row => [rowKey(row), row])).values()] });
          if (!failed && next === undefined) select(current => current === null || rows.some(row => rowKey(row) === current) ? current : undefined);
        }
        setLoadState(failed && !again ? 'unavailable' : 'ready');
      }
    }).catch(() => { if (!request.signal.aborted) setLoadState(again ? 'ready' : 'unavailable'); });
    return () => request.abort();
  }, [worldURL, collections, home.id, header.refresh, header.workspace, revision, changes, connected, scopedWorkspace, pageSize, needsChat, states]);

  useEffect(() => {
    let current = true;
    void commandCatalogue(home, { refresh: revision > 0 })
      .then(commands => { if (current) setCatalogue(commands); }, () => { if (current) setCatalogue([]); });
    return () => { current = false; };
  }, [home.id, home.state, revision]);

  const filterSource = header.filter?.source;
  const workspaceSource = header.workspace?.source;
  useEffect(() => {
    if (!workspaceSource) return;
    const controller = new AbortController();
    void loadWorldOptions(home.id, workspaceSource, controller.signal).then(options => {
      if (!controller.signal.aborted) setSectionWorkspaces(options);
    }, () => { if (!controller.signal.aborted) setLoadState('unavailable'); });
    return () => controller.abort();
  }, [home.id, workspaceSource, revision]);
  useEffect(() => {
    if (!filterSource) return;
    const request = new AbortController();
    void loadWorldOptions(home.id, filterSource, request.signal).then(options => {
      if (!request.signal.aborted) setFilterOptions(options);
    }).catch(() => { if (!request.signal.aborted) setFilterOptions([]); });
    return () => request.abort();
  }, [home.id, filterSource, revision]);

  const supplementURL = supplement && '/api/world?' + new URLSearchParams({ home: home.id, kind: supplement.entity,
    ...(supplement.scope === 'workspace' && filter ? { workspace: filter } : {}),
  });
  const currentSupplement = supplementState?.url === supplementURL ? supplementState : undefined;
  useEffect(() => {
    if (!supplementURL || !supplement) return;
    const request = new AbortController();
    void json<Snapshot>(supplementURL, { signal: request.signal }).then(value => {
      if (request.signal.aborted) return;
      const rows = value.entities.filter(({ ref }) => ref.home === home.id && ref.kind === supplement.entity);
      setSupplement({ url: supplementURL, rows, failed: value.unavailable.some(({ status }) => status >= 400) });
    }).catch(() => { if (!request.signal.aborted) setSupplement({ url: supplementURL, rows: [], failed: true }); });
    return () => request.abort();
  }, [home.id, supplement, supplementURL]);

  const calendarNow = calendarGroups ? new Date(now).setHours(0, 0, 0, 0) : undefined;
  const list = useMemo(() => arrangeList(description, context, snapshot?.entities ?? [], {
    scope, group, sort, query: listQuery, filter, facets: facetValues, now: calendarNow,
  }), [description, context, snapshot, scope, group, sort, listQuery, filter, facetValues, calendarNow]);
  useEffect(() => {
    if (remote && snapshot && worldURL === baseBrowseURL) setBrowseFacets({ url: baseBrowseURL, facets: list.facets });
  }, [remote, snapshot, worldURL, baseBrowseURL, list.facets]);
  const facets = remote && browseFacets?.url === baseBrowseURL ? browseFacets.facets.map(facet => ({
    ...facet, value: facetValues[facet.id] ?? '',
  })) : list.facets;
  const firstRow = list.groups[0]?.rows[0];
  const visibleSelection = selection && list.groups.some(({ rows }) => rows.some(row => rowKey(row) === selection));
  // a page shows its list or one item, never both: it opens on the list
  const selectedKey = !page && !gallery && firstRow && sharedDetail.initial === 'first' && (selection === undefined || centered && !visibleSelection)
    ? rowKey(firstRow) : selection;
  const selected = selectedKey && sharedDetail.data
    ? list.groups.flatMap(({ rows }) => rows).find(row => rowKey(row) === selectedKey) : undefined;
  const dataRead = sharedDetail.data && selected && [sharedDetail.data, ...(sharedDetail.data.alternatives ?? [])]
    .find(binding => binding.when?.every(condition => matchesCondition(selected.entity, condition)) !== false);
  const readCommand = dataRead && selected
    ? catalogue?.find(command => command.name === dataRead.command && command.effect === 'read'
      && command.target === selected.ref.kind && !command.subscribe && command.support.state === 'supported'
      && description.families.includes(command.family)) : undefined;
  const [loadedDetail, setDetail] = useState<{ key: string; revision: number; data?: Record<string, unknown>; said?: string }>();
  const { home: selectedHome, kind: selectedKind, id: selectedId } = selected?.ref ?? {};
  const readName = readCommand?.name;
  useEffect(() => {
    if (!selectedHome || !selectedKind || !selectedId || !readName || !selectedKey) return;
    const controller = new AbortController();
    void invokeCommand(readName, { home: selectedHome, kind: selectedKind, id: selectedId }, {}, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Unavailable');
      setDetail({ key: selectedKey, revision, data: data as Record<string, unknown> });
    }).catch(refused => {
      if (!controller.signal.aborted) setDetail({ key: selectedKey, revision, said: refusal(refused, '') });
    });
    return () => controller.abort();
  }, [selectedHome, selectedKind, selectedId, selectedKey, readName, revision]);
  const bindings = (slot: BoundListAction['binding']['slot'], row?: ListEntity) =>
    actions.filter(a => a.slot === slot && a.id !== supplement?.action && (!a.dialog || props.actionDialogs?.[a.dialog.id]))
      .flatMap(binding => {
        const bound = resolveListAction(description, binding, catalogue ?? [], row, context);
        if (!bound) return [];
        if (!binding.choices) return [bound];
        const { field, argument } = binding.choices;
        const options = readField(row?.entity, field);
        return Array.isArray(options) ? options.flatMap(option => {
          const label = humanText(readField(option, 'label'));
          const value = readField(option, 'value');
          if (!label || typeof value !== 'string' || !value) return [];
          return [{ ...bound, binding: { ...binding, id: binding.id + ':' + value, label },
            arguments: { ...bound.arguments, [argument]: value } }];
        }) : [];
      });

  // A long list: its items (bands and rows) in order, drawn only around the view; the selected row, an open menu and
  // the focused row stay drawn wherever they are.
  const items = useMemo<Item[]>(() => list.groups.flatMap(({ id, label, rows }, group) => [
    ...label ? [{ kind: 'group' as const, key: 'group\n' + id, group }] : [],
    ...closedGroups.has(id) ? [] : rows.map(row => ({ kind: 'row' as const, key: rowKey(row), group, row })),
  ]), [list, closedGroups]);
  useOlderOnScroll(chatsOf, listRef, items, listEnd);
  const windowed = items.length > WINDOW_FROM;
  const itemKeys = useMemo(() => items.map(item => item.key), [items]);
  const itemIndex = useMemo(() => new Map(itemKeys.map((key, index) => [key, index])), [itemKeys]);
  const kindOf = useCallback((index: number) => items[index].kind, [items]);
  const [focusKey, setFocusKey] = useState<string>();
  const windowTop = useRef<HTMLDivElement>(null);
  const pinned = [selectedKey, menu?.key, focusKey].flatMap(key => key && itemIndex.has(key) ? [itemIndex.get(key)!] : []);
  const window_ = useWindowedList({ enabled: windowed, keys: itemKeys, kindOf, estimate: estimateItem, overscan: OVERSCAN,
    scroller: listRef, top: windowTop, pinned });
  // a keyboard move or Enter to a row not drawn yet: scroll to it, then focus (or open) it once it is
  const [pending, setPending] = useState<{ key: string; down: boolean; click?: boolean }>();
  useLayoutEffect(() => {
    if (!pending) return;
    const start = itemIndex.get(pending.key);
    if (start === undefined) { setPending(undefined); return; }
    if (!window_.indexes.includes(start)) return;
    for (let index = start; index >= 0 && index < items.length; index += pending.down ? 1 : -1) {
      const button = items[index].kind === 'row' ? rowButton(items[index].key) : undefined;
      if (!button) continue;
      if (pending.click) button.click();
      else button.focus();
      break;
    }
    setPending(undefined);
  });
  // what a drawn row shows besides its own record: a row is drawn again only when one of these (or its own) changes
  const rowEpoch = useMemo(() => ({}), [list, description, context, catalogue, chatId, revision, centered, readCommand, now, busy,
    gallery, centerDetail, props.actionDialogs]);
  // more pages: as the end comes into view, or all of them as soon as a search, a filter, a sort or a grouping needs them
  const groupField = header.fixedGroup?.field ?? header.group?.find(option => option.id === group)?.field;
  const narrowed = Boolean(listQuery.trim() || filter || Object.values(facetValues).some(Boolean));
  const needAll = narrowed || Boolean(groupField) || Boolean(sort && sort !== header.sort?.[0]?.id);
  const nextPage = snapshot?.next;
  const wantsMore = nextPage !== undefined && (needAll || !windowed || window_.atEnd);
  useEffect(() => {
    if (!pageSize || nextPage === undefined || !wantsMore) return;
    const request = new AbortController();
    void json<Snapshot>(worldURL + '&offset=' + nextPage + '&limit=' + pageSize, { signal: request.signal }).then(value => {
      if (request.signal.aborted || !value.ok || !Array.isArray(value.entities) || !value.page) return;
      const rows = keepRows(value);
      const next = value.page.offset + value.entities.length < value.page.total && value.entities.length
        ? value.page.offset + value.entities.length : undefined;
      setSnapshot(current => current?.url !== worldURL || current.next !== nextPage ? current : {
        ...current, page: value.page, next,
        entities: [...new Map([...current.entities, ...rows].map(row => [rowKey(row), row])).values()],
      });
    }).catch(() => { /* a page that doesn't come: the rows in stay, and the view says nothing went wrong with them */ });
    return () => request.abort();
  }, [pageSize, worldURL, nextPage, wantsMore]);
  useEffect(() => {
    // the last page in: a selection the history no longer has goes, as after a whole answer
    if (!snapshot?.page || snapshot.page.offset === 0 || snapshot.next !== undefined) return;
    select(current => current === null || snapshot.entities.some(row => rowKey(row) === current) ? current : undefined);
  }, [snapshot]);
  const shownCount = nextPage !== undefined && !narrowed ? Math.max(list.count, snapshot?.page?.total ?? 0) : list.count;

  const supplementaryAction = actions.find(action => action.id === supplement?.action);
  const variants = supplement && supplementaryAction ? (currentSupplement?.rows ?? []).flatMap(row => {
    const bound = resolveListAction(description, supplementaryAction, catalogue ?? [], row, context);
    const label = humanText(readField(row.entity, supplement.title));
    if (!bound || !label) return [];
    return [{
      action: bound, label, value: row.ref.id, excerpt: humanText(readField(row.entity, supplement.excerpt)),
      caption: humanText(readField(row.entity, supplement.caption)),
    }];
  }) : [];
  const start = bindings('header').find(action => action.binding.id === supplement?.startAction);
  // An app's scheduled job is asked for as Orca's automation is, on its page or beside a chat.
  const Form = page || form?.action.binding.form?.uses === 'automation' ? ListCommandPageForm : ListCommandForm;
  const switchableForm = form && start && supplement &&
    (form.action.binding.id === start.binding.id || form.action.binding.id === supplement.action);
  const needle = query.trim().toLocaleLowerCase();
  const visibleVariants = variants.filter(({ label, excerpt }) =>
    !needle || label.toLocaleLowerCase().includes(needle) || excerpt?.toLocaleLowerCase().includes(needle));

  const [terminal, setTerminal] = useState<{ handle: string; binding: TerminalResultBinding; title: string;
    trigger: HTMLButtonElement }>();

  async function finish(action: BoundListAction, result: unknown, pending?: Pending) {
    const { binding, target } = action;
    if (binding.success && readField(result, binding.success.field) !== binding.success.equals) {
      throw new Error(states.actionFailed);
    }
    if (binding.resultNotice && readField(result, binding.resultNotice.field) === true) {
      setNotice(binding.resultNotice.message);
    }
    if (binding.onResult === 'open-terminal' && binding.terminal && pending) {
      const handle = readField(result, binding.terminal.handle);
      if (typeof handle !== 'string' || !handle) throw new Error(states.actionFailed);
      const terminal = { handle, binding: binding.terminal,
        title: pending.title ?? humanText(readField(result, 'terminal.title')) ?? binding.label, trigger: pending.trigger };
      if (props.onOpenTerminal) {
        props.onOpenTerminal({ ...terminal, home: home.id, onStopped: () => reload(value => value + 1),
          canSplit: Boolean(catalogue?.some(entry => entry.name === 'terminals.split' && entry.support.state === 'supported')) });
        // the terminal opened in the window's panes: Search closes, as after its other jumps (Orca's palette closes)
        if (binding.closeSection || header.search?.shortcuts) props.onCloseSection?.();
      } else setTerminal(terminal);
      reload(value => value + 1);
      return;
    }
    if (binding.onResult === 'open-chat') {
      const id = binding.resultChat ? readField(result, binding.resultChat) : target?.kind === 'chat' ? target.id : undefined;
      if (typeof id !== 'string' || !id.trim()) throw new Error(states.actionFailed);
      await props.refreshSectionTree?.();
      props.onOpenChat(id);
      if (binding.closeSection || header.search?.shortcuts) props.onCloseSection?.();
    }
    if (binding.onResult === 'open-workspace') {
      const id = binding.resultWorkspace ? readField(result, binding.resultWorkspace)
        : target?.kind === 'workspace' ? target.id : undefined;
      if (typeof id !== 'string' || !id) throw new Error(states.actionFailed);
      props.onActivateWorkspace(id);
      void props.refreshSectionTree?.();
      const chat = readField(result, binding.resultChat);
      if (typeof chat === 'string' && chat) props.onOpenChat(chat);
      props.onCloseSection?.();
      return;
    }
    if (binding.onResult === 'open-browser' && binding.browser) {
      const { resultId } = binding.browser;
      const nativeId = resultId ? readField(result, resultId) : target?.id;
      if (typeof nativeId !== 'string' || !nativeId) throw new Error(states.actionFailed);
      const id = resultId ? 'browser:' + nativeId : nativeId;
      setBrowserTab({ id, home: home.id, title: pending?.title ?? binding.label });
    }
    reload(value => value + 1);
  }

  async function run(pending: Pending) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setConfirming(undefined);
    setNotice(undefined);
    try {
      const { action } = pending;
      const { binding } = action;
      const result = await invokeCommand(binding.command, action.target, action.arguments);
      if (binding.dialog) {
        const component = props.actionDialogs?.[binding.dialog.id];
        if (!component) throw new Error(states.actionFailed);
        setDialog({ ...pending, component, command: binding.dialog.submit, result });
      } else {
        await finish(action, result, pending);
        if (binding.command === 'workspaces.remove') await props.refreshSectionTree?.();
        pending.onSuccess?.();
      }
    } catch (refused) {
      setNotice(refusal(refused, states.actionFailed));
      pending.trigger?.focus();
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  async function requestReview(pending: Pending, command: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    const scope = scopedWorkspace;
    try {
      const { action } = pending;
      const review = await invokeCommand(command, action.target, action.arguments) as ActionReview;
      if (latestScope.current === scope && pending.trigger.isConnected) setReviewing({ pending, review, scope });
    } catch (refused) {
      setNotice(refusal(refused, states.actionFailed));
      pending.trigger.focus();
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  const requestNow = (action: BoundListAction, trigger: HTMLButtonElement, title?: string) => {
    setMenu(undefined);
    const pending = { action, trigger, title, defaults: action.formDefaults };
    if (action.binding.review) void requestReview(pending, action.binding.review.command);
    else if (action.confirm && asksBeforeAction(action.binding.command)) setConfirming(pending);
    else if (action.binding.form) setForm(pending);
    else void run(pending);
  };
  // one function for the view's life, calling this render's: a row drawn earlier (ListRow) still runs today's
  const latestRequest = useRef(requestNow);
  latestRequest.current = requestNow;
  const request = useCallback((...args: Parameters<typeof requestNow>) => latestRequest.current(...args), []);
  // the page shows one item: back to the list, on the row it came from
  const detailOpen = page && !!selectedKey && list.groups.some(({ rows }) => rows.some(row => rowKey(row) === selectedKey));
  const openedFrom = useRef<HTMLElement | null>(null);
  // a record opened from another item's details leads back to that item
  const [cameFrom, setCameFrom] = useState<{ key: string; filter: string }>();
  const showList = useCallback(() => {
    if (cameFrom) { setFilter(cameFrom.filter); select(cameFrom.key); } else select(null);
    setCameFrom(undefined);
    setNotice(undefined);
  }, [cameFrom]);
  const openRecord = (collection: string, id: string) => {
    const entity = collections.find(item => item.id === collection)?.entity;
    if (!entity || !selectedKey) return;
    setCameFrom({ key: selectedKey, filter });
    if (filterSpec?.by === 'collection') setFilter(collection);
    select(rowKey({ ref: { home: home.id, kind: entity, id }, entity: {} }));
  };
  usePageEscape(detailOpen, showList);
  useEffect(() => {
    if (!page) return;
    if (detailOpen) pageDetail?.querySelector<HTMLElement>('[role="region"]')?.focus({ preventScroll: true });
    else { openedFrom.current?.focus({ preventScroll: true }); openedFrom.current = null; }
  }, [page, detailOpen, pageDetail]);
  const status = needsChat ? states.noChat : loadState === 'unavailable' ? states.byStatus?.[String(failure)] ?? states.unavailable
    : !snapshot ? states.loading : list.state ? states[list.state] : undefined;

  const actionButtons = (rowActions: BoundListAction[], rowTitle: string, anchor?: HTMLButtonElement) =>
    rowActions.map(action => {
      const { icon, appearance, id, label } = action.binding;
      if (icon === 'open') return <Tooltip key={id} label={label} side="left">
        <button type="button" className="fm-ws-action" aria-label={label} disabled={busy}
          onClick={event => request(action, event.currentTarget, rowTitle)}><ArrowUpRight aria-hidden size={14} /></button>
      </Tooltip>;
      const Icon = icon && detailIcons[icon];
      if (page) return <button type="button" key={id} disabled={busy || action.waiting}
        aria-label={label} className={'fm-overlay-control' + (appearance === 'primary' ? ' fm-overlay-control--primary' : '')}
        onClick={event => request(action, anchor ?? event.currentTarget, rowTitle)}>{Icon && <Icon aria-hidden />}{label}</button>;
      return <button type="button" key={id} disabled={busy || action.waiting} data-danger={action.confirm || undefined} data-appearance={appearance}
        onClick={event => request(action, anchor ?? event.currentTarget, rowTitle)}>{Icon && <Icon aria-hidden />}{label}</button>;
    });

  const toggleButtons = (toggles: { field: string; action: BoundListAction; checked: boolean }[], title: string) =>
    toggles.map(({ field, action, checked }) => <button key={field} type="button" role="switch"
      className="fm-view-switch" aria-label={action.binding.label + ' ' + title} aria-checked={checked} disabled={busy}
      onClick={event => request(action, event.currentTarget, title)}><span aria-hidden /></button>);

  const renderRow = (row: ListEntity, cardOpen?: (trigger: HTMLButtonElement) => void, hero?: boolean, sideIndex = false,
    slot?: { measure: (element: HTMLElement | null) => void; gap: number }) => {
    const key = rowKey(row);
    const depth = list.depths?.get(key) ?? 0;
    const { entity } = row;
    const collection = collections.find(item => item.entity === row.ref.kind)!;
    const detail = { ...sharedDetail, ...sharedDetail.variants?.[collection.id] };
    const preview = detail.blocks.find(block => block.kind === 'messages');
    const spec = collection.row;
    const host = readField(entity, header.scope?.host);
    const rawTitle = readField(entity, spec.title);
    const titleMark = typeof spec.titleMark === 'object' ? matchesCondition(entity, spec.titleMark) : spec.titleMark;
    const title = (titleMark && typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle : humanText(rawTitle)) ?? spec.fallback;
    const titleSuffix = spec.titleSuffix && displayValue(entity, spec.titleSuffix, context);
    const location = spec.workspace && workspaceDisplay(entity, spec.workspace, header.scope, context);
    const choice = spec.choice;
    const choiceAction = choice && bindings('choice', row)[0];
    const current = choice && readField(entity, choice.field) === true;
    const currentChat = !!spec.currentChat && !!chatId && (spec.currentChatField ? readField(entity, spec.currentChatField) : row.ref.id) === chatId;
    const expanded = !cardOpen && !choice && selectedKey === key;
    const overflow = bindings('row-menu', row);
    const rowActions = bindings('row', row);
    const openings = typeof collection.open === 'string' ? [collection.open] : collection.open ?? [];
    const primary = openings.map(id => rowActions.find(action => action.binding.id === id)).find(Boolean);
    const inline = rowActions.filter(action => !openings.includes(action.binding.id) && !action.binding.toggle);
    const toggles = rowActions.flatMap(action => {
      const field = action.binding.toggle;
      const checked = field && readField(entity, field);
      return field && typeof checked === 'boolean' ? [{ field, action, checked }] : [];
    });
    const detailRecord = loadedDetail?.key === key ? loadedDetail : undefined;
    const detailFailed = detailRecord?.revision === revision && !detailRecord.data;
    const detailEntity = detailRecord?.data ? { ...entity, ...detailRecord.data } : entity;
    const detailRow = detailEntity === entity ? row : { ...row, entity: detailEntity };
    const detailTitle = [humanText(readField(detailEntity, detail.heading?.mark)), title].filter(Boolean).join(' · ');
    const detailActions = expanded ? bindings('detail', detailRow) : [];
    const headActions = detailActions.filter(action => !action.binding.detailPosition);
    const footerActions = detailActions.filter(action => action.binding.detailPosition && 'area' in action.binding.detailPosition);
    const messages = preview ? readField(detailEntity, preview.field) : undefined;
    const conversation = preview && Array.isArray(messages) ? messages.flatMap((message, index) => {
      const role = readField(message, preview.role);
      const label = typeof role === 'string' && Object.hasOwn(preview.roles, role) ? preview.roles[role] : undefined;
      const text = humanText(readField(message, preview.text));
      const author = humanText(readField(message, preview.author));
      return label && text ? [{ index, role, label: author ?? label, text }] : [];
    }) : [];
    // A row with nothing behind it does not open. What only a read of its details can tell counts as something.
    const canExpand = !collection.open && (centered || !!detail.data || !!header.page?.omit?.length || !!bindings('detail', row).length
      || !!detail.fields?.some(field => displayValue(entity, field, context, host, now))
      || detail.blocks.some(block => block.kind === 'records' || block.kind === 'messages'
        || (block.kind === 'link' ? webLink(readField(entity, block.field)) ?? webLink(readField(entity, block.fallback))
          : block.kind === 'workspace' ? location
            : block.empty || humanText(readField(entity, block.field)) || conversation.some(turn => turn.role === block.fallbackRole))));
    const lastMessage = conversation.at(-1);
    const excerpt = lastMessage?.text ?? humanText(readField(entity, spec.excerpt));
    const heading = detail.heading;
    const mark = humanText(readField(detailEntity, heading?.mark));
    const author = humanText(readField(detailEntity, heading?.attribution?.author));
    const age = heading?.attribution && relativeAge(readField(detailEntity, heading.attribution.updated), now, true);
    const link = heading?.link && (webLink(readField(detailEntity, heading.link.field)) ?? webLink(readField(detailEntity, heading.link.fallback)));
    const pageFields = (fields: readonly Display[]) => fields.flatMap(field => {
      const value = displayValue(detailEntity, field, context, host, now);
      if (!value) return [];
      const provider = field.format === 'provider' ? humanText(readField(detailEntity, field.field)) : undefined;
      const fieldActions = detailActions.filter(({ binding }) => binding.detailPosition && 'field' in binding.detailPosition
        && binding.detailPosition.field === field.label);
      return [<SettingsRow key={field.label} label={field.label}>
        {fieldActions.length ? <DetailFieldMenu label={field.label} value={value} actions={fieldActions}
          onSelect={(action, trigger) => request(action, trigger, title)} />
          : <SettingsValue code={field.format === 'mark' || field.mark}>{provider ? <><AgentIcon agent={provider} size={13} /> {value}</> : value}</SettingsValue>}
      </SettingsRow>];
    });
    const pageRows = page && expanded ? [
      ...toggles.map(({ field, action, checked }) => <SettingsSwitchRow key={'toggle:' + field} label={action.binding.label}
        checked={checked} disabled={busy} onToggle={event => request(action, event.currentTarget, title)} />),
      ...pageFields(detail.fields ?? []),
    ] : [];
    const detailBlocks = expanded && detail.blocks.map(block => {
      if (block.kind === 'records') return <ListRecords key={block.id + revision} row={row} block={block} catalogue={catalogue}
        onOpen={page && block.opens ? id => openRecord(block.opens!, id) : undefined} />;
      if (block.kind === 'link') {
        const href = webLink(readField(detailEntity, block.field)) ?? webLink(readField(detailEntity, block.fallback));
        return href && <section className="fm-list-detail-block" key={block.id}>
          <a href={href} target="_blank" rel="noreferrer">{block.label} <ArrowUpRight aria-hidden size={13} /></a>
        </section>;
      }
      if (block.kind === 'workspace') {
        if (!location) return null;
        return <section className="fm-list-detail-block" key={block.id}>
          <h4><Folder aria-hidden />{block.label}</h4>
          <div className="fm-list-detail-location">
            {location.status && <span>{location.status}</span>}
            {location.label && <strong>{location.label}</strong>}
          </div>
          {location.path && location.path !== location.label && <p className="fm-list-location-path">{location.path}</p>}
        </section>;
      }
      if (block.kind === 'messages') {
        if (block.when?.some(condition => !matchesCondition(detailEntity, condition))) return null;
        const turns = conversation.filter(turn => turn.role !== block.omitTitleFor || turn.text !== title);
        const recent = block.limit ? turns.slice(-block.limit) : turns;
        return <section className="fm-list-detail-block" key={block.id}>
          <h4>{block.label}</h4>
          {recent.length ? recent.map(({ index, label, text }) =>
            <div className="fm-list-detail-card" key={index}><b>{label}</b><p>{text}</p></div>)
            : <p>{block.empty ?? states.previewEmpty}</p>}
        </section>;
      }
      const value = readField(detailEntity, block.field);
      const text = (block.mark && typeof value === 'string' && value.trim() ? value : humanText(value))
        ?? conversation.findLast(turn => turn.role === block.fallbackRole)?.text;
      if (!text && !block.empty) return null;
      return <section className="fm-list-detail-block" key={block.id}>
        <h4>{block.label}</h4>
        {text && block.copy ? <div className="fm-list-detail-card">
          <CopyText key={text} text={text} labels={block.copy} />
          <p>{text}</p>
        </div> : block.mark ? <p><code className="fm-list-code">{text ?? block.empty}</code></p>
          : <p>{text ?? block.empty}</p>}
      </section>;
    });
    const details = expanded && <div className="fm-list-detail" data-placement={centered ? 'center' : undefined}
      id={detailId} role="region" aria-label={title} data-page={page || undefined} tabIndex={page ? -1 : undefined}>
      {page && <SectionPageHead title={title} mark={mark} onClose={props.onCloseSection} back={{ label: 'Back to ' + header.title, go: showList }}
        badges={detail.badges?.filter(badge => matchesCondition(detailEntity, badge.when)).map(badge =>
          <span className="fm-list-badge" data-tone={badge.tone} key={badge.id}>{badge.label}</span>)}>
        {heading?.refresh && (!detail.data || readCommand) && <Tooltip label={heading.refresh} side="bottom">
          <button type="button" className="fm-icon" aria-label={heading.refresh}
            onClick={() => reload(value => value + 1)}><ArrowClockwise aria-hidden /></button>
        </Tooltip>}
        {link && heading?.link && <DetailLinkTools key={link} href={link} labels={heading.link} />}
        {actionButtons([...overflow, ...headActions].sort((a, b) => Number(a.binding.appearance === 'primary') - Number(b.binding.appearance === 'primary')), title)}
      </SectionPageHead>}
      {page && notice && <p className="fm-section-page-note" role="alert">{notice}</p>}
      {!page && centered && <header className="fm-list-detail-head">
        <div className="fm-list-detail-heading">
          <h2>{title}{mark && <code className="fm-list-detail-mark">{mark}</code>}</h2>
          {detail.badges?.filter(badge => matchesCondition(detailEntity, badge.when)).map(badge =>
            <span className="fm-list-badge" data-tone={badge.tone} key={badge.id}>{badge.label}</span>)}
        </div>
        {(heading?.refresh || link || headActions.length > 0) && <div className="fm-list-action-buttons fm-list-detail-actions">
          {heading?.refresh && (!detail.data || readCommand) && <Tooltip label={heading.refresh} side="bottom">
            <button type="button" className="fm-ws-action" aria-label={heading.refresh}
              onClick={() => reload(value => value + 1)}><ArrowClockwise aria-hidden size={15} /></button>
          </Tooltip>}
          {link && heading?.link && <DetailLinkTools key={link} href={link} labels={heading.link} />}
          {actionButtons(headActions, title)}
        </div>}
      </header>}
      {heading?.attribution && (author || age) && <p className="fm-list-detail-attribution">
        {author && <><strong>{author}</strong> {heading.attribution.verb}</>}
        {author && age && ' · '}{age && <>{heading.attribution.updatedLabel} {age}</>}
      </p>}
      {detail.data && detailFailed && <p className="fm-world-note" role="status">{detailRecord?.said || detail.data.unavailable}</p>}
      {pageRows.length > 0 && <SettingsCard>{pageRows}</SettingsCard>}
      {page && detail.blocksFirst && detailBlocks}
      {page && detail.groups?.map(group => {
        const rows = pageFields(group.fields);
        return rows.length > 0 && <section className="fm-list-detail-block" key={group.id}>
          <h4>{group.label}</h4><SettingsCard>{rows}</SettingsCard>
        </section>;
      })}
      {!page && detail.fields && <dl className="fm-list-detail-fields" data-layout={detail.fieldsLayout}>{detail.fields.map(field => {
        const value = displayValue(detailEntity, field, context, host, now);
        const path = field.format === 'folder-mark' ? readField(detailEntity, field.field) ?? readField(detailEntity, field.fallback) : undefined;
        const fieldActions = detailActions.filter(({ binding }) => binding.detailPosition && 'field' in binding.detailPosition
          && binding.detailPosition.field === field.label);
        const asMenu = fieldActions.some(({ binding }) => binding.detailPosition && 'menu' in binding.detailPosition && binding.detailPosition.menu);
        return value && <div key={field.label}><dt>{field.label}</dt><dd>
          {asMenu ? <DetailFieldMenu label={field.label} value={value} actions={fieldActions}
            onSelect={(action, trigger) => request(action, trigger, title)} />
            : typeof path === 'string' ? <WorkspaceFolderMark path={path} name={value} />
              : field.format === 'mark' || field.mark ? <code>{value}</code> : value}
          {!asMenu && fieldActions.length > 0 && <div className="fm-list-action-buttons">{actionButtons(fieldActions, title)}</div>}
        </dd></div>;
      })}</dl>}
      {!centered && detail.actions === 'before' && headActions.length > 0 && <div className="fm-list-action-buttons fm-list-action-bar">
        {actionButtons(headActions, title)}
      </div>}
      {!(page && detail.blocksFirst) && detailBlocks}
      {footerActions.map(action => action.binding.form?.inline
        ? <DetailComposer key={key + action.binding.id} action={action} busy={busy}
          onSubmit={(trigger, argument, content, clear) => setConfirming({
            action: { ...action, arguments: { ...action.arguments, [argument]: content } },
            trigger, title: detailTitle, preview: content, onSuccess: clear,
          })} />
        : <div className="fm-list-action-buttons" key={action.binding.id}>{actionButtons([action], title)}</div>)}
      {!centered && !detail.actions && headActions.length > 0 && <div className="fm-list-action-buttons">{actionButtons(headActions, title)}</div>}
    </div>;
    if (gallery && !sideIndex) {
      if (!cardOpen) return details;
      const source = humanText(readField(entity, gallery.card.source));
      const badges = gallery.card.badges?.filter(badge => matchesCondition(entity, badge.when)) ?? [];
      const meta = (spec.meta ?? []).flatMap(field => {
        const value = displayValue(entity, field, context, host, now);
        return value ? [{ field, value }] : [];
      });
      return <article className="fm-gallery-card" key={key}>
        <button type="button" className="fm-gallery-card-open" aria-label={title}
          onClick={event => {
            setNotice(undefined);
            openedFrom.current = event.currentTarget;
            cardOpen(event.currentTarget);
          }}>
          {!hero && <GalleryImage value={readField(entity, gallery.card.image)} />}
          <span className="fm-gallery-card-text">
            {source && <span className="fm-gallery-card-source">{source}</span>}
            <strong className="fm-gallery-card-title">{title}</strong>
            {excerpt && excerpt !== title && <span className="fm-gallery-card-description">{excerpt}</span>}
            {(badges.length > 0 || meta.length > 0) && <span className="fm-gallery-card-meta">
              {badges.map(badge => <span className="fm-list-badge" data-tone={badge.tone} key={badge.id}>{badge.label}</span>)}
              {meta.map(({ field, value }) => <span className="fm-gallery-card-source" key={field.label}>{value}</span>)}
            </span>}
          </span>
        </button>
        {(toggles.length > 0 || inline.length > 0) && <div className="fm-gallery-card-footer">
          {toggleButtons(toggles, title)}
          {inline.length > 0 && <div className="fm-list-action-buttons">{actionButtons(inline, title)}</div>}
        </div>}
      </article>;
    }
    const dotState = readField(entity, spec.dot?.field);
    const dotTone = typeof dotState === 'string' && spec.dot && Object.hasOwn(spec.dot.tones, dotState)
      ? spec.dot.tones[dotState] : 'neutral';
    const compact = !spec.meta?.length && !spec.workspace && (choice ? !excerpt : (centered || calendarGroups) && !spec.excerpt);
    return <li className="fm-list-row" key={key} data-selected={expanded || current || undefined} data-compact={compact || undefined}
      data-thread-depth={depth || undefined} {...slot && windowSlot(key, slot)}
      {...page && (overflow.length || link) ? FINGER_HOLD : undefined}
      onContextMenu={page && (overflow.length || link) ? event => {
        const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.fm-list-menu-anchor > button');
        if (!trigger || busy) return;
        event.preventDefault();
        setMenu({ key, trigger, point: { x: event.clientX, y: event.clientY } });
      } : undefined}>
      <div className="fm-list-row-main">
        <button type="button" className="fm-list-row-button" data-choice={choice ? true : undefined}
          aria-current={currentChat || undefined}
          aria-expanded={!choice && !centered && canExpand ? expanded : undefined} aria-pressed={choice ? current : centered && !page ? expanded : undefined}
          aria-disabled={choice ? !choiceAction || busy : undefined}
          aria-controls={expanded ? detailId : undefined}
          disabled={choice ? undefined : collection.open ? !primary || busy : !canExpand}
          onClick={event => {
            if (choice) {
              if (choiceAction && !busy) request(choiceAction, event.currentTarget, title);
              return;
            }
            if (primary) { request(primary, event.currentTarget, title); return; }
            openedFrom.current = event?.currentTarget;
            select(!centered && expanded ? null : key);
            setMenu(undefined);
            setNotice(undefined);
          }}>
          <span className="fm-list-row-title" style={depth ? {paddingInlineStart: `calc(var(--space-3) * ${Math.min(depth, 6)})`} : undefined}>
            {depth > 0 && <span aria-hidden="true">↳</span>}
            {spec.dot && <span className="fm-list-dot" data-tone={dotTone} aria-hidden="true" />}
            {spec.currentChat && <span className="fm-list-current-mark" data-current={currentChat || undefined}
              data-current-only={!!spec.currentChatField || undefined}
              role={currentChat ? 'img' : undefined} aria-label={currentChat ? spec.currentChat : undefined}
              aria-hidden={!currentChat || undefined} />}
            <strong>{titleMark ? <code className="fm-list-code">{title}</code> : title}</strong>
            {titleSuffix && <small className="fm-list-title-suffix"> – {titleSuffix}</small>}
            {choice ? current && <span className="fm-list-choice-current" aria-hidden="true">{choice.label}</span>
              : !centered && canExpand && <CaretDown aria-hidden />}
          </span>
          {!expanded && excerpt && excerpt !== title && <small className="fm-list-excerpt">
            {lastMessage && <b>{lastMessage.label}: </b>}{excerpt}
          </small>}
          {!compact && <span className="fm-list-row-meta" data-separator={spec.metaSeparator} data-layout={spec.metaLayout}>
            {spec.meta?.map(field => {
              const value = displayValue(entity, field, context, host, now);
              if (!value) return null;
              const provider = field.format === 'provider'
                ? humanText(readField(entity, field.field) ?? readField(entity, field.fallback))
                : undefined;
              const path = field.format === 'folder-mark' ? readField(entity, field.field) : undefined;
              return <span key={field.label} data-format={field.format} aria-label={field.label + ' ' + value}>
                {provider && <AgentIcon agent={provider} size={13} />}
                {field.format === 'location' && <Folder aria-hidden />}
                {field.showLabel && <span aria-hidden="true">{field.label}</span>}
                {typeof path === 'string' ? <WorkspaceFolderMark path={path} name={value} />
                  : field.format === 'mark' || field.mark ? <code className="fm-list-meta-value">{value}</code> : <span className="fm-list-meta-value">{value}</span>}
              </span>;
            })}
          </span>}
          {location && <span className="fm-list-location">
            {location.status && <span>{location.status}</span>}
            {location.label && <span className="fm-list-location-label">{location.label}</span>}
          </span>}
        </button>
        {(inline.length > 0 || overflow.length > 0 || toggles.length > 0 || page && link) && <div className="fm-list-row-tools">
          {toggleButtons(toggles, title)}
          {inline.length > 0 && <div className="fm-list-action-buttons">{actionButtons(inline, title)}</div>}
          {(overflow.length > 0 || page && link) && <div className="fm-list-menu-anchor" ref={menu?.key === key ? menuRef : undefined}>
            <Tooltip label="Actions" side="left">
              <button type="button" aria-label={`Actions for ${title}`} aria-expanded={menu?.key === key}
                className="fm-ws-action" onClick={event => setMenu(menu?.key === key ? undefined : { key, trigger: event.currentTarget })}>
                <DotsThree size={16} weight="bold" aria-hidden />
              </button>
            </Tooltip>
            {page && menu?.key === key && <PopupMenu anchor={menu.trigger} point={menu.point ?? 'bottom-end'} label={'Actions for ' + title}
              close={() => setMenu(undefined)} items={[
                ...overflow.map(action => {
                  const Icon = action.binding.icon && action.binding.icon !== 'open' ? detailIcons[action.binding.icon] : undefined;
                  return { key: action.binding.id, label: action.binding.label, icon: Icon && <Icon aria-hidden />, disabled: action.waiting,
                    action: () => request(action, menu.trigger, title) };
                }),
                ...link && heading?.link ? [
                  { key: 'open-link', label: heading.link.open, icon: <ArrowUpRight aria-hidden />, action: () => { globalThis.open(link, '_blank', 'noopener,noreferrer'); } },
                  { key: 'copy-link', label: heading.link.copy.label, icon: <Copy aria-hidden />, action: () => {
                    const { copy } = heading.link!;
                    void navigator.clipboard.writeText(link).then(() => setNotice(copy.success), () => setNotice(copy.failure));
                  } },
                ] : [],
              ]} />}
            {!page && menu?.key === key && <div className="fm-list-popover fm-list-action-buttons">
              {actionButtons(overflow, title, menu.trigger)}
            </div>}
          </div>}
        </div>}
      </div>
      {!sideIndex && (centered ? centerDetail && details && createPortal(details, centerDetail) : details)}
    </li>;
  };

  const rowButton = (key: string) => listRef.current?.querySelector<HTMLButtonElement>(
    `[data-window-key="${CSS.escape(key)}"] .fm-list-row-button:enabled`);
  const moveResultFocus = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const down = event.key === 'ArrowDown';
    if (windowed) {
      // the whole list's rows, drawn or not: the next one in that direction (wrapping), scrolled to when not drawn
      const rows = items.flatMap((item, index) => item.kind === 'row' ? [index] : []);
      if (!rows.length) return;
      event.preventDefault();
      const from = (event.target as HTMLElement).closest<HTMLElement>('[data-window-key]')?.dataset.windowKey;
      const at = from === undefined ? -1 : rows.indexOf(itemIndex.get(from) ?? -1);
      for (let step = 1; step <= rows.length; step++) {
        const index = rows[((at === -1 ? (down ? -1 : 0) : at) + (down ? step : -step) + rows.length * 2) % rows.length];
        const button = rowButton(items[index].key);
        if (button) { button.focus(); return; }
        if (!window_.indexes.includes(index)) { window_.scrollToIndex(index); setPending({ key: items[index].key, down }); return; }
      }
      return;
    }
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('.fm-list-row-button:enabled') ?? []);
    if (!buttons.length) return;
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const next = (index + (down ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[index === -1 && !down ? buttons.length - 1 : next].focus();
  };
  const openFirstResult = () => {
    const first = windowed ? items.find(item => item.kind === 'row') : undefined;
    if (first && !window_.indexes.includes(itemIndex.get(first.key)!)) {
      window_.scrollToIndex(itemIndex.get(first.key)!);
      setPending({ key: first.key, down: true, click: true });
      return;
    }
    listRef.current?.querySelector<HTMLButtonElement>('.fm-list-row-button:enabled')?.click();
  };

  const groupBand = ({ id, label, rows }: (typeof list.groups)[number], slot?: { measure: (element: HTMLElement | null) => void; gap: number }) => {
    const at = slot && windowSlot('group\n' + id, slot);
    if (calendarGroups) return <h3 className="fm-world-band" {...at}>{label}</h3>;
    const collapsed = closedGroups.has(id);
    return <h3 {...at}><button type="button" className="fm-world-band" aria-expanded={!collapsed} onClick={() => {
      setClosedGroups(previous => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setMenu(undefined);
    }}><CaretRight aria-hidden /><span>{label}</span><small>{rows.length}</small></button></h3>;
  };
  const drawRow = (row: ListEntity, slot?: { measure: (element: HTMLElement | null) => void; gap: number }) => {
    const key = rowKey(row);
    const open = selectedKey === key;
    return <ListRow key={key} draw={() => renderRow(row, undefined, undefined, Boolean(gallery), slot)}
      deps={[row, rowEpoch, open, open ? loadedDetail : undefined, menu?.key === key ? menu : undefined, slot?.gap, slot?.measure]} />;
  };
  const rowsClass = page ? 'fm-world-rows fm-settings-page-card' : 'fm-world-rows';
  const segments: { key: string; group: number; band?: { gap: number }; rows: { index: number; gap: number }[] }[] = [];
  if (windowed) {
    const opened = new Map<number, number>();
    for (const [at, index] of window_.indexes.entries()) {
      const item = items[index];
      const gap = at ? window_.gap(index) : 0;
      let segment = segments.at(-1);
      if (!segment || segment.group !== item.group || item.kind === 'group') {
        const n = opened.get(item.group) ?? 0;
        opened.set(item.group, n + 1);
        segment = { key: list.groups[item.group].id + (n ? '\n' + n : ''), group: item.group, rows: [] };
        segments.push(segment);
        if (item.kind === 'group') { segment.band = { gap }; continue; }
      }
      segment.rows.push({ index, gap });
    }
  }

  const shortcuts = header.search?.shortcuts;
  const create = header.search?.create;
  const createAction = create && needle && bindings('header').find(action => action.binding.id === create.action);
  const quick = header.search?.quickActions;
  const settings = header.search?.settings;
  const matchesAction = (text: string) => needle.split(/\s+/).every(term => text.toLocaleLowerCase().includes(term));
  const quickActions = quick && !filter && bindings('header').filter(({ binding }) => quick.actions.includes(binding.id)
    && (!needle || matchesAction(binding.label)));
  const keyboardAction = props.keyboardAction;
  const quickActionButtons = useRef(new Map<string, HTMLButtonElement>());
  const keyboardTarget = keyboardAction && Array.isArray(quickActions)
    ? quickActions.find(action => action.binding.id === keyboardAction.id) : undefined;
  useEffect(() => {
    if (!keyboardAction || busy || confirming || form || terminal || browserTab) return;
    if (query || filter) { setQuery(''); setFilter(''); return; }
    if (!catalogue) return;
    const button = quickActionButtons.current.get(keyboardAction.id);
    if (keyboardTarget && button) request(keyboardTarget, button);
    keyboardAction.handled();
  });
  const settingsMatches = settings && needle && !filter && props.onOpenSettings
    ? settings.items.filter(item => matchesAction(item.label + ' ' + (item.keywords ?? ''))) : [];
  const createLabel = create?.label.replace('{query}', query.trim());
  const choices = header.filter?.all ? [{ label: header.filter.all, value: '' }, ...filteredOptions] : filteredOptions;
  const resetGallery = () => {
    select(undefined);
    setGalleryShelf('');
    setGalleryPage(0);
  };
  const chooseFilter = (value: string) => {
    setFilter(value);
    if (layout) {
      resetGallery();
      setFacetValues({});
    }
    setMenu(undefined);
    setClosedGroups(new Set());
    setCameFrom(undefined);
  };
  const filterControl = header.filter && (header.filter.tabs
    ? <div className="fm-list-scope" role="group" aria-label={header.filter.label}>
      {choices.map(option => <button type="button" key={option.value} aria-pressed={option.value === filter}
        onClick={() => chooseFilter(option.value)}>{option.label}</button>)}
    </div>
    : <div className="fm-list-filter">
    <button type="button" className="fm-picker-trigger" aria-haspopup="menu" aria-expanded={!!filterAnchor}
      aria-label={header.filter.label + ', ' + filterLabel}
      onClick={event => setFilterAnchor(filterAnchor ? null : event.currentTarget)}>
      <span className="fm-picker-trigger-label">{header.filter.showLabel ? header.filter.label + ' · ' + filterLabel
        : shortcuts && !filter ? header.filter.label : filterLabel}</span>
      <CaretDown className="fm-picker-chevron" aria-hidden />
    </button>
    {filterAnchor && <PopupMenu anchor={filterAnchor} label={header.filter.label} singleChoice
      close={() => setFilterAnchor(null)} items={choices.map(option => ({
        key: option.value, label: option.label, checked: option.value === filter,
        action: () => {
          chooseFilter(option.value);
          filterAnchor.focus();
        },
      }))} />}
  </div>);
  const selectedSort = header.sort?.find(option => option.id === sort);
  const sortControl = header.sortPlacement === 'filters' && selectedSort && header.sort && header.sort.length > 1
    && <div className="fm-list-filter">
      <button type="button" className="fm-picker-trigger" aria-haspopup="menu" aria-expanded={!!sortAnchor}
        aria-label={`Sort, ${selectedSort.label}`} onClick={event => setSortAnchor(sortAnchor ? null : event.currentTarget)}>
        <span className="fm-picker-trigger-label">Sort · {selectedSort.label}</span><CaretDown className="fm-picker-chevron" aria-hidden />
      </button>
      {sortAnchor && <PopupMenu anchor={sortAnchor} label="Sort" singleChoice close={() => setSortAnchor(null)}
        items={header.sort.map(option => ({key: option.id, label: option.label, checked: option.id === sort,
          action: () => {
            setSort(option.id);
            setMenu(undefined);
            setClosedGroups(new Set());
            sortAnchor.focus();
          },
        }))} />}
    </div>;

  const gallerySelection = gallery && selectedKey ? list.groups.flatMap(group => group.rows).find(row => rowKey(row) === selectedKey) : undefined;
  const galleryNarrowed = Boolean(needle || facets.some(facet => facet.value));
  const remotePage = remote && (galleryShelf || galleryNarrowed) ? gallery.pageSize : undefined;
  const galleryRows = gallery ? list.groups.flatMap(group => group.rows) : [];
  const galleryView = gallery && <GalleryView key={baseBrowseURL + '|' + filter + '|' + query + '|' + JSON.stringify(facetValues)}
    rows={remotePage ? galleryRows.slice(0, remotePage) : galleryRows}
    layout={gallery} narrowed={galleryNarrowed} filter={filterLabel} shelf={galleryShelf} onShelf={value => {
      setGalleryShelf(value);
      setGalleryPage(0);
    }}
    pagination={remotePage ? { page: galleryPage, hasMore: galleryRows.length > remotePage, onPage: setGalleryPage } : undefined}
    status={status} notice={notice} busy={loadState === 'loading'}
    selected={!page && gallerySelection ? selectedKey : undefined} select={select}
    detail={!page && gallerySelection && renderRow(gallerySelection)} renderCard={renderRow} />;

  const closeForm = () => {
    setForm(undefined);
    form?.trigger.focus();
  };
  const submitForm = async (args: FormArguments) => {
    if (inFlight.current || !form) return;
    inFlight.current = true;
    try {
      const { action } = form;
      await finish(action, await invokeCommand(action.binding.command, action.target, { ...action.arguments, ...args }));
      setForm(undefined);
      form.trigger.focus();
    } finally {
      inFlight.current = false;
    }
  };

  // One look for a page's choices: a segmented switch for a few fixed ones, a picker for the rest.
  const segmented = (label: string, options: readonly { value: string; label: string }[], value: string, change: (value: string) => void) =>
    <div className="fm-segmented" role="radiogroup" aria-label={label}>{options.map(option =>
      <button type="button" role="radio" key={option.value} aria-checked={option.value === value} onClick={() => change(option.value)}>{option.label}</button>)}</div>;
  const headerActions = bindings('header').filter(action => action.binding.id !== create?.action && !quick?.actions.includes(action.binding.id));
  const pageHeader = page && <>
    <SectionPageHead title={header.title} count={header.count && snapshot && !status ? shownCount.toLocaleString() : undefined} onClose={props.onCloseSection}>
      {header.refresh && <Tooltip label={header.refresh} side="bottom">
        <button type="button" className="fm-icon" aria-label={header.refresh} disabled={loadState === 'loading'}
          onClick={() => reload(value => value + 1)}><ArrowClockwise aria-hidden /></button>
      </Tooltip>}
      {actionButtons(headerActions, header.title)}
    </SectionPageHead>
    <div className="fm-section-page-tools">
      {header.filter?.tabs && segmented(header.filter.label, choices, filter, chooseFilter)}
      {scopes.length > 1 && segmented('Scope', scopes.map(option => ({ value: option.id, label: option.label })), scope,
        value => { setScope(value as Scope); setClosedGroups(new Set()); })}
      {header.workspace && scopedWorkspace && <TreePicker label={header.workspace.label} value={scopedWorkspace}
        choices={sectionWorkspaces} onChange={setWorkspaceChoice} />}
      {header.filter && !header.filter.tabs && <TreePicker label={header.filter.label} value={filter} choices={choices} onChange={chooseFilter} />}
      {facets.map(facet => <TreePicker key={facet.id} label={facet.label} value={facet.value} choices={facet.choices}
        onChange={value => setFacetValues(previous => ({ ...previous, [facet.id]: value }))} />)}
      {header.search && <SearchField label={header.search.label} value={query} change={setQuery} />}
    </div>
  </>;

  const panelTitle = scopedListTitle(description, context, scope);
  const panelTools = !page && <>
    {header.refresh && <Tooltip label={header.refresh} side="left">
      <button type="button" className="fm-ws-action" aria-label={header.refresh} disabled={loadState === 'loading'}
        onClick={() => reload(value => value + 1)}><ArrowClockwise aria-hidden size={15} /></button>
    </Tooltip>}
    {header.group && header.group.length > 1 && <div className="fm-list-menu-anchor" ref={optionsRef}>
      <Tooltip label="View options" side="left">
        <button type="button" ref={optionsTrigger} className="fm-ws-action" aria-label="View options" aria-expanded={optionsOpen}
          onClick={() => showOptions(!optionsOpen)}><SlidersHorizontal aria-hidden size={15} /></button>
      </Tooltip>
      {optionsOpen && <div className="fm-list-popover fm-list-options">
        <label>Group by<select aria-label="Group by" value={group} onChange={event => {
          setGroup(event.target.value);
          setClosedGroups(new Set());
          showOptions(false);
          optionsTrigger.current?.focus();
        }}>{header.group.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
      </div>}
    </div>}
    {bindings('header').filter(action => action.binding.id !== create?.action && !quick?.actions.includes(action.binding.id)).map(action => {
      const Icon = action.binding.headerText && !action.binding.icon ? null : action.binding.icon === 'add' ? Plus : ArrowClockwise;
      return <Tooltip key={action.binding.id} label={action.binding.label} side="left">
        <button type="button" className={action.binding.headerText ? "fm-list-head-action" : "fm-ws-action"}
          data-primary={action.binding.appearance === 'primary' || undefined} aria-label={action.binding.label}
          aria-busy={busy || loadState === 'loading'} disabled={busy || loadState === 'loading'}
          onClick={event => request(action, event.currentTarget)}>{Icon && <Icon aria-hidden size={15} />}{action.binding.headerText && action.binding.label}</button>
      </Tooltip>;
    })}
  </>;

  return <section className="fm-list-details" aria-label={header.title} data-page={page || undefined}
    data-detail-open={detailOpen || undefined} onKeyDown={shortcuts ? event => {
    if (event.key !== 'Escape' || filterAnchor || sortAnchor || form || confirming || menu || dialog || browserTab || terminal) return;
    event.stopPropagation();
    props.onCloseSection?.();
  } : undefined}>
    {page ? pageHeader : <header className="fm-list-head">
      <PanelHead home={home} title={panelTitle} own={<div className="fm-list-title"><h2>{panelTitle}</h2>{panelTools}</div>}>{panelTools}</PanelHead>
      {scopes.length > 1 && <div className="fm-list-scope" role="group" aria-label="Scope">
        {scopes.map(option => <button key={option.id} type="button" aria-pressed={scope === option.id}
          onClick={() => { setScope(option.id); setMenu(undefined); setClosedGroups(new Set()); }}>{option.label}</button>)}
      </div>}
      {sortControl ? <div className="fm-list-filter-pair">{filterControl}{sortControl}</div> : !shortcuts && filterControl}
      {canBrowse && installed && <div className="fm-list-scope" role="group" aria-label="Browse mode">
        {[{ label: installed.browse, value: true }, { label: installed.label, value: false }].map(({ label, value }) =>
          <button key={label} type="button" aria-pressed={browse === value} onClick={() => {
            setBrowse(value);
            resetGallery();
            setFacetValues({});
            setNotice(undefined);
          }}>{label}</button>)}
      </div>}
      {header.workspace && scopedWorkspace && <TreePicker label={header.workspace.label} value={scopedWorkspace}
        choices={sectionWorkspaces} onChange={value => { setWorkspaceChoice(value); setMenu(undefined); if (layout) resetGallery(); }} />}
      {header.search && <div className="fm-world-toolbar fm-list-search"><label>
        <MagnifyingGlass size={14} aria-hidden />
        <input type="search" aria-label={header.search.label} placeholder={header.search.label}
          autoFocus={header.search.focus}
          value={query} onChange={event => { setQuery(event.target.value); setMenu(undefined); if (gallery) resetGallery(); }}
          onKeyDown={event => {
            if (event.key === 'Escape' && query && !shortcuts) { event.stopPropagation(); setQuery(''); }
            if (!header.search?.focus) return;
            if (event.key === 'Enter') openFirstResult();
            moveResultFocus(event);
          }} />
      </label></div>}
      {facets.length > 0 && <div className="fm-list-facets">
        {facets.map(facet => <TreePicker key={facet.id} label={facet.label} value={facet.value}
          choices={facet.choices} onChange={value => {
            setFacetValues(previous => ({ ...previous, [facet.id]: value }));
            setMenu(undefined);
            if (gallery) resetGallery();
          }} />)}
      </div>}
      {shortcuts && !sortControl && filterControl}
    </header>}
    {page && <div className="fm-section-page-detail" ref={setPageDetail} />}
    {!page && !gallery && list.count > 0 && (header.count || header.sort && header.sortPlacement !== 'filters') && <div className="fm-list-result">
      {header.count && <span>{shownCount.toLocaleString()} {shownCount === 1 ? header.count.one : header.count.other}</span>}
      {header.sort && !header.sortPlacement && header.sort.length > 1 && <select aria-label="Sort by" value={sort} onChange={event => setSort(event.target.value)}>
        {header.sort.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>}
    </div>}
    {gallery && (centered && !page ? centerDetail && createPortal(galleryView, centerDetail) : !(page && gallery.sideIndex) && galleryView)}
    {gallery && page && gallerySelection && centerDetail && createPortal(renderRow(gallerySelection), centerDetail)}
    {(!gallery || (centered && gallery.sideIndex)) && <div className="fm-list-scroll" ref={listRef} aria-busy={loadState === 'loading'}
      style={windowed ? { overflowAnchor: 'none' } : undefined}
      onFocus={windowed ? event => setFocusKey((event.target as HTMLElement).closest<HTMLElement>('[data-window-key]')?.dataset.windowKey) : undefined}
      onKeyDown={header.search?.focus ? event => {
        if ((event.target as HTMLElement).classList.contains('fm-list-row-button')) moveResultFocus(event);
      } : undefined}>
      {status && !(quickActions && quickActions.length) && !settingsMatches.length && <p className="fm-world-note" role="status">{status}</p>}
      {notice && <p className="fm-world-note" role="alert">{notice}</p>}
      {windowed ? <>
        <div ref={windowTop} aria-hidden="true" style={{ height: window_.indexes.length ? window_.gap(window_.indexes[0]) : 0 }} />
        {segments.map(({ key, group, band, rows }) => {
          const { label } = list.groups[group];
          return <div className="fm-list-group" key={key}>
            {band && groupBand(list.groups[group], { measure: window_.measure, gap: band.gap })}
            {rows.length > 0 && <ul className={rowsClass} aria-label={label || undefined}>{rows.map(({ index, gap }) =>
              drawRow(items[index].row!, { measure: window_.measure, gap }))}</ul>}
          </div>;
        })}
        <div aria-hidden="true" data-list-end="" style={{ height: window_.after }} />
      </> : list.groups.map(band => {
        const { id, label, rows } = band;
        const collapsed = closedGroups.has(id);
        return <div className="fm-list-group" key={id}>
          {label && groupBand(band)}
          {!collapsed && <ul className={rowsClass} aria-label={label || undefined}>{rows.map(row => drawRow(row))}</ul>}
        </div>;
      })}
      {quick && quickActions && !!quickActions.length && <div className="fm-list-group">
        <h3 className="fm-world-band">{quick.label}</h3>
        {quickActions.map(action => <button type="button" key={action.binding.id} disabled={busy}
          className="fm-list-row-button fm-list-create-result" ref={node => {
            if (node) quickActionButtons.current.set(action.binding.id, node);
            else quickActionButtons.current.delete(action.binding.id);
          }}
          onClick={event => request(action, event.currentTarget)}>{action.binding.label}</button>)}
      </div>}
      {settings && !!settingsMatches.length && <div className="fm-list-group">
        <h3 className="fm-world-band">{settings.label}</h3>
        {settingsMatches.map(item => <button type="button" key={item.label} className="fm-list-row-button fm-list-create-result"
          onClick={() => { props.onCloseSection?.(); props.onOpenSettings?.(!shortcutsEnabled && item.destination === 'Keyboard shortcuts' ? 'Interface' : item.destination); }}>{item.label}</button>)}
      </div>}
      {create && createAction && <button type="button" className="fm-list-row-button fm-list-create-result" disabled={busy}
        onClick={event => setForm({ action: createAction, trigger: event.currentTarget,
          caption: createLabel, defaults: { [create.argument]: query.trim() } })}>
        <Plus size={14} aria-hidden /> {createLabel}
      </button>}
      {supplement && (visibleVariants.length > 0 || currentSupplement?.failed) && <section className="fm-list-supplement">
        <h3>{supplement.label}</h3>
        {currentSupplement?.failed && <p className="fm-world-note" role="status">{supplement.unavailable}</p>}
        <ul>{visibleVariants.map(option => <li key={option.value}><button type="button"
          title={option.excerpt} disabled={busy} onClick={event => setForm({
            action: option.action, trigger: event.currentTarget, variant: option.value, caption: option.caption,
          })}><FileText aria-hidden size={14} /><span>{option.label}</span></button></li>)}</ul>
      </section>}
    </div>
    }
    {shortcuts && <footer className="fm-list-key-hints" data-key-hint="">
      <span><kbd>Enter</kbd> {shortcuts.open}</span><span><kbd>Esc</kbd> {shortcuts.close}</span>
      <span><kbd>↑↓</kbd> {shortcuts.move}</span><span><kbd>Tab</kbd> {shortcuts.filter}</span>
    </footer>}
    {reviewing && reviewing.scope === scopedWorkspace && <ListActionReview review={reviewing.review}
      onClose={() => { setReviewing(undefined); reviewing.pending.trigger.focus(); }}
      onContinue={receipt => {
        const { pending } = reviewing;
        setReviewing(undefined);
        setConfirming({ ...pending, action: { ...pending.action, arguments: { ...pending.action.arguments, receipt } } });
      }} />}
    {confirming && <WorldCommandConfirm
      pending={{ ...confirming, preview: confirming.action.confirmContext ?? confirming.preview,
        action: { label: confirming.action.binding.label } }}
      onClose={() => setConfirming(undefined)} onConfirm={() => void run(confirming)} />}
    {browserTab && <ListBrowser target={browserTab} close={() => setBrowserTab(undefined)} />}
    {form?.action.binding.form && <Form key={form.variant ?? form.action.binding.id} home={home.id} form={form.action.binding.form} defaults={form.defaults}
      boundArguments={form.action.arguments} target={form.action.target}
      label={switchableForm ? start.binding.label : form.action.binding.form.title ?? form.action.binding.label}
      rowFields={form.action.formFields} caption={form.caption}
      variant={switchableForm && variants.length > 0 ? {
        label: supplement.chooseLabel, value: form.variant ?? '',
        options: [{ value: '', label: supplement.defaultLabel }, ...variants],
        onChange: value => {
          const option = variants.find(item => item.value === value);
          setForm({ action: option?.action ?? start, trigger: form.trigger, variant: option?.value, caption: option?.caption });
        },
      } : undefined}
      unavailable={states.unavailable} onClose={closeForm} onSubmit={submitForm} failure={states.actionFailed} />}
    {terminal && <ListTerminal home={home.id} handle={terminal.handle} binding={terminal.binding} title={terminal.title}
      canSplit={Boolean(catalogue?.some(entry => entry.name === 'terminals.split' && entry.support.state === 'supported'))}
      onStopped={() => reload(value => value + 1)}
      dismiss={() => { setTerminal(undefined); terminal.trigger.focus(); }} />}
    {dialog && <dialog.component result={dialog.result} workspaceLocations={workspaceLocations} onDismiss={() => {
      setDialog(undefined);
      if (!inFlight.current) dialog.trigger.focus();
    }} onSubmit={async (args) => {
      if (inFlight.current) return false;
      inFlight.current = true;
      try {
        await finish(dialog.action, await invokeCommand(dialog.command, dialog.action.target, args));
        setDialog(undefined);
        return true;
      } finally {
        inFlight.current = false;
      }
    }} />}
  </section>;
}
