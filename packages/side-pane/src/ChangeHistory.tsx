'use client';

import { ArrowClockwise, ArrowSquareOut, ArrowUpRight, CaretRight, DotsThree, FileText, Question, X } from '@phosphor-icons/react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { edgeTap, type EdgeTap } from '@elmo/ui/edge-tap';
import { FINGER_HOLD, fingerEdge } from '@elmo/ui/finger-hold';
import { useFrameLatest } from '@elmo/ui/frame-latest';
import { DiffView } from '@/shared/transcript-widgets/DiffView';
import { normalizeTextDiff, type NormalizedDiff } from '@/shared/transcript-widgets/diff';
import { useDismiss } from '@elmo/ui/dismiss';
import { keepMenuWhole } from '@elmo/ui/menu-whole';
import { useReadingPreferences } from '@elmo/ui/reading-preferences';
import { Tooltip } from '@elmo/ui/Tooltip';
import { commitFiles, historyRefRoles, historyRevisionMark, historyRows, layoutHistory } from './change-history';
import { bindChangeAction, changesJson, invokeChange, matchesChangePredicates,
  type BoundChangeAction, type ChangeSlot, type ChangesDescription, type HistoryDescription } from './changes-and-diff';
import { readField, type ListEntity } from './list-with-details';
import { CopyableTextMark } from './CopyableTextMark';

type Commit = ReturnType<typeof historyRows>[number];
type CommitFile = ReturnType<typeof commitFiles>[number];
type Layout = ReturnType<typeof layoutHistory>[number];
type Palette = NonNullable<HistoryDescription['graph']['colors']>['palette'];
type Describe = (slot: ChangeSlot, context?: Partial<Parameters<typeof bindChangeAction>[3]>) => BoundChangeAction[];
type RequestAction = (binding: BoundChangeAction, trigger: HTMLButtonElement, title?: string) => void;
type Statuses = ChangesDescription['collections'][0]['row']['statuses'];
type Detail = { subject: string; bindings: { path: string; command: BoundChangeAction }[]; all: boolean; fromGraph: boolean };
type GraphSnapshot = { source: unknown; commits: Commit[]; count: number };

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' });
const minimumHeight = 96;
const maximumHeight = 520;
const fitHistoryHeight = (height: number) => Math.max(minimumHeight, Math.min(maximumHeight, height));
const rowHeight = 28;
const laneWidth = 12;
const x = (lane: number) => (lane + 0.5) * laneWidth;

function laneStyle(palette: Palette | undefined, color: string): CSSProperties | undefined {
  const shades = palette?.[color];
  return shades && { '--fm-lane-light': shades[0], '--fm-lane-dark': shades[1] } as CSSProperties;
}

function GraphMark({ layout, head, palette }: { layout: Layout; head: boolean; palette?: Palette }) {
  const middle = rowHeight / 2;
  const width = layout.width * laneWidth;
  const lane = (color: string) => ({ 'data-lane': color, style: laneStyle(palette, color) });
  return <svg className="fm-history-mark" width={width} height={rowHeight} viewBox={`0 0 ${width} ${rowHeight}`} aria-hidden>
    {layout.up.map(({ from, to, color }) => <path key={from} {...lane(color)}
      d={`M${x(from)} 0 C${x(from)} ${middle / 2} ${x(to)} ${middle / 2} ${x(to)} ${middle}`} />)}
    {layout.down.map(({ from, to, color }, index) => <path key={index} {...lane(color)}
      d={`M${x(from)} ${middle} C${x(from)} ${middle * 1.5} ${x(to)} ${middle * 1.5} ${x(to)} ${rowHeight}`} />)}
    <circle {...lane(layout.color)} cx={x(layout.lane)} cy={middle} r={head ? 5 : 3} data-head={head || undefined} />
    {head && <circle className="fm-history-head-hole" cx={x(layout.lane)} cy={middle} r={1.5} />}
  </svg>;
}

