// The worker chip: a chat's workers, subagents and background commands, over the transcript's end, as Orca 1.4.309
// draws them. What it says, in which order, with which actions is Orca's own code (@elmo/orca-chat, lifted verbatim,
// planDock); this file draws it in Fire's tokens and sends its writes through the engine.
// Ported from stablyai/orca @ v1.4.309 (MIT License, Copyright (c) 2026 Lovecast Inc., THIRD-PARTY-NOTICES.md):
//   src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockPill.tsx (the chip :62-142, its dot :25-44, its
//     label :46-60, the zero-height float :13-21, outside press :148-180)
//   …/dock/WorkerDockRoster.tsx (the float, the panel above the chip, its head and region :218-424)
//   …/dock/WorkerDockRow.tsx (a row :81-200), WorkerDockRowAction.tsx (Stop, Clear), WorkerDockHeadActions.tsx
//   …/dock/WorkerDockGroupedRows.tsx (agents, then "Background commands", then other chats :58-147)
//   …/dock/WorkerDockElsewhereRows.tsx, WorkerDockFailureStrip.tsx (Retry, Dismiss)
//   …/dock/use-worker-dock-popover.ts (hover opens after 150 ms, leaving closes after 240 ms :8-9)
//   …/dock/worker-dock-groups.ts (a held order while the pointer is on the open panel :46-62)
//   …/dock/use-worker-dock-owner-actions.ts (Stop: workerDockStop; Clear: workerDockAcknowledge, 1000 at a time)
//   …/NativeChatBackgroundTasksStatus.tsx (a subagent's or command's Stop: agentSession.cancel {taskId}; Stop all)
// Changes: Fire's tokens and Phosphor icons for Orca's Tailwind and lucide; one fixed footprint for the transcript's
// end room (the chip's height is a token) instead of Orca's measured one; no virtualised list (Orca virtualises past
// its card budget). A worker row opens the worker's chat from the live crew (its dispatch), as Orca's crew opener
// does. Not drawn yet: a command's details dialog and a subagent's own view (Fire has neither yet); those rows do not
// open. Stop, Clear, Stop all and the workers' Allow and Deny are the user's own, as Orca keeps them from its CLI
// (worker-approval-access.ts): each is a user-only window command (@elmo/orca-client/worker-writes), and the agents'
// controls walk lists their buttons as the user's (data-surface-human-only, @elmo/surface/controls). The hover that opens
// and folds the panel is a hovering pointer's only: a finger's tap on a row left the panel, which folded under it.
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowClockwise, CaretUp, Question, Stop, TerminalWindow, X } from '@phosphor-icons/react';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { hovers } from '@elmo/ui/finger-hover';
import { OrcaLiveContext } from '@elmo/orca-client/orca-live';
import { chatAction } from '@elmo/orca-client/chat-requests';
import { workerWrite } from '@elmo/orca-client/worker-writes';
import { orcaJournalItems, type ItemView } from '@elmo/orca-client/companion-api';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import {
  dockRowAge,
  planDock,
  progressNoteAge,
  type DockPlan,
  type DockRow,
  type WorkerDockGlyph,
  type WorkerDockRowView,
} from '@elmo/orca-chat/generated/chat.js';
import '@elmo/transcript/orca/native-chat-worker-dock.css';

const NO_APPROVALS: readonly never[] = [];
const OPEN_DELAY_MS = 150; // ui-gate-ok: Orca's hover intent (use-worker-dock-popover.ts:8)
const CLOSE_DELAY_MS = 240; // ui-gate-ok: Orca's hover intent (use-worker-dock-popover.ts:9)
const AGE_TICK_MS = 30_000; // ui-gate-ok: Orca's row age refresh (WorkerDockRow.tsx Age)

/** The chat's dock plan from what the engine streams: Orca's planDock on the chat's dock, approvals, background tasks
 *  and journal. `null` until the chat has a session. */
