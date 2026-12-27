'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { CaretDown, CaretRight, ChatCircle, Circle, DotsThree, Folder, Funnel, GitBranch, GitMerge, GitPullRequest, LinkSimple, ListChecks, MagnifyingGlass, Plus, PushPin, Warning } from '@phosphor-icons/react';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { CloseButton } from '@elmo/ui/CloseButton';
import { PopupMenu, type PopupMenuItem } from '@elmo/ui/PopupMenu';
import { ariaShortcut, getShortcutState, keyHint, shortcutLabel, shortcutPlatform, shortcutsEnabled, subscribeToShortcuts } from '@elmo/ui/shortcuts';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { SearchField } from '@elmo/ui/SearchField';
import { SectionPageHead } from './SectionPage';
import { TreePicker } from './TreeView';
import type { HomeSectionViewProps } from './HomeSections';
import { ListCommandForm } from './ListCommandForm';
import { humanText, readField, type FormArguments, type ListCommand, type ListEntity } from './list-with-details';
import { boardAge, boardArguments, boardCards, boardColor, boardColumns, boardCommand, boardCreateTargets,
  boardDisclosure, boardMoves, boardPin, type BoardCreate, type BoardDescription, type BoardField, type BoardMark } from './board';
import './board.css';
import './list-with-details.css';
import { commandCatalogue } from './command-catalogue';
import { invokeViewCommand, refusal } from './view-command';

type Entry = ListEntity['ref'];
type Menu = { anchor: HTMLButtonElement; label: string; items: PopupMenuItem[]; choice?: boolean; point?: { x: number; y: number } };
type CreateDialog = { trigger: HTMLButtonElement; key: string; spec: BoardCreate; target: Entry;
  label: string; caption?: string; arguments?: FormArguments };
type Snapshot = { url: string; rows: ListEntity[]; unavailable: boolean };
const emptyRows: ListEntity[] = [];

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

async function invoke(command: string, target: Entry, args: FormArguments, signal?: AbortSignal) {
  const view = await invokeViewCommand(command, target, args, signal);
  if (view === undefined) throw new Error('Unavailable');
  return view;
}

function fieldText(value: unknown, slot: BoardField) {
  const text = humanText(readField(value, slot.field));
  const label = slot.trimPrefix && text?.startsWith(slot.trimPrefix) ? text.slice(slot.trimPrefix.length) : text;
  return label && (slot.prefix ?? '') + label;
}

const reviewLabels = { draft: 'Draft review', open: 'Open review', merged: 'Merged review', closed: 'Closed review' };
const childLabels: Record<string, string> = {
  working: 'Working', blocked: 'Needs approval', waiting: 'Needs an answer', done: 'Done', failed: 'Failed', idle: 'Idle',
};
const markIcons = { comment: ChatCircle, subtasks: ListChecks, links: LinkSimple, warning: Warning };

