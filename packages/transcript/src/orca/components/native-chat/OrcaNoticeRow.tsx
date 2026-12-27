// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/messages/notices/NativeChatNoticeRow.tsx (the divider, the forked-from
//     rule, command output, faint host-status lines, the plan card, the boxed toned line with its icon)
//   src/renderer/src/components/native-chat/messages/diagnostics/NativeChatProviderDetails.tsx
//     (NativeChatDetailsDisclosure: the collapsed monospace "Details")
//   src/renderer/src/components/native-chat/tools/tasks/NativeChatBackgroundTaskRun.tsx and
//     NativeChatBackgroundTasksStatus.tsx (KIND_ICONS) (one background task's row: kind icon, state mark,
//     label, status, the provider's sentence, the output file)
//   src/renderer/src/components/AgentStateDot.tsx (the small state mark, size sm)
//   src/renderer/src/components/native-chat/messages/rows/NativeChatAssistantMessageRow.tsx (a system row's
//     faint aside)
// From Orca v1.4.301 (same license):
//   src/renderer/src/components/native-chat/messages/events/NativeChatSentSessionRequest.tsx (a sent session
//     request: the send mark, its heading, the chat it went to, its subject)
// From Orca v1.4.309 (same license):
//   src/renderer/src/components/native-chat/messages/reasoning/NativeChatSwitchingAccountsLine.tsx (the divider while
//     another saved account may take a usage-limit turn over: running, its words live, the limit on hover)
//   src/renderer/src/components/native-chat/tools/tasks/NativeChatBackgroundTaskRun.tsx :72, :77-86 (a working command's
//     still dot in place of the spinner)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Draws the OrcaNotice decided in ../../shared/native-chat-notice.ts; no i18n, store, contexts or window.api.
//   - Phosphor icons for lucide's (Warning, WarningCircle, Info; Robot, TerminalWindow, Pulse, FlowArrow,
//     Question; CircleNotch, CheckCircle, CircleDashed; PaperPlaneTilt for Send). Plain elements, fm-notice-* classes, styles in
//     ../../native-chat-notices.css with Fire's tokens.
//   - Usage limit: the sentence only, no Continue Now / usage actions / auto-continue; no Continue after an Orca
//     stop, no sign-in button. The forked-from source name is text (opening the source chat needs Orca's tabs).
//   - The plan and aside bodies are plain pre-wrap text unless the caller passes `renderBody` (Fire's
//     MarkdownView, say); Orca renders them as markdown.
'use client';

import { RequestNote } from './prompts/RequestCard';
import { TranscriptBox } from './TranscriptBox';

import type { ReactNode } from 'react';
import {
  ArrowsInSimple,
  CaretRight,
  CheckCircle,
  CopySimple,
  X,
  CircleDashed,
  CircleNotch,
  Clock,
  FlowArrow,
  Hourglass,
  ListChecks,
  Wrench,
  Info,
  PaperPlaneTilt,
  Prohibit,
  Pulse,
  Question,
  Robot,
  TerminalWindow,
  Warning,
  WarningCircle,
  type Icon,
} from '@phosphor-icons/react';

import {
  BOT_MEMORY_UPDATED_COPY,
  botMemoryUpdatedRows,
  type BotMemoryUpdatedNote,
  type BotMemoryUpdatedRow,
  NATIVE_CHAT_NOTICE_COPY,
  type OrcaBackgroundTaskKind,
  type OrcaBackgroundTaskRun,
  type OrcaBackgroundTaskState,
  type OrcaEventIcon,
  type OrcaEventLine,
  type OrcaNotice,
} from '../../shared/native-chat-notice';

/** An event row's mark, by what it records (Orca draws a sent request's plane, an automation's clock, a wait's
 *  hourglass, a run that couldn't start, a tool, an item). */
const EVENT_ICONS: Record<OrcaEventIcon, Icon> = {
  refused: Prohibit,
  sent: PaperPlaneTilt,
  automation: Clock,
  wait: Hourglass,
  failed: WarningCircle,
  tool: Wrench,
  item: ListChecks,
  done: CheckCircle,
};

const TONE_ICONS: Record<NonNullable<OrcaNotice['tone']>, Icon> = {
  warning: Warning,
  error: WarningCircle,
  notice: Info,
};

export const BACKGROUND_TASK_KIND_ICONS: Record<OrcaBackgroundTaskKind, Icon> = {
  agent: Robot,
  command: TerminalWindow,
  monitor: Pulse,
  workflow: FlowArrow,
  unknown: Question,
};