export function useWorkerDock(sessionId: string | null, items: readonly ItemView[]): DockPlan | null {
  const stream = useContext(OrcaLiveContext);
  const dock = sessionId ? stream.workerDocks?.[sessionId] : undefined;
  const approvals = (sessionId ? stream.workerApprovals?.[sessionId] : undefined) ?? NO_APPROVALS;
  const backgroundTasks = sessionId ? stream.childWork[sessionId] ?? null : null;
  const latestTurn = sessionId ? stream.journals?.[sessionId]?.latestTurn : undefined;
  const orcaItems = useMemo(() => orcaJournalItems(items), [items]);
  const [now, setNow] = useState(() => Date.now());
  const plan = useMemo(() => sessionId ? planDock({
    sessionId,
    dock: (dock?.dock ?? null) as never,
    dockLive: dock?.live === true,
    approvals: approvals as never,
    backgroundTasks: backgroundTasks as never,
    items: orcaItems,
    latestTurn,
    now,
  }, (row) => progressNoteAge(row.progressUpdatedAt)) : null, [sessionId, dock, approvals, backgroundTasks, orcaItems, latestTurn, now]);
  // Ages and lapsed approvals move with the clock, every 30 s while the chip shows.
  const shown = plan?.shown === true;
  useEffect(() => {
    if (!shown) return;
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, [shown]);
  return plan;
}

/** The transcript's end room while the chip shows: the chip's footprint, so the last line clears it. */
export function WorkerChipRoom() {
  return <div className="fm-worker-room" aria-hidden="true" />;
}

function ChipDot({ glyph, terminal }: { glyph: WorkerDockGlyph | false; terminal: boolean }) {
  if (glyph === 'running') {
    return terminal
      ? <span className="fm-worker-mark" aria-hidden="true" data-glyph="running"><TerminalWindow /></span>
      : <span className="fm-worker-mark" aria-hidden="true" data-glyph="running"><span className="fm-worker-grid">
          {Array.from({ length: 9 }, (_, index) => <span key={index} style={{ animationDelay: `calc(var(--duration-pulse) * ${(Math.floor(index / 3) + (index % 3)) / 7.5})` }} />)}
        </span></span>;
  }
  return <span className="fm-worker-mark" aria-hidden="true"><span className="fm-worker-dot" data-glyph={glyph === false ? 'none' : glyph} /></span>;
}

function RowGlyph({ row }: { row: DockRow }) {
  if (row.kind === 'worker') {
    return <span className="fm-worker-mark fm-worker-agent" aria-hidden="true">
      <AgentIcon agent={row.agent ?? ''} size={14} />
      <span className="fm-worker-badge" data-glyph={row.glyph} />
    </span>;
  }
  if (row.glyph === 'ask') return <span className="fm-worker-mark" aria-hidden="true" data-glyph="ask"><Question /></span>;
  if (row.glyph === 'running') return <span className="fm-worker-mark" aria-hidden="true"><span className="fm-worker-spinner" /></span>;
  return <span className="fm-worker-mark" aria-hidden="true"><span className="fm-worker-dot" data-glyph={row.glyph} /></span>;
}

/** The chip's text: the lead stays whole; each trailing count drops out whole when the chip runs out of room. */
function ChipLabel({ label }: { label: string }) {
  const [lead, ...rest] = label.split(' · ');
  return <span className="fm-worker-chip-label">
    <span data-lead={rest.length ? 'kept' : 'only'}>{lead}</span>
    {rest.map((part, index) => <span key={index}>{` · ${part}`}</span>)}
  </span>;
}

type Failure = { message: string; retry?: () => void };

/** Every write the chip makes, with its row ids pending meanwhile and a failure kept to retry. */
function useDockWrites(sessionId: string, plan: DockPlan, notify?: (text: string) => void) {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<Failure | null>(null);
  const track = useCallback((ids: readonly string[], request: () => Promise<unknown>) => {
    const attempt = () => {
      setFailure(null);
      setPending((current) => new Set([...current, ...ids]));
      void request()
        .catch((error: unknown) => setFailure({ message: error instanceof Error ? error.message : String(error), retry: attempt }))
        .finally(() => setPending((current) => new Set([...current].filter((id) => !ids.includes(id)))));
    };
    attempt();
  }, []);
  const action = useCallback((row: DockRow, kind: 'stop' | 'clear') => {
    const view = row.row;
    if (kind === 'clear') {
      if (!view.settlement) return;
      track([row.id], () => workerWrite('workers.dockClear', sessionId, { settlements: [{ dispatchId: view.dispatchId, settlement: view.settlement }] }));
    } else if (row.kind === 'worker') {
      track([row.id], () => workerWrite('workers.dockStop', sessionId, { dispatch: view.dispatchId, requestId: crypto.randomUUID() }));
    } else if (view.providerId) {
      track([row.id], () => chatAction(sessionId, 'tasks/stop', { taskId: view.providerId }));
    }
  }, [sessionId, track]);
  const identities = plan.roster.identities;
  const clearAll = useCallback(() => {
    const captured = identities.flatMap((row) => row.dispatchId && row.settlement && (row.state === 'failed' || row.state === 'unexpected')
      && row.ownerActionsAvailable !== false ? [{ dispatchId: row.dispatchId, settlement: row.settlement }] : []);
    const dispatches = new Set(captured.map((entry) => entry.dispatchId));
    const ids = identities.filter((row) => row.dispatchId && dispatches.has(row.dispatchId)).map((row) => row.id);
    if (!captured.length) return;
    track(ids, () => workerWrite('workers.dockClear', sessionId, { settlements: captured }));
  }, [identities, sessionId, track]);
  const [stoppingAll, setStoppingAll] = useState(false);
  const stopAll = useCallback(() => {
    setStoppingAll(true);
    workerWrite('chats.stopAllTasks', sessionId, {})
      .catch(() => notify?.('Orca did not stop the background work.'))
      .finally(() => setStoppingAll(false));
  }, [sessionId, notify]);
  return { pending, failure, dismiss: () => setFailure(null), action, clearAll, stopAll, stoppingAll };
}

/** While the pointer is on the open panel, rows keep their places; new ones join at the end of their group. */
function useHeldOrder(rows: readonly DockRow[], hold: boolean): readonly DockRow[] {
  const held = useRef<readonly string[] | null>(null);
  if (!hold) {
    held.current = null;
    return rows;
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  const kept = (held.current ?? []).flatMap((id) => byId.get(id) ?? []);
  const keptIds = new Set(kept.map((row) => row.id));
  const merged = [...kept, ...rows.filter((row) => !keptIds.has(row.id))];
  held.current = merged.map((row) => row.id);
  return merged;
}

function Row({ row, now, pending, onOpen, onAction }: {
  row: DockRow; now: number; pending: boolean;
  onOpen?: () => void; onAction: (row: DockRow, kind: 'stop' | 'clear') => void;
}) {
  const view: WorkerDockRowView = row.row;
  const age = dockRowAge(view.changedAt, now);
  const action = row.action;
  return (
    <div className="fm-worker-row" data-worker-dock-row={row.id} data-worker-dock-state={view.state} data-has-action={action ? '' : undefined}>
      <button type="button" className="fm-worker-row-open" aria-label={row.label} aria-disabled={onOpen ? undefined : true}
        onClick={onOpen}>
        <RowGlyph row={row} />
        <span className="fm-worker-row-text">
          <span className="fm-worker-row-line">
            <span className="fm-worker-row-title" data-command={row.command ? '' : undefined}>{row.title}</span>
            {row.agentLabel ? <span className="fm-worker-row-agent">{row.agentLabel}</span> : null}
            {age ? <span className="fm-worker-row-age" title={view.changedAt ? new Date(view.changedAt).toLocaleString() : undefined}>{age}</span> : null}
          </span>
          {row.detail ? <span className="fm-worker-row-detail" data-state={view.state}>{row.detail}</span> : null}
        </span>
      </button>
      {action ? (
        <button type="button" className="fm-worker-row-action" aria-label={action.label} title={action.label}
          data-surface-human-only="" disabled={!action.enabled || pending} onClick={() => onAction(row, action.action)}>
          {action.action === 'stop' ? <Stop aria-hidden /> : <X aria-hidden />}
        </button>
      ) : null}
    </div>
  );
}

/** The chip and its panel, on a zero-height row at the transcript's end. */
export function WorkerChip({ sessionId, plan }: { sessionId: string; plan: DockPlan }) {
  const lifecycle = useChatLifecycle();
  const show = lifecycle?.show;
  const stream = useContext(OrcaLiveContext);
  const writes = useDockWrites(sessionId, plan, lifecycle?.notify);
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listId = useId();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(tick);
  }, [open]);
  const later = (run: () => void, ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; run(); }, ms);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // A press outside the chip and its panel folds it, as Escape does.
  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', press, true);
    return () => document.removeEventListener('pointerdown', press, true);
  }, [open]);
  useEffect(() => { if (!plan.shown) setOpen(false); }, [plan.shown]);

  const hold = open && hovered;
  const agents = useHeldOrder(plan.agents.rows, hold);
  const commands = useHeldOrder(plan.commands.rows, hold);
  // A worker's chat, from the live crew: the coordinator's managing rows carry each worker's dispatch.
  const managing = stream.crew[sessionId]?.sections.managing;
  const workerChat = (dispatchId: string) => {
    const target = managing?.find((row) => row.dispatchId === dispatchId)?.openTarget;
    return target?.kind === 'chat' ? target.sessionId : null;
  };
  const opener = (row: DockRow): (() => void) | undefined => {
    if (row.opens !== 'worker') return undefined;
    const chat = workerChat(row.row.dispatchId);
    return chat && show ? () => { setOpen(false); show(chat); } : undefined;
  };
  const rowsOf = (rows: readonly DockRow[]): ReactNode => rows.map((row) => (
    <Row key={row.id} row={row} now={now} pending={writes.pending.has(row.id)} onOpen={opener(row)} onAction={writes.action} />
  ));
  const { head } = plan;
  const bulk = head.clearAll || head.stopAll;
  return (
    <div ref={root} className="fm-worker-float" data-worker-dock-float=""
      // Coming over it and leaving it open and fold it for a pointer that hovers. A finger's tap comes and leaves in one
      // moment: its leaving folded the panel under the tap, and a slow tap's coming opened it just before the click
      // folded it again. A finger opens and folds it with the chip (@elmo/ui/finger-hover).
      onPointerEnter={(event) => { if (!hovers(event)) return; setHovered(true); if (!open) later(() => setOpen(true), OPEN_DELAY_MS); else if (timer.current) clearTimeout(timer.current); }}
      onPointerLeave={(event) => { if (!hovers(event)) return; setHovered(false); if (open) later(() => setOpen(false), CLOSE_DELAY_MS); else if (timer.current) clearTimeout(timer.current); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          pill.current?.focus();
        }
      }}>
      <div className="fm-worker-stack">
        <div className="fm-worker-chip" data-worker-dock-chip="">
          <button ref={pill} type="button" className="fm-worker-pill" data-worker-dock-pill=""
            aria-expanded={open} aria-controls={open ? listId : undefined}
            aria-label={plan.chip.total === 0 || plan.chip.label === plan.chip.latest ? undefined
              : `${plan.chip.spoken}, latest: ${plan.chip.latest}`}
            onClick={() => { if (timer.current) clearTimeout(timer.current); setOpen((value) => !value); }}
            onKeyDown={(event) => {
              if (open && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                event.preventDefault();
                root.current?.querySelector<HTMLButtonElement>('.fm-worker-row-open')?.focus();
              }
            }}>
            <ChipDot glyph={plan.chip.glyph} terminal={plan.chip.commandsOnly} />
            <ChipLabel label={plan.chip.label} />
            <CaretUp className="fm-worker-caret" aria-hidden />
          </button>
        </div>
        {open ? (
          <div className="fm-worker-panel" data-worker-dock-panel="" data-state="open">
            {bulk ? (
              <div className="fm-worker-head">
                {head.stopAll ? (
                  <button type="button" className="fm-worker-head-action" disabled={writes.stoppingAll} data-surface-human-only=""
                    onClick={writes.stopAll} title={head.stopAll.note ?? undefined}>{head.stopAll.label}</button>
                ) : null}
                {head.clearAll ? (
                  <button type="button" className="fm-worker-head-action" aria-label={head.clearAll.label} data-surface-human-only=""
                    onClick={() => { writes.clearAll(); pill.current?.focus(); }}>{head.clearAll.name}</button>
                ) : null}
              </div>
            ) : null}
            <div className="fm-worker-body">
              {plan.note ? <p className="fm-worker-note">{plan.note}</p> : null}
              <div id={listId} role="region" aria-label={plan.regionLabel} className="fm-worker-list"
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                  const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>('.fm-worker-row-open') ?? [])];
                  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  if (at < 0) return;
                  event.preventDefault();
                  const next = at + (event.key === 'ArrowDown' ? 1 : -1);
                  if (next < 0 || next >= buttons.length) pill.current?.focus();
                  else buttons[next]?.focus();
                }}>
                {agents.length ? (
                  <div className="fm-worker-group" role={commands.length ? 'group' : undefined}
                    aria-label={commands.length ? plan.agents.label : undefined}>{rowsOf(agents)}</div>
                ) : null}
                {commands.length ? (
                  <div className="fm-worker-group" role="group" aria-label={plan.commands.label}>
                    {agents.length ? <p className="fm-worker-group-label">{plan.commands.label}</p> : null}
                    {rowsOf(commands)}
                  </div>
                ) : null}
                {plan.elsewhere.length ? (
                  <div className="fm-worker-group" data-elsewhere="">
                    {plan.elsewhere.map((entry) => (
                      <div key={entry.id} className="fm-worker-row">
                        <button type="button" className="fm-worker-row-open" aria-label={entry.label}
                          aria-disabled={entry.openable && show ? undefined : true}
                          onClick={entry.openable && show ? () => { setOpen(false); show(entry.entry.sessionId); } : undefined}>
                          <span className="fm-worker-mark" aria-hidden="true"><span className="fm-worker-spinner" /></span>
                          <span className="fm-worker-row-text"><span className="fm-worker-row-line">
                            <span className="fm-worker-row-title">{entry.title}</span>
                          </span></span>
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
            {writes.failure ? (
              <div className="fm-worker-failure" role="alert">
                <span>{writes.failure.message}</span>
                {writes.failure.retry ? (
                  <button type="button" className="fm-worker-head-action" data-surface-human-only=""
                    onClick={writes.failure.retry}>
                    <ArrowClockwise aria-hidden />Retry
                  </button>
                ) : null}
                <button type="button" className="fm-worker-head-action" onClick={writes.dismiss}>Dismiss</button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <span className="fm-worker-sr" role="status" aria-live="polite">{plan.status}</span>
    </div>
  );
}