function CardMark({ mark, card, rows }: { mark: BoardMark; card: ListEntity; rows: ListEntity[] }) {
  const { format, label } = mark;
  const value = readField(card.entity, mark.field);
  if (format === 'badge') {
    const entity = rows.find(row => row.ref.kind === mark.entity && row.ref.id === value)?.entity;
    const title = humanText(readField(entity, mark.title));
    const color = boardColor(readField(entity, mark.color));
    return title ? <span className="fm-board-repo" title={label + ': ' + title}>
      <i aria-hidden style={{ backgroundColor: color }} />{title}
    </span> : null;
  }
  if (format === 'avatar') {
    const owner = humanText(value);
    if (!owner) return null;
    const markerOnly = readField(card.entity, mark.markerOnly) === true;
    const inferred = readField(card.entity, mark.inferred) === true;
    const initials = owner.split(/[\s_.\-/]+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
    return <span className="fm-board-assignee" data-marker-only={markerOnly || undefined} title={label + ': ' + owner}>
      <i aria-hidden>{initials}</i>{!markerOnly && <span>{inferred && '→ '}{owner}</span>}
    </span>;
  }
  if (format === 'warning') return value === true
    ? <span className="fm-board-warning"><Warning aria-hidden />{label}</span> : null;
  if (format === 'age') {
    const age = boardAge(value);
    return age ? <time className="fm-board-age" dateTime={new Date(value as number).toISOString()}>{age}</time> : null;
  }
  if (format === 'review') {
    const state = readField(card.entity, mark.state);
    if (typeof value !== 'number' || typeof state !== 'string' || !Object.hasOwn(reviewLabels, state)) return null;
    const Icon = state === 'merged' ? GitMerge : GitPullRequest;
    const description = reviewLabels[state as keyof typeof reviewLabels] + ' #' + value;
    return <span className="fm-board-review" data-review-state={state} role="img" aria-label={description} title={description}>
      <Icon aria-hidden />#{value}</span>;
  }
  if (format === 'count') {
    const total = readField(card.entity, mark.total);
    if (typeof value !== 'number' || !(typeof total === 'number' ? total > 0 : value > 0)) return null;
    const Icon = markIcons[mark.icon];
    const count = typeof total === 'number' ? value + '/' + total : String(value);
    return <span className={mark.icon === 'warning' ? 'fm-board-diagnostic' : undefined}
      title={label + ': ' + count} aria-label={label + ': ' + count}><Icon aria-hidden />{count}</span>;
  }
  return null;
}

function CardDisclosure({ card, description, expanded, toggle }: {
  card: ListEntity; description: NonNullable<BoardDescription['collection']['disclosure']>;
  expanded: boolean; toggle: () => void;
}) {
  const children = boardDisclosure(card, description);
  if (!children.length) return null;
  return <div className="fm-board-disclosure">
    <button type="button" aria-expanded={expanded} onClick={toggle}>
      <CaretRight aria-hidden />{children.length} {children.length === 1 ? description.singular : description.plural}
    </button>
    {expanded && <ul>{children.map(child => <li key={child.id}>
      <i className="fm-board-state-mark" data-state={child.state} role="img"
        aria-label={childLabels[child.state] ?? childLabels.idle} />
      <span>{child.title}</span>
    </li>)}</ul>}
  </div>;
}

function BoardDetail({ spec, title, status, card, payload, close }: {
  spec: Extract<BoardDescription['open'], { destination: 'detail' }>; title: string; status: string; card: ListEntity;
  payload: { value?: unknown; failed?: string } | undefined; close: () => void;
}) {
  const fields = spec.fields.flatMap(slot => {
    const value = fieldText(card.entity, slot);
    return value ? [{ key: slot.field, label: slot.label, value }] : [];
  });
  return <aside className="fm-board-detail" aria-label={title} onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented) close();
  }}>
    <SurfaceHead icon={null} title={title} onClose={close} />
    <div className="fm-board-detail-body">
      <div className="fm-board-status">{status}</div>
      {!!fields.length && <dl>{fields.map(field => <div key={field.key}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>}
      {!payload ? <p role="status">Loading…</p> : payload.failed ? <p role="alert">{payload.failed}</p>
        : spec.sections.map(block => {
          const value = readField(payload.value, block.path);
          if (typeof value === 'string' && value.trim()) return <section key={block.path}>
            <h3>{block.label}</h3><p>{value}</p>
          </section>;
          if (!Array.isArray(value) || !block.fields) return null;
          const lines = value.map(item => block.fields!.map(slot => fieldText(item, slot)).filter(Boolean)).filter(line => line.length);
          return lines.length > 0 && <section key={block.path}><h3>{block.label}</h3><ul>
            {lines.map((line, index) => <li key={index}><span>{line[0]}</span>{line.slice(1).map((text, offset) => <p key={offset}>{text}</p>)}</li>)}
          </ul></section>;
        })}
    </div>
  </aside>;
}

export function BoardView({ home, page, centerDetail, description: spec, onOpenChat, onActivateWorkspace, onCloseSection,
  refreshSectionTree, windowRows }: HomeSectionViewProps & { description: BoardDescription }) {
  const { header, collection, open, states, move } = spec;
  const [remoteSnapshot, setSnapshot] = useState<Snapshot>();
  const [catalogue, setCatalogue] = useState<ListCommand[]>([]);
  const [scopeChoice, setScopeChoice] = useState('');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [showExtraLane, setShowExtraLane] = useState(false);
  const [laneFolds, setLaneFolds] = useState<Record<string, boolean>>({});
  const [selected, select] = useState('');
  const [expandedCards, setExpandedCards] = useState<ReadonlySet<string>>(() => new Set());
  const [revision, refresh] = useState(0);
  const [menu, setMenu] = useState<Menu>();
  const [create, setCreate] = useState<CreateDialog>();
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [feedback, setFeedback] = useState('');
  const [dragged, setDragged] = useState('');
  const [hovered, setHovered] = useState('');
  const [detail, setDetail] = useState<{ id: string; revision: number; value?: unknown; failed?: string }>();
  const titleButtons = useRef(new Map<string, HTMLButtonElement>());
  const returnFocus = useRef('');
  const search = useRef<HTMLInputElement>(null);

  const local = collection.source === 'window';
  const localRows = useMemo(() => local ? windowRows?.().filter(row => row.ref.home === home.id) ?? [] : [],
    [local, windowRows, home.id]);
  const window = readField(localRows.find(row => row.ref.kind === collection.entity)?.entity, 'window');
  const windowId = typeof window === 'string' && window;
  const kinds = [collection.entity, header.scope?.entity, spec.lanes?.from?.entity, collection.manualOrder?.entity,
    spec.lanes?.create?.entity, ...collection.marks?.flatMap(mark => mark.format === 'badge' ? [mark.entity] : []) ?? []];
  const url = '/api/world?' + new URLSearchParams({
    home: home.id, kind: [...new Set(kinds.filter((kind): kind is string => !!kind))].join(','),
    ...(header.scope?.remote && scopeChoice ? { workspace: scopeChoice } : {}),
    ...(windowId ? { window: windowId } : {}),
  });
  // Keep the window's live layout and attention immediate. Merge the host's scoped card facts by placement.
  const snapshot = useMemo(() => {
    if (!local) return remoteSnapshot;
    const details = new Map(remoteSnapshot?.url === url
      ? remoteSnapshot.rows.map(row => [row.ref.id, row.entity]) : []);
    return { url, unavailable: !windowRows, rows: localRows.map(row => {
      const facts = row.ref.kind === collection.entity && details.get(row.ref.id);
      return facts ? { ...row, entity: { ...facts, ...row.entity } } : row;
    }) };
  }, [collection.entity, local, localRows, remoteSnapshot, url, windowRows]);
  useEffect(() => {
    if (local && !windowId) return;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const store = (rows: ListEntity[], unavailable: boolean) => {
      if (!request.signal.aborted) setSnapshot({ url, rows, unavailable });
    };
    async function load() {
      try {
        if (!local || document.visibilityState === 'visible') {
          const data = await json<{ entities: ListEntity[]; unavailable: { status?: number }[] }>(url, { signal: request.signal });
          if (!local || !data.unavailable.length) store(data.entities.filter(row => row.ref.home === home.id), data.unavailable.length > 0);
        }
      } catch {
        if (!local) store([], true);
      } finally {
        if (local && !request.signal.aborted) timer = setTimeout(load, 3500);
      }
    }
    void load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [home.id, local, revision, url, windowId]);
  useEffect(() => {
    let current = true;
    void commandCatalogue(home).then(commands => { if (current) setCatalogue(commands); }, () => {});
    return () => { current = false; };
  }, [home.id, home.state]);

  const ownerShortcut = header.search.ownerShortcut && !!boardCommand(spec, catalogue, open.command, collection.entity);
  useSyncExternalStore(subscribeToShortcuts, getShortcutState);
  const platform = shortcutPlatform();
  const keyLabel = shortcutsEnabled ? shortcutLabel('worktree.palette', platform) : keyHint(platform === 'darwin' ? '⌘ K' : 'Ctrl K');

  const rows = snapshot?.url === url ? snapshot.rows : emptyRows;
  const choices = rows.filter(row => row.ref.kind === header.scope?.entity);
  const scope = choices.find(row => row.ref.id === scopeChoice)
    ?? (!header.scope?.all ? choices.find(row => header.scope?.initial && readField(row.entity, header.scope.initial) === true) ?? choices[0] : undefined);
  const scopedCards = boardCards(spec, rows).filter(row => !scope || readField(row.entity, header.scope?.field) === scope.ref.id);
  const columns = boardColumns(spec, rows, scope, query, filters, showExtraLane);
  const total = columns.reduce((sum, lane) => sum + lane.cards.length, 0);
  const current = scopedCards.find(card => card.ref.id === selected);
  const currentLane = columns.find(lane => current && lane.cards.includes(current));
  const selectedRef = current?.ref;
  const detailRequest = open.destination === 'detail' && current
    && boardCommand(spec, catalogue, open.command, current.ref.kind, 'read')?.name;
  const detailArgs = useMemo(() => current && boardArguments(open, current), [current, open]);

  useEffect(() => {
    if (!detailRequest || !selectedRef || !detailArgs) return;
    const request = new AbortController();
    const store = (value: { value?: unknown; failed?: string }) => {
      if (!request.signal.aborted) setDetail({ id: selectedRef.id, revision, ...value });
    };
    void invoke(detailRequest, selectedRef, detailArgs, request.signal).then(value => store({ value }), refused => store({ failed: refusal(refused, 'Details are unavailable.') }));
    return () => request.abort();
  }, [detailArgs, detailRequest, revision, selectedRef]);

  useEffect(() => {
    if (!returnFocus.current || !snapshot) return;
    (titleButtons.current.get(returnFocus.current) ?? search.current)?.focus({ preventScroll: true });
    returnFocus.current = '';
  }, [snapshot]);

  async function write(command: string, target: Entry, args: FormArguments) {
    if (writing.current) throw new Error('A board command is running');
    writing.current = true;
    setBusy(true);
    setFeedback('');
    try {
      return await invoke(command, target, args);
    } finally {
      setBusy(false);
      writing.current = false;
    }
  }

  async function runCardAction(card: ListEntity, command: string, args: FormArguments, fromMenu = false) {
    if (writing.current) return;
    if (fromMenu) returnFocus.current = card.ref.id;
    try {
      await write(command, card.ref, args);
      void refreshSectionTree?.();
    } catch (refused) {
      setFeedback(refusal(refused, states.failed));
    } finally {
      refresh(value => value + 1);
    }
  }

  async function openCard(card: ListEntity) {
    const command = boardCommand(spec, catalogue, open.command, card.ref.kind, open.destination === 'detail' ? 'read' : undefined);
    const args = boardArguments(open, card);
    if (!command || !args || writing.current) return;
    if (open.destination === 'detail') {
      select(card.ref.id);
      return;
    }
    try {
      const value = await write(command.name, card.ref, args);
      if (open.destination === 'workspace') {
        onActivateWorkspace(card.ref.id);
        void refreshSectionTree?.();
        const chat = readField(value, open.resultChat);
        if (typeof chat === 'string') onOpenChat(chat);
      }
      onCloseSection?.();
    } catch (refused) {
      setFeedback(refusal(refused, states.failed));
    }
  }

  function closeDetail() {
    select('');
    titleButtons.current.get(selected)?.focus({ preventScroll: true });
  }

  function picker(anchor: HTMLButtonElement, label: string, value: string, options: { value: string; label: string }[],
    change: (value: string) => void) {
    setMenu({ anchor, label, choice: true, items: options.map(option => ({
      key: option.value, label: option.label, checked: option.value === value, action: () => {
        change(option.value);
        anchor.focus({ preventScroll: true });
      },
    })) });
  }

  function cardMenu(anchor: HTMLButtonElement, card: ListEntity, point?: Menu['point']) {
    const items = boardMoves(spec, columns, card, catalogue).map(lane => ({
      label: lane.label, key: lane.id, action: () => { if (move) void runCardAction(card, move.command, lane.arguments, true); },
    }));
    const pin = boardPin(spec, card, catalogue);
    if (pin) items.push({ label: pin.label, key: 'pin', action: () => { void runCardAction(card, pin.command, pin.arguments, true); } });
    if (items.length) setMenu({ anchor, label: move?.label ?? pin?.label ?? '', items, point });
  }

  const optionRows = (field: string, all: string) => [{ value: '', label: all }, ...[...new Set(scopedCards.flatMap(card => {
    const value = readField(card.entity, field);
    const label = humanText(value);
    return typeof value === 'string' && label ? [value] : [];
  }))].sort((a, b) => a.localeCompare(b)).map(value => ({ value, label: value }))];
  const optionalLane = spec.lanes?.optional ?? spec.lanes?.archived;
  const filterOptions = header.filters ?? [];
  const activeFilters = filterOptions.some(filter => !!filters[filter.field]) || showExtraLane;
  const openCreate = header.create && scope && boardCommand(spec, catalogue, header.create.command, scope.ref.kind, 'write')
    ? header.create : undefined;
  const laneCreate = spec.lanes?.create;
  const createTargets = boardCreateTargets(spec, rows, scope, catalogue);
  const pin = spec.pin && boardCommand(spec, catalogue, spec.pin.command, collection.entity, 'write') ? spec.pin : undefined;
  const draggedCard = dragged && scopedCards.find(card => card.ref.id === dragged);
  const targets = draggedCard ? boardMoves(spec, columns, draggedCard, catalogue) : [];

  const pinAction = draggedCard ? boardPin(spec, draggedCard, catalogue) : undefined;

  function createInLane(trigger: HTMLButtonElement, lane: { id: string; label: string }) {
    if (!laneCreate) return;
    const label = laneCreate.label.replace('{lane}', lane.label);
    const begin = (target: ListEntity) => setCreate({ trigger, spec: laneCreate, label, target: target.ref,
      caption: humanText(readField(target.entity, laneCreate.title)), key: crypto.randomUUID(),
      arguments: { ...laneCreate.arguments, [laneCreate.laneArgument]: lane.id } });
    if (createTargets.length === 1) {
      begin(createTargets[0]);
    } else {
      const items = createTargets.flatMap(target => {
        const text = humanText(readField(target.entity, laneCreate.title));
        return text ? [{ key: target.ref.id, label: text, action: () => begin(target) }] : [];
      });
      setMenu({ anchor: trigger, label: laneCreate.targetLabel, items });
    }
  }

  const searchField = <label className="fm-board-search"><MagnifyingGlass aria-hidden />
    <input type="search" ref={search} value={query} aria-label={header.search.label} placeholder={header.search.label}
      data-fire-search-shortcut={ownerShortcut || undefined}
      aria-keyshortcuts={ownerShortcut ? ariaShortcut('worktree.palette', platform) : undefined}
      onChange={event => setQuery(event.target.value)} />
    {ownerShortcut && keyLabel && !query && <kbd className="fm-board-shortcut" data-key-hint="" aria-hidden>{keyLabel}</kbd>}
  </label>;

  const roster = spec.layout === 'roster';
  const listedTotal = roster
    ? scopedCards.filter(card => showExtraLane || readField(card.entity, collection.status) !== optionalLane?.id).length
    : total;
  const heading = <><h2>{header.title}</h2>{header.count && <span className="fm-board-count">
    {roster ? `${listedTotal} total` : total}</span>}</>;
  const ControlsContainer = roster ? 'div' : 'header';
  const closeButton = onCloseSection && <CloseButton small onClose={onCloseSection} />;
  // As a page: Settings' head and pickers, the board's own lanes under them.
  const pageHeader = page && <>
    <SectionPageHead title={header.title} count={header.count ? (roster ? `${listedTotal} total` : String(total)) : undefined} onClose={onCloseSection} />
    <div className="fm-section-page-tools">
      {filterOptions.map(filter => <TreePicker key={filter.field} label={filter.label} value={filters[filter.field] ?? ''}
        choices={optionRows(filter.field, filter.all)} onChange={value => setFilters({ ...filters, [filter.field]: value })} />)}
      {optionalLane && <button type="button" className="fm-overlay-control" aria-pressed={showExtraLane}
        onClick={() => setShowExtraLane(!showExtraLane)}>{optionalLane.label}</button>}
      <SearchField label={header.search.label} value={query} change={setQuery} ref={search} data-fire-search-shortcut={ownerShortcut || undefined}
        aria-keyshortcuts={ownerShortcut ? ariaShortcut('worktree.palette', platform) : undefined} />
    </div>
  </>;
  const view = <section className="fm-board" aria-label={header.title} data-page={page || undefined} data-board-layout={spec.layout}>
    {pageHeader || <>{roster && <header className="fm-board-header">{heading}<span className="fm-board-spacer" />{closeButton}</header>}
    <ControlsContainer className={roster ? 'fm-board-header fm-board-toolbar' : 'fm-board-header'}>
      {!roster && heading}
      {header.search.first && searchField}
      {header.scope && choices.length > 0 && <button type="button" className="fm-picker-trigger fm-board-picker"
        aria-haspopup="menu" aria-expanded={menu?.label === header.scope.label} aria-label={header.scope.label}
        onClick={event => {
          const config = header.scope!;
          picker(event.currentTarget, config.label, scope?.ref.id ?? '', [
            ...(config.all ? [{ value: '', label: config.all }] : []),
            ...choices.flatMap(row => {
              const label = humanText(readField(row.entity, config.title));
              return label ? [{ value: row.ref.id, label }] : [];
            }),
          ], value => { setScopeChoice(value); setFilters({}); setLaneFolds({}); select(''); setFeedback(''); });
        }}>
        {humanText(readField(scope?.entity, header.scope.title)) ?? header.scope.all}<CaretDown aria-hidden />
      </button>}
      {header.filterLabel && (filterOptions.length > 0 || optionalLane) && <button type="button" className={header.filterText ? 'fm-picker-trigger fm-board-filter' : 'fm-ws-action'}
        aria-label={header.filterLabel} aria-haspopup="menu" aria-expanded={menu?.label === header.filterLabel} data-active={activeFilters}
        onClick={event => {
          const anchor = event.currentTarget;
          const items: PopupMenuItem[] = filterOptions.map(filter => ({
            label: filters[filter.field] || filter.all, key: filter.field, action: () => picker(anchor, filter.label,
              filters[filter.field] ?? '', optionRows(filter.field, filter.all), value => setFilters({ ...filters, [filter.field]: value })),
          }));
          if (optionalLane) items.push({ label: optionalLane.label, checked: showExtraLane, action: () => {
            setShowExtraLane(!showExtraLane);
            anchor.focus({ preventScroll: true });
          } });
          setMenu({ anchor, label: header.filterLabel!, items });
        }}><Funnel aria-hidden />{header.filterText && <>{header.filterText}<CaretDown aria-hidden /></>}</button>}
      {!header.search.first && searchField}
      {!roster && <span className="fm-board-spacer" />}
      {openCreate && scope && <button type="button" className="fm-board-new" disabled={busy}
        onClick={event => setCreate({ trigger: event.currentTarget, key: crypto.randomUUID(),
          spec: openCreate, label: openCreate.label, target: scope.ref })}><Plus aria-hidden />{openCreate.label}</button>}
      {!roster && closeButton}
    </ControlsContainer></>}
    {feedback && <p className="fm-board-note" role="alert">{feedback}</p>}
    {snapshot?.url !== url ? <p className="fm-board-note" role="status">Loading…</p> : <>
      {snapshot.unavailable && <p className="fm-board-note" role="status">{states.unavailable}</p>}
      {total === 0 && !snapshot.unavailable && <p className="fm-board-note" role="status">
        {query.trim() || activeFilters ? states.noMatches : states.empty}
      </p>}
      {pin && <div className="fm-board-pin-strip" data-drop={!!pinAction?.set && hovered === pin.field || undefined}
        onDragOver={event => {
          if (!pinAction?.set) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setHovered(pin.field);
        }} onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered('');
        }} onDrop={event => {
          if (!draggedCard || !pinAction?.set) return;
          event.preventDefault();
          setDragged('');
          setHovered('');
          void runCardAction(draggedCard, pinAction.command, pinAction.arguments);
        }}>
        <PushPin aria-hidden /><strong>{pin.title}</strong><span>{pin.hint}</span>
      </div>}
      <div className="fm-board-main">
        <div className="fm-board-lanes" data-flat={!spec.lanes || undefined} data-foldable={spec.lanes?.collapseEmpty || undefined}>
          {columns.map(lane => {
            const destination = targets.find(target => target.id === lane.id);
            const foldable = spec.lanes?.collapseEmpty === true;
            const folded = foldable && (laneFolds[lane.id] ?? (total > 0 && lane.cards.length === 0));
            const label = <><Circle aria-hidden weight="fill" /><span>{lane.label}</span>
              <span className="fm-board-count">{lane.cards.length}</span></>;
            return <section key={lane.id} className="fm-board-lane" aria-label={lane.label}
              style={lane.dot ? { '--fm-board-tone': lane.dot } as CSSProperties : undefined}
              data-folded={folded || undefined} data-drop={!!destination && hovered === lane.id || undefined}
              onDragOver={event => {
                if (!destination) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setHovered(lane.id);
              }} onDragLeave={event => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered('');
              }} onDrop={event => {
                if (!destination || !draggedCard || !move) return;
                event.preventDefault();
                setDragged('');
                setHovered('');
                void runCardAction(draggedCard, move.command, destination.arguments);
              }}>
              {spec.lanes && <h3>{foldable ? <button type="button" aria-expanded={!folded} aria-label={lane.label}
                onClick={() => setLaneFolds({ ...laneFolds, [lane.id]: !folded })}>{label}</button> : label}
                {laneCreate && createTargets.length > 0 && <button type="button" className="fm-ws-action fm-board-lane-add"
                  disabled={busy} aria-label={laneCreate.label.replace('{lane}', lane.label)}
                  aria-haspopup={createTargets.length > 1 ? 'menu' : 'dialog'}
                  onClick={event => createInLane(event.currentTarget, lane)}><Plus aria-hidden /></button>}</h3>}
              <ul className="fm-board-cards" hidden={folded}>
                {lane.cards.map(card => {
                  const id = card.ref.id;
                  const title = humanText(readField(card.entity, collection.title)) ?? 'Untitled';
                  const moves = boardMoves(spec, columns, card, catalogue);
                  const pinControl = boardPin(spec, card, catalogue);
                  const actionable = moves.length > 0 || !!pinControl;
                  const owner = collection.owner && fieldText(card.entity, collection.owner);
                  const excerpt = collection.excerpt && humanText(readField(card.entity, collection.excerpt));
                  const canOpen = !!boardCommand(spec, catalogue, open.command, card.ref.kind);
                  const glyph = collection.glyph && humanText(readField(card.entity, collection.glyph));
                  const callout = collection.callout && humanText(readField(card.entity, collection.callout));
                  const state = collection.stateMark && humanText(readField(card.entity, collection.stateMark));
                  const unseen = collection.attention && readField(card.entity, collection.attention) === true;
                  const excerpts = collection.excerpts?.flatMap(slot => {
                    const text = humanText(readField(card.entity, slot.field)) ?? humanText(readField(card.entity, slot.fallback));
                    const label = slot.label ?? humanText(readField(card.entity, slot.labelField));
                    return text ? [{ ...slot, text, label }] : [];
                  });
                  const meta = <span className="fm-board-card-meta">
                    {!collection.disclosure && collection.marks?.map(mark => <CardMark key={mark.field} mark={mark} card={card} rows={rows} />)}
                    {!collection.disclosure && owner && <span>{owner}</span>}
                    {collection.meta?.map((slot, index) => {
                      const text = fieldText(card.entity, slot);
                      const Icon = slot.icon && { branch: GitBranch, folder: Folder }[slot.icon];
                      return text && <span key={index}>{Icon && <Icon aria-hidden />}{text}</span>;
                    })}
                    {collection.disclosure && collection.marks?.map(mark => <CardMark key={mark.field} mark={mark} card={card} rows={rows} />)}
                    {!spec.lanes && <span>{humanText(readField(card.entity, collection.status))}</span>}
                  </span>;
                  return <li className="fm-board-card" data-unseen={unseen || undefined} data-selected={id === selected || undefined} data-lane={roster ? lane.id : undefined} data-card-state={state ?? undefined} key={id} draggable={!busy && (moves.length > 0 || pinControl?.set === true)}
                    onDragStart={event => {
                      event.dataTransfer.setData('text/plain', title);
                      event.dataTransfer.effectAllowed = 'move';
                      setDragged(id);
                    }} onDragEnd={() => { setDragged(''); setHovered(''); }}
                    {...FINGER_HOLD} onContextMenu={event => {
                      if (busy) return;
                      const button = titleButtons.current.get(id);
                      if (!button || !actionable) return;
                      event.preventDefault();
                      cardMenu(button, card, { x: event.clientX, y: event.clientY });
                    }}>
                    <button ref={element => {
                      if (element) titleButtons.current.set(id, element); else titleButtons.current.delete(id);
                    }} type="button" className="fm-board-card-main" disabled={!canOpen} aria-label={title}
                      data-surface-human-only={open.destination === 'surface' ? '' : undefined}
                      aria-current={id === selected || undefined} onClick={() => void openCard(card)}>
                      <span className="fm-board-title">{glyph && <AgentIcon agent={glyph} />}
                        {unseen && !roster && <i className="fm-board-unread" aria-label="Unread" />}{roster ? <span>{title}</span> : title}
                        {state && !callout && <i className="fm-board-state-mark" aria-hidden />}
                        {pin && readField(card.entity, pin.field) === true && <PushPin className="fm-board-pinned" aria-label={pin.title} />}</span>
                      {excerpts?.length ? <span className="fm-board-excerpts">{excerpts.map(line =>
                        <span key={line.field} className="fm-board-excerpt" data-lines={line.lines}>
                          {line.label && <strong>{line.label} </strong>}{line.text}
                        </span>)}</span> : excerpt && <span className="fm-board-excerpt">{excerpt}</span>}
                      {callout && <span className="fm-board-callout"><Warning aria-hidden />{callout}</span>}
                      {!collection.disclosure && meta}
                    </button>
                    {collection.disclosure && <>
                      <CardDisclosure card={card} description={collection.disclosure}
                        expanded={expandedCards.has(id)} toggle={() => setExpandedCards(previous => {
                          const next = new Set(previous);
                          if (!next.delete(id)) next.add(id);
                          return next;
                        })} />
                      {meta}
                    </>}
                    {actionable && <button type="button" className="fm-ws-action fm-board-more" disabled={busy}
                      aria-label={(move?.label ?? pinControl?.label) + ': ' + title} aria-haspopup="menu" onClick={event =>
                        cardMenu(event.currentTarget, card, { x: event.currentTarget.getBoundingClientRect().left,
                          y: event.currentTarget.getBoundingClientRect().bottom })}><DotsThree weight="bold" aria-hidden /></button>}
                  </li>;
                })}
                {!lane.cards.length && <li className="fm-board-empty">{states.emptyLane}</li>}
              </ul>
            </section>;
          })}
        </div>
        {current && open.destination === 'detail' && <BoardDetail spec={open}
          title={humanText(readField(current.entity, collection.title)) ?? 'Untitled'} status={currentLane?.label ?? ''}
          card={current} payload={detail?.id === current.ref.id && detail?.revision === revision ? detail : undefined}
          close={closeDetail} />}
      </div>
    </>}
    {menu && <PopupMenu anchor={menu.anchor} label={menu.label} singleChoice={menu.choice} items={menu.items}
      point={menu.point ?? { x: menu.anchor.getBoundingClientRect().left, y: menu.anchor.getBoundingClientRect().bottom }}
      close={() => setMenu(undefined)} />}
    {create && <ListCommandForm home={home.id} form={create.spec.form} label={create.label} caption={create.caption}
      unavailable={states.unavailable} failure={states.failed}
      onClose={() => { setCreate(undefined); create.trigger.focus({ preventScroll: true }); }}
      onSubmit={async args => {
        const keyArg = create.spec.keyArgument;
        const value = await write(create.spec.command, create.target, {
          ...args, ...create.arguments, ...(keyArg ? { [keyArg]: create.key } : {}),
        });
        setCreate(undefined);
        if (create.arguments) void refreshSectionTree?.();
        const id = readField(value, create.spec.resultId ?? 'id');
        if (typeof id === 'string') {
          select(id);
          returnFocus.current = id;
        }
        setQuery('');
        setFilters({});
        refresh(previous => previous + 1);
      }} />}
  </section>;

  return centerDetail ? createPortal(view, centerDetail) : view;
}