function Refs({ references, compact }: { references: Commit['references']; compact?: boolean }) {
  const localNames = new Set(references.filter(ref => ref.id.startsWith('refs/heads/')).map(ref => ref.name));
  const visible = compact ? references.filter(ref => !ref.id.startsWith('refs/remotes/')
    || !localNames.has(ref.name.slice(ref.name.indexOf('/') + 1))) : references;
  const shown = visible.slice(0, 2);
  const remaining = visible.slice(2);
  return <span className="fm-history-refs">
    {shown.map(ref => <span title={ref.name} key={ref.id}>{ref.name}</span>)}
    {!!remaining.length && <span title={remaining.map(ref => ref.name).join(', ')}>+{remaining.length}</span>}
  </span>;
}

function CommitDetails({ spec, commit, statuses, compare, open, revisions }: {
  spec: HistoryDescription; commit: Commit; statuses: Statuses; compare?: BoundChangeAction;
  open: (files: CommitFile[], comparison: unknown, trigger: HTMLButtonElement, all: boolean) => void;
  revisions?: ReactNode;
}) {
  const [answer, setAnswer] = useState<{ comparison?: unknown }>();
  const request = compare && JSON.stringify(compare);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void invokeChange(JSON.parse(request), controller.signal)
      .then(comparison => { if (!controller.signal.aborted) setAnswer({ comparison }); })
      .catch(() => { if (!controller.signal.aborted) setAnswer({}); });
    return () => controller.abort();
  }, [request]);
  const files = commitFiles(spec, answer?.comparison);
  return <>
    <div className="fm-history-meta">{commit.author}{!!commit.author && commit.time !== undefined && ' · '}
      {commit.time !== undefined && <time dateTime={new Date(commit.time).toISOString()}>{date.format(commit.time)}</time>}
    </div>
    {revisions}
    {!compare || (answer && !answer.comparison) ? <p className="fm-world-note" role="status">{spec.filesUnavailable}</p>
      : !answer ? <div className="fm-history-pending" aria-busy /> : !files.length
        ? <p className="fm-world-note" role="status">{spec.emptyFiles}</p>
        : <>
          <ul className="fm-history-files">
            {files.map(file => {
              const slash = file.path.lastIndexOf('/');
              const status = file.status && Object.hasOwn(statuses, file.status) ? statuses[file.status] : undefined;
              return <li key={file.path}><button type="button" className="fm-changes-row"
                title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path} aria-label={file.path}
                aria-description={status?.label} onClick={event => open([file], answer.comparison, event.currentTarget, false)}>
                <FileText aria-hidden data-tone={status?.tone} />
                <span className="fm-changes-name">{file.path.slice(slash + 1)}</span>
                {slash >= 0 && <small className="fm-changes-directory">{file.path.slice(0, slash)}</small>}
                <span className="fm-changes-stats">
                  {!!file.added && <span data-tone="add">+{file.added}</span>}
                  {!!file.removed && <span data-tone="remove">−{file.removed}</span>}
                  {status && <strong data-tone={status.tone} aria-label={status.label}>{status.mark}</strong>}
                </span>
              </button></li>;
            })}
          </ul>
          <button type="button" className="fm-history-all" onClick={event => open(files, answer.comparison, event.currentTarget, true)}>
            <ArrowUpRight aria-hidden />{spec.allChanges}
          </button>
        </>}
  </>;
}