const TASK_STATE_LABELS: Record<OrcaBackgroundTaskState, string> = {
  working: 'Working',
  monitoring: 'Monitoring background tasks',
  waiting: 'Waiting for input',
  blocked: 'Blocked',
  done: 'Done',
  idle: 'Idle',
  unverifiable: 'No recent update',
};

const plainBody = (text: string) => <div className="fm-notice-prose">{text}</div>;

type NoticeProps = {
  notice: OrcaNotice;
  /** Draws a plan's or an aside's text (Orca: markdown). Plain pre-wrap text by default. */
  renderBody?: (text: string) => ReactNode;
  actions?: ReactNode;
  actionError?: string | null;
  onDismiss?: () => void;
  onCopy?: () => void;
  stopTask?: (task: OrcaBackgroundTaskRun) => ReactNode;
};

export function OrcaNoticeRow(props: NoticeProps) {
  const { look, tone } = props.notice;
  const body = <NoticeBody {...props} />;
  // Unboxed rows retain their original flow. A new card receives the queue gutter by default.
  switch (look) {
    case 'divider':
    case 'command-output':
    case 'aside':
    case 'background-task':
    case 'request':
    case 'answer':
    case 'compaction':
    case 'memory':
    case 'tidy':
    case 'details': // Only the expanded disclosure has a bordered body.
      return body;
    case 'line':
      if (!tone) return body;
  }
  return <TranscriptBox>{body}</TranscriptBox>;
}

function NoticeBody({ notice, renderBody = plainBody, actions, actionError, onDismiss, onCopy, stopTask }: NoticeProps) {
  switch (notice.look) {
    case 'divider':
      // A fork's rule is plain text with decorative rules (Orca keeps its source link reachable that way).
      return notice.forkedFrom ? (
        <div className="fm-notice-divider">
          <span aria-hidden className="fm-notice-divider-rule" />
          <span className="fm-notice-divider-label">{notice.text}</span>
          <span aria-hidden className="fm-notice-divider-rule" />
        </div>
      ) : (
        <div role="separator" aria-label={notice.text} className="fm-notice-divider">
          <span className="fm-notice-divider-rule" />
          <span className="fm-notice-divider-label">{notice.text}</span>
          <span className="fm-notice-divider-rule" />
        </div>
      );
    case 'compaction':
      return <CompactionRow label={notice.text} sizes={notice.sizes} />;
    case 'memory':
      return notice.memory ? <MemoryUpdatedRow summary={notice.text} note={notice.memory} /> : <NoticeLine notice={{ ...notice, look: 'line' }} />;
    case 'tidy':
      // Orca's BotTidyUpLine; its count opens Orca's review of the run, which lives in Orca.
      return <p className="fm-notice-quiet">{notice.text}</p>;
    case 'command-output':
      // Command output is laid out in columns; proportional type breaks its grid.
      return <pre className="fm-notice-command">{notice.text}</pre>;
    case 'aside':
      return (
        <div className="fm-notice-aside" data-tone="faint">
          {renderBody(notice.text)}
          <NoticeDetails detail={notice.detail} />
        </div>
      );
    case 'plan':
      return (
        <section className="fm-notice-plan" aria-label={NATIVE_CHAT_NOTICE_COPY.plan}>
          <div className="fm-notice-plan-title">{NATIVE_CHAT_NOTICE_COPY.plan}</div>
          <div className="fm-notice-plan-body">{renderBody(notice.text)}</div>
        </section>
      );
    case 'details':
      return (
        <NoticeDetails summary={notice.text} detail={notice.detail ?? ''} tone={notice.tone} />
      );
    case 'background-task':
      return (
        <div className="fm-notice-tasks">
          {notice.text ? <div className="fm-notice-aside">{renderBody(notice.text)}</div> : null}
          {(notice.tasks ?? []).map((task) => (
            <BackgroundTaskRow key={task.taskId} task={task} action={stopTask?.(task)} />
          ))}
        </div>
      );
    case 'request':
      return notice.request ? (
        <>
          {[notice.request, ...(notice.moreRequests ?? [])].map((line, index) => (
            <RequestRow key={index} request={line} tone={notice.tone} />
          ))}
        </>
      ) : <NoticeLine notice={{ ...notice, look: 'line' }} />;
    case 'answer':
      return (
        <div className="fm-notice-answer">
          {notice.request ? <RequestRow request={notice.request} tone={notice.tone} /> : null}
          <p className="fm-notice-answer-words">{notice.said}</p>
        </div>
      );
    case 'line':
      return <NoticeLine notice={notice} actions={actions} actionError={actionError} onDismiss={onDismiss} onCopy={onCopy} />;
  }
}