function HistoryPatches({ detail, spec, loading, noDiff }: {
  detail: Detail; spec: HistoryDescription; loading: string; noDiff: string;
}) {
  const [patches, setPatches] = useState<Record<string, NormalizedDiff | null>>({});
  const { diffFileTree } = useReadingPreferences();
  const articles = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    const controller = new AbortController();
    let next = 0;
    async function readFiles() {
      while (!controller.signal.aborted && next < detail.bindings.length) {
        const { path, command } = detail.bindings[next++];
        let content: NormalizedDiff | undefined;
        try {
          const result = await invokeChange(command, controller.signal);
          const before = readField(result, spec.diff.before);
          const after = readField(result, spec.diff.after);
          if (typeof before === 'string' && typeof after === 'string' && matchesChangePredicates(spec.diff.when, { result })) {
            content = normalizeTextDiff(path, before, after);
          }
        } catch {
          // A failed or non-text file still has a place in the combined view.
        }
        if (!controller.signal.aborted) setPatches(previous => ({ ...previous, [path]: content ?? null }));
      }
    }
    for (let i = 0; i < Math.min(4, detail.bindings.length); i++) void readFiles();
    return () => controller.abort();
  }, [detail, spec.diff]);
  return <div className="fm-history-combined">
    {detail.all && detail.bindings.length > 1 && diffFileTree && <nav className="fm-history-file-navigation" aria-label="Diff files">
      <ul>{detail.bindings.map(({ path }) => <li key={path}>
        <button type="button" className="fm-changes-row" title={path} aria-label={path} onClick={() => {
          const article = articles.current.get(path);
          article?.focus({ preventScroll: true });
          article?.scrollIntoView({ block: 'start' });
        }}><FileText aria-hidden /><span className="fm-changes-name">{path}</span></button>
      </li>)}</ul>
    </nav>}
    <div className="fm-changes-diff-body fm-history-patches">
      {detail.bindings.map(({ path }) => {
        const patch = Object.hasOwn(patches, path) ? patches[path] : undefined;
        return <article key={path} tabIndex={detail.all ? -1 : undefined} ref={node => {
          if (node) articles.current.set(path, node);
          else articles.current.delete(path);
        }}>
          {detail.all && <h4>{path}</h4>}
          {patch ? <DiffView path={path} diff={patch} />
            : <p className="fm-world-note" role="status">{patch === null ? noDiff : loading}</p>}
        </article>;
      })}
    </div>
  </div>;
}

function HistoryLink({ binding }: { binding: BoundChangeAction }) {
  const [url, setUrl] = useState<string>();
  const command = JSON.stringify(binding);
  useEffect(() => {
    const controller = new AbortController();
    const current: BoundChangeAction = JSON.parse(command);
    void invokeChange(current, controller.signal).then(result => {
      const address = current.action.link ? readField(result, current.action.link) : result;
      if (controller.signal.aborted || typeof address !== 'string') return;
      const parsed = new URL(address);
      if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) setUrl(parsed.href);
    }).catch(() => {});
    return () => controller.abort();
  }, [command]);
  return url && <a className="fm-overlay-item" href={url} target="_blank" rel="noreferrer">{binding.action.label}</a>;
}

function HistoryGraph({ spec, graph, selected, select, details, footer, describe, busy, request, compare, draft }: {
  spec: HistoryDescription; graph: GraphSnapshot; selected?: string; select: (id: string) => void;
  details: (commit: Commit, revisions?: ReactNode) => ReactNode;
  footer: ReactNode; describe: Describe; busy: boolean; request: RequestAction;
  compare: (commit: Commit, trigger: HTMLButtonElement) => void;
  draft?: (text: string) => void;
}) {
  const { source, commits } = graph;
  const layouts = useMemo(() => layoutHistory(commits, historyRefRoles(spec, source)), [commits, spec, source]);
  const commit = commits.find(item => item.id === selected) ?? commits[0];
  const [menu, setMenu] = useState<{ id: string; trigger: HTMLButtonElement }>();
  const [editing, setEditing] = useState<{ id: string; action: BoundChangeAction; trigger: HTMLButtonElement }>();
  const [input, setInput] = useState('');
  const menuRoot = useRef<HTMLDivElement>(null);
  useDismiss(!!menu, how => {
    setMenu(undefined);
    if (how === 'escape') menu?.trigger.focus();
  }, [menuRoot]);
  // The menu hangs under its row inside the panel: near the panel's end its last lines were cut.
  const popover = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (menu && popover.current) keepMenuWhole(popover.current); }, [menu]);

  function choose(item: Commit, binding: BoundChangeAction, trigger: HTMLButtonElement) {
    setMenu(undefined);
    if (binding.action.input) {
      setInput('');
      setEditing({ id: item.id, action: binding, trigger });
    } else {
      request(binding, trigger, item.subject);
    }
  }

  const format = spec.graph.revisions;
  const revision = commit && format && historyRevisionMark(commit.id, format);
  const parents = commit && format ? commit.parents.flatMap(id => historyRevisionMark(id, format) ?? []) : [];
  const revisions = format && revision && <div className="fm-history-revisions">
    <div className="fm-history-revision-main"><CopyableTextMark mark={revision} label={format.copyLabel} /></div>
    {!!parents.length && <div className="fm-history-parents" role="group" aria-label={format.parentsLabel}>
      <span aria-hidden>{format.parentsLabel}</span>
      {parents.map(parent => <CopyableTextMark key={parent.value} mark={parent} label={format.copyParentLabel} />)}
    </div>}
  </div>;
  const pendingInput = editing?.id === commit?.id ? editing?.action.action.input : undefined;
  return <div className="fm-history-graph">
    <div className="fm-history-graph-list">
      <div className="fm-history-graph-columns"><span>Branch / Tag</span><span>Graph</span><span>Message</span><span>Author</span><span>Date</span></div>
      {commits.map((item, index) => {
        const actions = describe('history-action', { commit: item.data });
        const links = describe('history-link', { commit: item.data });
        const canCompare = spec.graph.compareLabel && describe('history-commit', { commit: item.data }).some(
          binding => binding.action.id === spec.files.action);
        const showMenu = actions.length > 0 || links.length > 0 || canCompare || (draft && spec.graph.draft);
        const open = menu?.id === item.id;
        const mark = format && historyRevisionMark(item.id, format);
        return <div key={item.id} className="fm-history-graph-row">
          <button type="button" className="fm-history-graph-columns"
            aria-pressed={commit?.id === item.id} onClick={() => select(item.id)}
            {...FINGER_HOLD} onContextMenu={event => {
              if (!showMenu) return;
              event.preventDefault();
              select(item.id);
              setMenu({ id: item.id, trigger: event.currentTarget });
            }}>
            <Refs references={item.references} />
            <GraphMark layout={layouts[index]} head={item.id === readField(source, spec.head)} palette={spec.graph.colors?.palette} />
            <span title={item.message || item.subject}>{item.subject}</span><span>{item.author}</span>
            <span>{item.time !== undefined && date.format(item.time)}</span>
          </button>
          {showMenu && <div className="fm-changes-menu" ref={open ? menuRoot : undefined}>
            <button type="button" className="fm-ws-action fm-history-graph-overflow" aria-label={`Actions for ${item.subject}`}
              aria-expanded={open} disabled={busy} onClick={event => {
                select(item.id);
                setMenu(open ? undefined : { id: item.id, trigger: event.currentTarget });
              }}><DotsThree aria-hidden /></button>
            {open && <div className="fm-changes-popover" role="group" aria-label="Commit actions" ref={popover}>
              {actions.map(binding => <button key={binding.action.id} type="button" className="fm-overlay-item"
                disabled={busy || !binding.enabled} data-danger={binding.confirm || undefined}
                onClick={() => choose(item, binding, menu.trigger)}>{binding.action.label}</button>)}
              {canCompare && <button type="button" className="fm-overlay-item" disabled={busy} onClick={() => {
                setMenu(undefined);
                compare(item, menu.trigger);
              }}>{spec.graph.compareLabel}</button>}
              {format && mark && <button type="button" className="fm-overlay-item" onClick={() => {
                void navigator.clipboard.writeText(mark.value).catch(() => {});
                setMenu(undefined);
                menu.trigger.focus();
              }}>{format.copyLabel}</button>}
              {item.message && spec.graph.copyMessageLabel && <button type="button" className="fm-overlay-item" onClick={() => {
                void navigator.clipboard.writeText(item.message ?? '').catch(() => {});
                setMenu(undefined);
                menu.trigger.focus();
              }}>{spec.graph.copyMessageLabel}</button>}
              {links.map(binding => <HistoryLink key={binding.action.id} binding={binding} />)}
              {draft && spec.graph.draft && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(item.id)
                && <button type="button" className="fm-overlay-item" onClick={() => {
                  setMenu(undefined);
                  draft(spec.graph.draft!.prompt.replaceAll('{revision}', item.id));
                }}>{spec.graph.draft.label}</button>}
            </div>}
          </div>}
        </div>;
      })}
      {!commits.length && <p className="fm-world-note" role="status">{spec.empty}</p>}
      {footer}
    </div>
    {commit && <aside className="fm-history-graph-details">
      <h4>{commit.subject}</h4>
      {commit.message && commit.message !== commit.subject && <p>{commit.message.startsWith(commit.subject)
        ? commit.message.slice(commit.subject.length).trimStart() : commit.message}</p>}
      {pendingInput && editing && <form className="fm-history-action-form" onSubmit={event => {
        event.preventDefault();
        const binding = describe('history-action', { commit: commit.data, input: { [pendingInput.id]: input.trim() } })
          .find(candidate => candidate.action.id === editing.action.action.id);
        if (!input.trim() || !binding?.enabled) return;
        setEditing(undefined);
        request(binding, editing.trigger, commit.subject);
      }} onKeyDown={event => {
        if (event.key === 'Escape') {
          setEditing(undefined);
          editing.trigger.focus();
        }
      }}>
        <label>{pendingInput.label}<input autoFocus aria-label={pendingInput.label} maxLength={255}
          value={input} onChange={event => setInput(event.currentTarget.value)} /></label>
        <button type="submit" className="fm-history-all" disabled={busy || !input.trim()}>{editing.action.action.label}</button>
        <button type="button" className="fm-history-all" onClick={() => {
          setEditing(undefined);
          editing.trigger.focus();
        }}>Cancel</button>
      </form>}
      {details(commit, revisions)}
    </aside>}
  </div>;
}