/** Orca's NativeChatCompactionRow: a centered label with its mark, between two short rules that fade in toward it. */
function CompactionRow({ label, sizes }: { label: string; sizes?: string }) {
  return (
    <div role="separator" aria-label={sizes ? `${label} · ${sizes}` : label} className="fm-notice-compaction">
      <span aria-hidden className="fm-notice-compaction-rule" />
      <span className="fm-notice-compaction-label">
        <ArrowsInSimple aria-hidden="true" className="fm-notice-compaction-icon" />
        <span className="fm-notice-compaction-text">
          {label}
          {sizes ? <span className="fm-notice-compaction-sizes"> · {sizes}</span> : null}
        </span>
      </span>
      <span aria-hidden className="fm-notice-compaction-rule" data-side="end" />
    </div>
  );
}

const MEMORY_ROW_LABELS: Record<BotMemoryUpdatedRow['change'], string> = {
  added: BOT_MEMORY_UPDATED_COPY.added,
  removed: BOT_MEMORY_UPDATED_COPY.removed,
  noteChanged: BOT_MEMORY_UPDATED_COPY.noteChanged,
};

/** Orca's NativeChatMemoryUpdatedRow: a faint line with a caret that opens to what changed. */
function MemoryUpdatedRow({ summary, note }: { summary: string; note: BotMemoryUpdatedNote }) {
  return (
    <details className="fm-notice-memory">
      <summary className="fm-notice-memory-summary">
        <span className="fm-notice-memory-text">{summary}</span>
        <CaretRight aria-hidden="true" className="fm-notice-memory-caret" />
      </summary>
      <div className="fm-notice-memory-receipt">
        {botMemoryUpdatedRows(note).map((row) => (
          <p key={`${row.change}:${row.key}`}>
            <span className="fm-notice-memory-label">{MEMORY_ROW_LABELS[row.change]}</span>
            {row.change === 'removed' ? <s>{row.text}</s>
              : row.change === 'noteChanged' ? <span className="fm-notice-memory-note">{row.text}</span>
              : row.text}
          </p>
        ))}
        {note.otherChanges > 0 ? <p>{BOT_MEMORY_UPDATED_COPY.indexChanged}</p> : null}
      </div>
    </details>
  );
}

/** A boxed line with its icon when it has a tone; plain text when it has none. */
function NoticeLine({ notice, actions, actionError, onDismiss, onCopy }: NoticeProps) {
  const ToneIcon = notice.tone ? TONE_ICONS[notice.tone] : null;
  return (
    <div className="fm-notice-line" data-tone={notice.tone ?? undefined} data-boxed={ToneIcon ? '' : undefined}>
      <div className="fm-notice-line-row">
        {ToneIcon ? <ToneIcon aria-hidden="true" className="fm-notice-line-icon" /> : null}
        <p className="fm-notice-line-text">{renderNoticeMessage(notice.text)}</p>
        {actions}
        {onCopy && <button type="button" className="fm-transcript-action" title="Copy error" aria-label="Copy error" onClick={onCopy}><CopySimple aria-hidden /></button>}
        {onDismiss && <button type="button" className="fm-transcript-action" title="Dismiss notice" aria-label="Dismiss notice" onClick={onDismiss}><X aria-hidden /></button>}
      </div>
      <NoticeDetails detail={notice.detail} format={notice.detailFormat} />
      {actionError && <RequestNote alert>{actionError}</RequestNote>}
    </div>
  );
}