export function ChangeHistory({ spec, home, workspace, describe, statuses, mutation, centerDetail, detailActive,
  openDetail, diffLoading, noDiff, historyVersion, request, busy, prepareDraft }: {
  spec: HistoryDescription; home: string; workspace: string; describe: Describe; statuses: Statuses;
  mutation: number; centerDetail?: HTMLElement | null; detailActive: boolean; openDetail: () => void;
  diffLoading: string; noDiff: string; historyVersion: string; request: RequestAction; busy: boolean;
  prepareDraft?: (text: string) => Promise<boolean>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [revision, refresh] = useState(0);
  const [history, setHistory] = useState<unknown>();
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [showRefs, setShowRefs] = useState(false);
  const [height, setHeight] = useState(256);
  const [detail, setDetail] = useState<Detail>();
  const [graphOpen, setGraphOpen] = useState(false);
  const [graphCommit, selectGraphCommit] = useState<string>();
  const [graphRevision, refreshGraph] = useState(0);
  const [graphPage, setGraphPage] = useState<{ skip: number; token: string }>();
  const [graph, setGraph] = useState<GraphSnapshot | null>();
  const [graphBusy, setGraphBusy] = useState(false);
  const [pageFailed, setPageFailed] = useState(false);
  const listId = useId();
  const helpId = useId();
  const lastTrigger = useRef<HTMLButtonElement>();
  const graphTrigger = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ y: number; height: number; finger: () => void; tap: EdgeTap }>();
  // the sash's height, applied once per frame from the latest move
  const heightFrame = useFrameLatest(setHeight);
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ home, workspace, kind: spec.entity });
    void changesJson<{ ok: boolean; entities: ListEntity[] }>('/api/world?' + query, { signal: controller.signal })
      .then(result => {
        const next = result.ok && result.entities.find(({ ref, entity }) => ref.home === home && ref.kind === spec.entity
          && readField(entity, spec.workspace) === workspace);
        if (!controller.signal.aborted) setHistory(next ? next.entity : null);
      })
      .catch(() => { if (!controller.signal.aborted) setHistory(null); });
    return () => controller.abort();
  }, [expanded, home, workspace, spec, revision, mutation, historyVersion]);

  const commits = useMemo(() => historyRows(spec, history), [spec, history]);
  const layouts = useMemo(() => layoutHistory(commits, historyRefRoles(spec, history)), [commits, spec, history]);
  const graphBinding = describe('history-graph', { page: graphPage }).find(binding => binding.action.id === spec.graph.action);
  const graphRequest = graphBinding && JSON.stringify(graphBinding);
  useEffect(() => {
    if (!graphOpen || !detailActive || !graphRequest) return;
    const controller = new AbortController();
    setGraphBusy(true);
    setPageFailed(false);
    void invokeChange(JSON.parse(graphRequest), controller.signal)
      .then(source => {
        const items = readField(source, spec.items);
        if (!Array.isArray(items)) throw new Error('Unavailable');
        if (controller.signal.aborted) return;
        const commits = historyRows(spec, source);
        setGraph(previous => {
          if (!graphPage || !previous) return { source, commits, count: items.length };
          const ids = new Set(previous.commits.map(item => item.id));
          return { source, commits: [...previous.commits, ...commits.filter(item => !ids.has(item.id))],
            count: graphPage.skip + items.length };
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        if (graphPage) setPageFailed(true);
        else setGraph(null);
      })
      .finally(() => { if (!controller.signal.aborted) setGraphBusy(false); });
    return () => controller.abort();
  }, [graphOpen, detailActive, graphRequest, graphPage, graphRevision, spec]);

  function reloadGraph() {
    setGraphPage(undefined);
    setGraph(undefined);
    refreshGraph(value => value + 1);
  }

  function openPatches(commit: Commit, files: CommitFile[], comparison: unknown,
                       trigger: HTMLButtonElement, all: boolean, fromGraph: boolean) {
    const bindings = files.flatMap(({ data, path }) => {
      const command = describe('history-diff', { comparison, commitFile: data }).find(binding => binding.action.id === spec.diff.action);
      return command ? [{ path, command }] : [];
    });
    if (!bindings.length) return;
    lastTrigger.current = trigger;
    if (!fromGraph) setGraphOpen(false);
    setDetail({ bindings, all, subject: commit.subject, fromGraph });
    openDetail();
  }

  const comparisonFor = (commit: Commit) => describe('history-commit', { commit: commit.data })
    .find(binding => binding.action.id === spec.files.action);
  const [comparisonFailed, setComparisonFailed] = useState(false);
  const [draftFailed, setDraftFailed] = useState(false);
  const comparisonRequest = useRef<AbortController>();
  useEffect(() => () => comparisonRequest.current?.abort(), [graphOpen, detailActive, graphCommit]);
  async function compareCommit(commit: Commit, trigger: HTMLButtonElement) {
    const command = comparisonFor(commit);
    if (!command) return;
    comparisonRequest.current?.abort();
    const controller = new AbortController();
    comparisonRequest.current = controller;
    setComparisonFailed(false);
    try {
      const result = await invokeChange(command, controller.signal);
      if (controller.signal.aborted) return;
      const files = commitFiles(spec, result);
      if (files.length) openPatches(commit, files, result, trigger, true, true);
    } catch {
      if (!controller.signal.aborted) setComparisonFailed(true);
    }
  }

  const details = (commit: Commit, fromGraph: boolean, revisions?: ReactNode) => <CommitDetails key={commit.id} spec={spec}
    commit={commit} statuses={statuses} revisions={revisions}
    compare={comparisonFor(commit)}
    open={(files, comparison, trigger, all) => openPatches(commit, files, comparison, trigger, all, fromGraph)} />;

  const showGraph = detailActive && graphOpen && !detail;
  const pageControls = spec.graph.page;
  const token = readField(graph?.source, pageControls?.token);
  const footer = graph && pageControls && readField(graph.source, spec.hasMore) === true && typeof token === 'string'
    ? <div className="fm-history-graph-more">
      <button type="button" className="fm-history-all" disabled={graphBusy} onClick={() => {
        setGraphPage({ skip: graph.count, token });
      }}>{pageControls.label}</button>
      {pageFailed && <p className="fm-world-note" role="status">{spec.unavailable}</p>}
    </div> : null;
  const center = detailActive && (detail || showGraph) ? <section className="fm-changes-diff"
    aria-label={detail ? spec.diff.label : graphBinding?.action.label}>
    <header className="fm-changes-diff-head fm-history-detail-head">
      {detail ? <><FileText aria-hidden /><h3 title={detail.subject}>{detail.all ? detail.subject : detail.bindings[0].path}</h3>
        {!detail.all && <span className="fm-history-subject" title={detail.subject}>{detail.subject}</span>}</>
        : <><ArrowSquareOut aria-hidden /><h3>{graphBinding?.action.label}</h3>
          <span>{spec.graph.scope}</span>
          <Tooltip label={spec.refresh}><button type="button" className="fm-ws-action" aria-label={spec.refresh}
            onClick={reloadGraph}><ArrowClockwise aria-hidden /></button></Tooltip></>}
      <Tooltip label={detail ? 'Close diff' : 'Close graph'}><button type="button" className="fm-ws-action"
        aria-label={detail ? 'Close diff' : 'Close graph'} onClick={() => {
          const backToGraph = detail?.fromGraph;
          setDetail(undefined);
          if (!backToGraph) {
            setGraphOpen(false);
            (detail ? lastTrigger.current : graphTrigger.current)?.focus({ preventScroll: true });
          }
        }}><X aria-hidden /></button></Tooltip>
    </header>
    {detail ? <HistoryPatches key={JSON.stringify(detail.bindings)} detail={detail} spec={spec} loading={diffLoading} noDiff={noDiff} />
      : graph ? <HistoryGraph spec={spec} graph={graph} selected={graphCommit} select={selectGraphCommit}
        details={(commit, revisions) => details(commit, true, revisions)}
        footer={<>{footer}{comparisonFailed && <p className="fm-world-note" role="status">{spec.filesUnavailable}</p>}
          {draftFailed && <p className="fm-world-note" role="status">{spec.graph.draft?.unavailable}</p>}</>}
        describe={describe} request={request} busy={busy} compare={(commit, trigger) => void compareCommit(commit, trigger)}
        draft={prepareDraft && (text => {
          setDraftFailed(false);
          void prepareDraft(text).then(drafted => {
            if (drafted) setGraphOpen(false);
            else setDraftFailed(true);
          });
        })} />
        : <p className="fm-world-note" role="status">{graph === null ? spec.unavailable : 'Loading history…'}</p>}
  </section> : null;

  function toggleCommit(id: string) {
    setOpened(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const listHeight = `min(${height}px, 33vh)`; // ui-gate-ok: the native pane caps resize at a third of the viewport
  return <section className="fm-history" aria-label={spec.title}>
    {expanded && <div className="fm-history-sash" role="separator" tabIndex={0} aria-orientation="horizontal"
      aria-label={`Resize ${spec.title.toLowerCase()}`} aria-valuenow={height} aria-valuemin={minimumHeight} aria-valuemax={maximumHeight}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { y: event.clientY, height, finger: fingerEdge(event), tap: edgeTap(event.currentTarget, event) };
      }}
      onPointerMove={event => {
        if (drag.current?.tap.dragging(event)) heightFrame.push(fitHistoryHeight(drag.current.height + drag.current.y - event.clientY));
      }}
      // A finger's 44 points lie over the list's own header: its tap is the title's or the button's under it (edge-tap.ts).
      onPointerUp={event => { drag.current?.tap.pass(event); }}
      onLostPointerCapture={() => { drag.current?.finger(); drag.current = undefined; heightFrame.flush(); }}
      onKeyDown={event => {
        const step = event.shiftKey ? 32 : 16;
        const next = { ArrowUp: height + step, ArrowDown: height - step, Home: minimumHeight, End: maximumHeight }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        setHeight(fitHistoryHeight(next));
      }} />}
    <header className="fm-history-head">
      <h3><button type="button" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(value => !value)}>
        <CaretRight aria-hidden />{spec.title}
        {!!history && <small>{commits.length}{readField(history, spec.hasMore) === true ? '+' : ''}</small>}
      </button></h3>
      {graphBinding && <Tooltip label={graphBinding.action.label}>
        <button ref={graphTrigger} type="button" className="fm-ws-action" aria-label={graphBinding.action.label}
          onClick={() => { setDetail(undefined); selectGraphCommit(undefined); reloadGraph(); setGraphOpen(true); openDetail(); }}>
          <ArrowSquareOut aria-hidden />
        </button>
      </Tooltip>}
      <Tooltip label={spec.refsHelp.text}><button type="button" className="fm-ws-action" aria-label={spec.refsHelp.label}
        aria-expanded={showRefs} aria-describedby={showRefs ? helpId : undefined} onClick={() => setShowRefs(value => !value)}
        onBlur={() => setShowRefs(false)} onKeyDown={event => { if (event.key === 'Escape') setShowRefs(false); }}>
        <Question aria-hidden />
      </button></Tooltip>
      <Tooltip label={spec.refresh}><button type="button" className="fm-ws-action" aria-label={spec.refresh}
        onClick={() => { setExpanded(true); refresh(value => value + 1); }}><ArrowClockwise aria-hidden /></button></Tooltip>
    </header>
    {showRefs && <p className="fm-history-help" id={helpId}>{spec.refsHelp.text}</p>}
    <div className="fm-history-list" id={listId} hidden={!expanded} style={{ height: listHeight }}
      aria-busy={history === undefined}>
      {history === null ? <p className="fm-world-note" role="status">{spec.unavailable}</p>
        : history && !commits.length ? <p className="fm-world-note" role="status">{spec.empty}</p> : null}
      <ul aria-label={spec.title}>
        {commits.map((commit, index) => {
          const layout = layouts[index];
          const open = opened.has(commit.id);
          return <li key={commit.id}>
            <button type="button" className="fm-history-row" aria-expanded={open}
              aria-label={`${open ? 'Hide' : 'Show'} files in commit ${commit.id.slice(0, 7)}: ${commit.subject}`}
              onClick={() => toggleCommit(commit.id)}>
              <GraphMark layout={layout} head={commit.id === readField(history, spec.head)} palette={spec.graph.colors?.palette} />
              <CaretRight aria-hidden className="fm-history-caret" />
              <span className="fm-history-subject" title={commit.message || commit.subject}>{commit.subject}</span>
              <Refs references={commit.references} compact />
            </button>
            {open && <div className="fm-history-files-area">
              <div className="fm-history-lanes" aria-hidden>
                {layout.continuing.map((color, lane) => <i key={lane} data-lane={color} style={{ ...laneStyle(spec.graph.colors?.palette, color), left: x(lane) }} />)}
              </div>
              {details(commit, false)}
            </div>}
          </li>;
        })}
      </ul>
    </div>
    {centerDetail === undefined ? center : centerDetail && center && createPortal(center, centerDetail)}
  </section>;
}