/** Provider messages are plain text with only HTTP(S) links made interactive. */
function renderNoticeMessage(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\b(Upgrade to Pro) \((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"\])]+)/gi)) {
    const raw = match[2] ?? match[4] ?? match[5]!;
    const href = match[5] ? raw.replace(/[.,!?;:]+$/, '') : raw;
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    const label = match[1] ?? match[3] ?? `${url.host}${url.pathname === '/' ? '' : url.pathname}`;
    parts.push(text.slice(end, match.index), <a className="fm-notice-link" href={href} key={match.index} target="_blank" rel="noopener noreferrer">{label}</a>);
    end = match.index + match[0].length - (raw.length - href.length);
  }
  return parts.length ? [...parts, text.slice(end)] : text;
}

/** Orca's collapsed monospace body, for provider frames and the diagnostics behind a failure. */
function NoticeDetails({
  detail,
  format,
  summary = NATIVE_CHAT_NOTICE_COPY.details,
  tone = null,
}: {
  detail: string | undefined;
  format?: OrcaNotice['detailFormat'];
  summary?: string;
  tone?: OrcaNotice['tone'];
}) {
  if (detail === undefined) return null;
  return (
    <div className="fm-notice-disclosure">
      <details className="fm-notice-details">
        <summary className="fm-notice-details-summary">
          <span aria-hidden className="fm-notice-details-chevron">
            ›
          </span>
          <span className="fm-notice-details-label">{summary}</span>
        </summary>
        {format === 'message' ? (
          <p className="fm-notice-details-body" data-format="message" data-tone={tone ?? undefined}>
            {renderNoticeMessage(detail)}
          </p>
        ) : (
          <pre className="fm-notice-details-body" data-tone={tone ?? undefined}>{detail}</pre>
        )}
      </details>
    </div>
  );
}

/** A message this chat sent another chat, as Orca's event row draws it: Fire's task-row line, its heading, the
 *  chat it went to and its subject sharing what is left (each cut short with its whole words in a tooltip). */
function RequestRow({ request, tone }: { request: OrcaEventLine; tone: OrcaNotice['tone'] }) {
  const EventIcon = EVENT_ICONS[request.icon ?? 'sent'];
  return (
    <div className="fm-notice-task" data-request="" data-event={request.icon ?? 'sent'} data-tone={tone ?? undefined}>
      <div className="fm-notice-task-head">
        <EventIcon aria-hidden="true" className="fm-notice-task-kind" />
        <span className="fm-notice-request-heading">{request.heading}</span>
        {request.recipient ? (
          <span className="fm-notice-task-label fm-notice-request-share" title={request.recipient}>
            {request.recipient}
          </span>
        ) : null}
        {request.subject ? (
          <span className="fm-notice-request-share fm-notice-request-subject" title={request.subject}>
            · {request.subject}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** One background task's row, as Orca's transcript draws it. */
export function BackgroundTaskRow({ task, action }: { task: OrcaBackgroundTaskRun; action?: ReactNode }) {
  const KindIcon = BACKGROUND_TASK_KIND_ICONS[task.kind];
  return (
    <div className="fm-notice-task" data-state={task.state}>
      <div className="fm-notice-task-head">
        <KindIcon aria-hidden="true" className="fm-notice-task-kind" />
        {/* Orca 1.4.309: a command still running holds a still dot, not a spinner (NativeChatBackgroundTaskRun :72, :77-86). */}
        <TaskStateMark state={task.state} still={task.kind === 'command' && task.state === 'working'} />
        <span className="fm-notice-task-label" title={task.label}>
          {task.label}
        </span>
        <span className="fm-notice-task-status">{task.status}</span>
        {action}
      </div>
      {task.sentence === null ? null : <p className="fm-notice-task-sentence">{task.sentence}</p>}
      {task.output === null ? null : <p className="fm-notice-task-output">{task.output}</p>}
    </div>
  );
}

/** AgentStateDot at size sm: a spinner while working, a check when done, a dashed ring when unknown, a dot else.
 *  `label` names the state for a row with words of its own (a subagent's). */
export function TaskStateMark({ state, label = TASK_STATE_LABELS[state], still = false }: {
  state: OrcaBackgroundTaskState;
  label?: string;
  /** A working command's mark: a still dot in the working colour. */
  still?: boolean;
}) {
  const glyph =
    state === 'working' && still ? (
      <span className="fm-notice-state-dot" />
    ) : state === 'working' ? (
      <CircleNotch aria-hidden="true" className="fm-notice-state-icon fm-notice-state-spin" />
    ) : state === 'monitoring' ? (
      <Pulse aria-hidden="true" className="fm-notice-state-icon" />
    ) : state === 'done' ? (
      <CheckCircle aria-hidden="true" weight="fill" className="fm-notice-state-icon" />
    ) : state === 'unverifiable' ? (
      <CircleDashed aria-hidden="true" className="fm-notice-state-icon" />
    ) : state === 'waiting' ? (
      <Question aria-hidden="true" className="fm-notice-state-icon" />
    ) : (
      <span className="fm-notice-state-dot" />
    );
  return (
    <span className="fm-notice-state" data-state={state} role="img" aria-label={label}>
      {glyph}
    </span>
  );
}

/** Orca 1.4.309's switching line: a divider that pulses while Orca switches accounts, the limit and its reset behind
 *  its label (NativeChatSwitchingAccountsLine; Fire's divider and pulse, a native title for Orca's tooltip). */
export function OrcaSwitchingAccountsLine({ label, limit }: { label: string; limit: string }) {
  return (
    <div data-native-chat-turn-activity="true" aria-live="polite" aria-atomic="true">
      <div role="separator" aria-label={label} className="fm-notice-divider">
        <span className="fm-notice-divider-rule" />
        <span className="fm-notice-divider-label" data-running="" title={limit} tabIndex={0}>{label}</span>
        <span className="fm-notice-divider-rule" />
      </div>
    </div>
  );
}
