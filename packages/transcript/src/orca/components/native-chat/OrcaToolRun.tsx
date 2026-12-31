// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/tools/runs/NativeChatToolRun.tsx (the run: its header, its members)
//   src/renderer/src/components/native-chat/tools/runs/NativeChatToolRunMembers.tsx (the bounded members box)
//   src/renderer/src/components/native-chat/tools/runs/NativeChatToolRunMemberList.tsx (calls, thoughts among them)
//   src/renderer/src/components/native-chat/tools/runs/NativeChatToolRunCallCounts.tsx (" · 1 failed")
//   src/renderer/src/components/native-chat/tools/lines/NativeChatToolLine.tsx (icon · faint verb · target,
//     exit code and duration on the right)
//   src/renderer/src/components/native-chat/tools/lines/NativeChatToolIcon.tsx (the 16px glyph slot)
//   src/renderer/src/components/native-chat/tools/lines/NativeChatToolAnnotations.tsx (NativeChatToolName,
//     NativeChatCommandMetadata)
//   src/renderer/src/components/native-chat/tools/lines/NativeChatToolFileTarget.tsx (the unlinked target)
//   src/renderer/src/components/native-chat/messages/reasoning/NativeChatReasoningRow.tsx and
//     NativeChatReasoningDisclosure.tsx (a thought among the calls, and the disclosure chevron)
//   src/renderer/src/components/native-chat/prompts/NativeChatAwaitingInputRow.tsx (an ask's row)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Rows are ItemViews (one call each, read by toolCallFromItem) instead of NativeChatBlocks; the logic is
//     in ../../shared/native-chat-tool-run.ts. English strings; no i18n.
//   - Plain fm-tool-* classes styled in ../../native-chat-tool-run.css with Fire's tokens instead of
//     Tailwind; Phosphor glyphs for Orca's lucide ones.
//   - Open state is local (collapsed by default, Orca's expandSignal false) instead of Orca's disclosure
//     store; opening mounts the members without Orca's height animation.
//   - The header gains a chevron after its words: Orca's run header has none at ccd4592, so it borrows the
//     reasoning row's disclosure chevron (hidden until hover or focus, turned when open).
//   - A finished edit (a Codex Diff, Claude Code's Edit, MultiEdit or Write) reads
//     "Edited greet.py +2 −2" and opens to its diff in Fire's own DiffView (OrcaEditDiff.tsx); the turn's
//     "N changed files" card is the host's (OrcaTurnDiffCard).
//   - A line opens to what the call printed, read when it is open (ToolOutput). Not carried:
//     task lists, the browser page button, file links, command highlighting, reveal/scroll memory.
//   - The images the run's reads showed the agent (../../shared/native-chat-tool-viewed-
//     images.ts), under the header where Orca draws them, so they show without opening the run; the host draws
//     them (`renderViewedImages`: Orca's image strip, read through the engine).
//   - A thought among the calls is a small port of Orca's reasoning row; the host passes the markdown its words
//     are drawn with (`renderMarkdown`, plain text otherwise), and `renderThought` lets it draw its own.
//   - A test run's row ends with how it went, in its output's own words (" · 48 passed").
//   - A call's file is Orca's NativeChatToolFileTarget, a link with the file link's ways
//     (links/NativeChatToolFileTarget.tsx): a plain click opens it on the Mac, ⌘-click beside the chat in Fire.
'use client';

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ToolOutput, ToolOutputText } from './MessageActions';
import { NativeChatToolFileTarget } from './links/NativeChatToolFileTarget';
import { OrcaDiffCounts, OrcaEditDiffView } from './OrcaEditDiff';
import { homeOfId } from '@elmo/orca-client/offers';
import { editDiffOfCall } from '../../shared/native-chat-edit-diff';
import {
  Brain,
  CaretRight,
  ChatDots,
  Check,
  Eye,
  Folder,
  Globe,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  Plug,
  Robot,
  TerminalWindow,
  Wrench,
  type Icon,
} from '@phosphor-icons/react';

import type { ItemView } from '@elmo/orca-client/companion-api';
import {
  NATIVE_CHAT_ASK_ROW_COPY,
  NATIVE_CHAT_TOOL_ACTIVITY_COPY,
  formatToolDuration,
  formatToolExitCode,
  isNativeChatAskCall,
  isReasoningItem,
  mcpToolIdentity,
  nativeChatAskRunSubject,
  nativeChatReasoningHeadline,
  nativeChatReasoningHeadlineText,
  nativeChatToolIconName,
  nativeChatToolLineLabel,
  nativeChatToolLineView,
  nativeChatToolRowVerb,
  nativeChatToolRunHeader,
  orcaItemText,
  toolCallFromItem,
  type NativeChatAskRowSubject,
  type NativeChatToolIconName,
  type OrcaCallPage,
  type OrcaMcpIdentity,
  type OrcaToolCall,
  type OrcaWebSearchResult,
} from '../../shared/native-chat-tool-run';
import { nativeChatToolRunViewedImages } from '../../shared/native-chat-tool-viewed-images';
import type { NativeChatImageRefBlock } from './media/images/native-chat-image-label';

/** Orca's lucide glyphs, as Phosphor draws them. */
const NATIVE_CHAT_TOOL_GLYPHS: Record<NativeChatToolIconName, Icon> = {
  eye: Eye,
  search: MagnifyingGlass,
  folder: Folder,
  'square-terminal': TerminalWindow,
  pencil: PencilSimple,
  globe: Globe,
  plug: Plug,
  bot: Robot,
  'list-checks': ListChecks,
  wrench: Wrench,
  'message-square-more': ChatDots,
  brain: Brain,
};

/** A reader within this many pixels of the end keeps following new work (Orca's NATIVE_CHAT_FOLLOW_REARM_PX). */
const FOLLOW_REARM_PX = 4;

/** The same fixed glyph slot for known and unknown categories, so rows align. Decorative: words sit beside it. */
export function OrcaToolGlyph({ iconName, failed = false }: { iconName: NativeChatToolIconName; failed?: boolean }) {
  const Glyph = NATIVE_CHAT_TOOL_GLYPHS[iconName];
  return (
    <span className="fm-tool-glyph-slot" data-failed={failed || undefined} data-icon={iconName}>
      <Glyph aria-hidden className="fm-tool-glyph" />
    </span>
  );
}

/** An MCP tool reads "Server / tool"; any other tool, its name. */
function OrcaToolName({ name, mcpIdentity }: { name: string; mcpIdentity?: OrcaMcpIdentity }) {
  const identity = mcpToolIdentity(name, mcpIdentity);
  return identity ? (
    <span title={name} className="fm-tool-name">
      <span className="fm-tool-name-part">{identity.server}</span>
      <span className="fm-tool-name-sep">/</span>
      <span className="fm-tool-name-part fm-tool-name-tool">{identity.tool}</span>
    </span>
  ) : (
    <>{name}</>
  );
}

/** What a web search found: Orca's list of links, in the look of the code box. */
function OrcaSearchResults({ results }: { results: readonly OrcaWebSearchResult[] }) {
  return (
    <ul className="fm-tool-line-command fm-tool-found" data-words="">
      {results.map((hit) => (
        <li key={hit.url}>
          <a href={hit.url} target="_blank" rel="noopener noreferrer" title={hit.url}>
            {hit.title}
            {hit.title !== hit.url ? <span>{hit.url}</span> : null}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Exit code (red when nonzero) and duration, on the line's right. */
function OrcaToolCommandMetadata({ call }: { call: OrcaToolCall }) {
  const duration = formatToolDuration(call.durationMs);
  const exit = formatToolExitCode(call.exitCode);
  if (exit === null && duration === null) {
    return null;
  }
  return (
    <span className="fm-tool-line-meta">
      {exit !== null ? (
        <span className="fm-tool-line-exit" data-nonzero={call.exitCode !== 0 || undefined}>
          {exit}
        </span>
      ) : null}
      {duration ? <span className="fm-tool-line-duration">{duration}</span> : null}
    </span>
  );
}

/** One call: icon · faint verb · target, exit code and duration on the right. Opens to a shortened command. */
export function OrcaToolLine({ call, composerChat, hostedChat }: {
  call: OrcaToolCall; composerChat?: string | null; hostedChat?: string | null;
}) {
  const [opened, setExpanded] = useState<boolean | null>(null);
  const expanded = opened ?? call.refused === true;
  const view = useMemo(() => nativeChatToolLineView(call), [call]);
  const edit = useMemo(() => editDiffOfCall(call), [call]);
  const { label: sharedLabel, failed } = view;
  const outputChat = edit || call.refused ? null : call.detailAvailable ? hostedChat : call.outputChars ? composerChat : null;
  const hasDetail = !!(edit || view.hasDetail || outputChat || call.webSearchResults || call.recordedInput || call.recordedOutput);
  const name = call.name;
  const verb = sharedLabel.verb === null ? null : nativeChatToolRowVerb(sharedLabel.verb);
  const label = { ...sharedLabel, verb };
  // A call opens to its output; its arguments are the row's own words, bar a shortened command.
  const fullCommand = label.commandDetail;
  const commandAlone = label.command && label.verb !== null && label.target.length > 0;

  return (
    <div className="fm-tool-line" data-failed={failed || undefined}>
      <button
        type="button"
        onClick={() => hasDetail && setExpanded(!expanded)}
        className="fm-tool-line-button"
        data-detail={hasDetail || undefined}
        aria-expanded={hasDetail ? expanded : undefined}
      >
        <OrcaToolGlyph iconName={nativeChatToolIconName(name, call.mcpIdentity, call.input)} failed={failed} />
        {label.verb && label.verb !== name ? <span className="fm-tool-sr-only">{name} </span> : null}
        {commandAlone ? (
          // The run's header already says these ran; the row is the command itself.
          <span className="fm-tool-sr-only">{label.verb} </span>
        ) : (
          <span className="fm-tool-line-verb" data-word={label.verb ? 'verb' : 'name'}>
            {label.verb ?? <OrcaToolName name={name} mcpIdentity={call.mcpIdentity} />}
          </span>
        )}
        {label.filePath ? (
          <NativeChatToolFileTarget path={label.filePath} label={label.target} className="fm-tool-line-target" />
        ) : label.target ? (
          <span className="fm-tool-line-target" title={label.title}>
            {label.target}
          </span>
        ) : null}
        {label.command && call.outcome ? <span className="fm-tool-run-counts">· {call.outcome}</span> : null}
        <span className="fm-tool-line-end">
          {edit?.diff.files.length ? <OrcaDiffCounts added={edit.diff.adds} removed={edit.diff.dels} /> : null}
          <OrcaToolCommandMetadata call={call} />
          {hasDetail ? (
            <CaretRight aria-hidden className="fm-tool-line-chevron" data-open={expanded || undefined} />
          ) : null}
        </span>
      </button>
      {edit && expanded ? (
        <div className="fm-tool-line-detail" data-fm-tool-detail>
          <OrcaEditDiffView call={call} edit={edit} chat={composerChat ?? (homeOfId(hostedChat) ? hostedChat : null)} />
        </div>
      ) : hasDetail && expanded ? (
        <div className="fm-tool-line-detail" data-fm-tool-detail>
          {call.webSearchResults ? <OrcaSearchResults results={call.webSearchResults} /> : null}
          {view.hasDetail || call.recordedInput ? <pre className="fm-tool-line-command">{call.recordedInput ?? fullCommand}</pre> : null}
          {call.recordedOutput ? <ToolOutputText {...call.recordedOutput} words={call.refused} /> : null}
          {outputChat ? <ToolOutput key={call.itemId} chat={outputChat} item={call.itemId} printed={call.printed} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Failures counted apart from calls a stop cut short. */
function OrcaToolRunCallCounts({ failed, interrupted }: { failed: number; interrupted: number }) {
  const fill = (template: string, value: number) => template.replace('{{value0}}', String(value));
  const marks = [
    failed > 0
      ? {
          text: fill(NATIVE_CHAT_TOOL_ACTIVITY_COPY.failedCount, failed),
          label: fill(NATIVE_CHAT_TOOL_ACTIVITY_COPY.failedCallsLabel, failed),
        }
      : null,
    interrupted > 0
      ? {
          text: fill(NATIVE_CHAT_TOOL_ACTIVITY_COPY.interruptedCount, interrupted),
          label: fill(NATIVE_CHAT_TOOL_ACTIVITY_COPY.interruptedCallsLabel, interrupted),
        }
      : null,
  ].filter((mark) => mark !== null);
  if (marks.length === 0) {
    return null;
  }
  return (
    // Outside the clamp and on the first line, so narrow panes cannot hide outcomes.
    <span className="fm-tool-run-mark">
      <span aria-label={marks.map((mark) => mark.label).join(', ')} className="fm-tool-run-counts">
        <span aria-hidden> · </span>
        {marks.map((mark) => mark.text).join(', ')}
      </span>
    </span>
  );
}

/** How a lone command's test run went (" · 48 passed"), in the counts' place: its row is the command itself. */
function OrcaToolRunOutcome({ outcome }: { outcome: string }) {
  return (
    <span className="fm-tool-run-mark">
      <span className="fm-tool-run-counts">
        <span aria-hidden> · </span>
        {outcome}
      </span>
    </span>
  );
}

/** An opened run's members in a bounded scroll box, so live work fills it instead of lengthening the page. */
function OrcaToolRunMembers({
  followKey,
  startsAtEnd,
  children,
}: {
  /** How much work the run holds: a reader at the end follows it growing. */
  followKey: number;
  /** A live run opens on what it is doing now; a settled one reads from its top. */
  startsAtEnd: boolean;
  children: ReactNode;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [fades, setFades] = useState({ top: false, bottom: false });
  const followsEndRef = useRef(startsAtEnd);

  // Before paint: follow only if the reader was at the end before the new work.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller && followsEndRef.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }, [followKey]);

  const readPosition = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    const fromEnd = Math.max(0, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
    followsEndRef.current = fromEnd <= FOLLOW_REARM_PX;
    const top = scroller.scrollTop > 1;
    const bottom = fromEnd > 1;
    setFades((current) => (current.top === top && current.bottom === bottom ? current : { top, bottom }));
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content || typeof ResizeObserver === 'undefined') {
      return;
    }
    let roomForDetails = 0;
    const observer = new ResizeObserver(() => {
      let opened = 0;
      for (const detail of content.querySelectorAll<HTMLElement>('[data-fm-tool-detail]')) opened += detail.offsetHeight;
      if (opened !== roomForDetails) {
        roomForDetails = opened;
        // A variable, not state: the box's cap grows with what the reader opened in it.
        scroller.style.setProperty('--fm-tool-opened-detail', `${opened}px`);
      }
      readPosition();
    });
    observer.observe(content);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [readPosition]);

  return (
    <div
      ref={scrollerRef}
      onScroll={readPosition}
      className="fm-tool-run-members"
      data-fade-top={fades.top || undefined}
      data-fade-bottom={fades.bottom || undefined}
    >
      <div ref={contentRef}>{children}</div>
    </div>
  );
}

/** A finished thought among the calls: "Thought for 4s", opening to its words. */
export function OrcaToolRunThought({
  item,
  turnIsWorking = false,
  renderMarkdown = (text) => <div className="fm-tool-thought-plain">{text}</div>,
}: {
  item: ItemView;
  turnIsWorking?: boolean;
  renderMarkdown?: (markdown: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const text = orcaItemText(item);
  if (!text.trim()) {
    return null;
  }
  const label = 'Reasoning';
  const headline = nativeChatReasoningHeadlineText(nativeChatReasoningHeadline(item, { live: turnIsWorking }));
  return (
    <div className="fm-tool-thought">
      <button type="button" className="fm-tool-thought-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {headline === label ? null : <span className="fm-tool-sr-only">{label}: </span>}
        <OrcaToolGlyph iconName="brain" />
        <span className="fm-tool-thought-headline">{headline}</span>
        <CaretRight aria-hidden className="fm-tool-disclosure-chevron" data-open={open || undefined} />
      </button>
      {open ? (
        <div className="fm-tool-thought-body" data-fm-tool-detail>
          {renderMarkdown(text)}
        </div>
      ) : null}
    </div>
  );
}

/** An ask's row: "Awaiting user input:" while it waits, "Asked:" once answered, then the question. */
function OrcaAskRow({ subject, pending }: { subject: NativeChatAskRowSubject | null; pending: boolean }) {
  const [open, setOpen] = useState(false);
  const question = subject?.kind === 'question' ? subject.text : null;
  const questions = subject?.kind === 'questions' ? subject.questions : null;
  const toggles = questions !== null || question !== null;
  // With nothing to name, the label must read as a whole phrase, not end on a colon.
  const label = !pending
    ? NATIVE_CHAT_ASK_ROW_COPY.asked
    : subject === null
      ? NATIVE_CHAT_ASK_ROW_COPY.awaitingUnnamed
      : NATIVE_CHAT_ASK_ROW_COPY.awaiting;
  const text =
    subject === null
      ? null
      : subject.kind === 'question'
        ? subject.text
        : subject.questions.length === 1
          ? NATIVE_CHAT_ASK_ROW_COPY.questionCountOne
          : NATIVE_CHAT_ASK_ROW_COPY.questionCount.replace('{{value0}}', String(subject.questions.length));
  const header = (
    <>
      <OrcaToolGlyph iconName="message-square-more" />
      <span className="fm-tool-ask-label" data-pending={pending || undefined}>
        {label}
      </span>
      {question !== null && toggles && open ? null : <span className="fm-tool-ask-subject">{text}</span>}
      {toggles ? <CaretRight aria-hidden className="fm-tool-disclosure-chevron" data-open={open || undefined} /> : null}
    </>
  );
  return (
    <div className="fm-tool-ask" data-state={pending ? 'awaiting' : 'asked'} aria-live={pending ? 'polite' : undefined}>
      {toggles ? (
        <button type="button" className="fm-tool-ask-row fm-tool-ask-button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {header}
        </button>
      ) : (
        <div className="fm-tool-ask-row">{header}</div>
      )}
      {open && question !== null ? <div className="fm-tool-ask-question">{question}</div> : null}
      {open && questions !== null ? (
        <ol className="fm-tool-ask-questions">
          {questions.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/** What a run shows shows itself: nothing is written above it, the run's line stands under it. */
function RunShown({ children }: { children: ReactNode }) {
  return <div className="fm-tool-run-shown">{children}</div>;
}

type RunEntry = { kind: 'call'; item: ItemView; call: OrcaToolCall } | { kind: 'thought'; item: ItemView };

/**
 * Orca's tool run: one header that sums the calls up ("Read 3 files and ran 2 commands", or a lone call's
 * command), collapsed by default, opening to one line per call with the run's thoughts among them. Rows that
 * are neither calls nor thoughts are ignored. A run of one call draws the same header.
 */
export function OrcaToolRun({
  items,
  activeTurnIsWorking,
  trailing,
  defaultOpen = false,
  renderThought,
  renderMarkdown,
  renderViewedImages,
  renderPage,
  composerChat,
  hostedChat,
}: {
  composerChat?: string | null;
  hostedChat?: string | null;
  items: readonly ItemView[];
  /** The run's turn is still working: its calls stay live (Orca's structured lifecycle). */
  activeTurnIsWorking?: boolean;
  /** Only a working turn's trailing run stays live; omitted means trailing. */
  trailing?: boolean;
  /** Orca's expandSignal; Orca's chat passes false. */
  defaultOpen?: boolean;
  /** Draw a thought among the calls; defaults to OrcaToolRunThought. */
  renderThought?: (item: ItemView) => ReactNode;
  /** Draw a thought's words, as the reasoning row above a reply does; plain text otherwise. */
  renderMarkdown?: (markdown: string) => ReactNode;
  /** Draw the images the run's reads showed the agent; without it they aren't drawn. */
  renderViewedImages?: (images: readonly NativeChatImageRefBlock[]) => ReactNode;
  /** Draw the chart or small page a call brought; without it none is drawn. */
  renderPage?: (page: OrcaCallPage) => ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const entries = useMemo<RunEntry[]>(
    () =>
      items.flatMap((item): RunEntry[] => {
        const call = toolCallFromItem(item);
        if (call) return [{ kind: 'call', item, call }];
        return isReasoningItem(item) ? [{ kind: 'thought', item }] : [];
      }),
    [items],
  );
  const calls = useMemo(
    () => entries.flatMap((entry) => (entry.kind === 'call' ? [entry.call] : [])),
    [entries],
  );
  const header = useMemo(
    () => nativeChatToolRunHeader(calls, { activeTurnIsWorking, trailing }),
    [calls, activeTurnIsWorking, trailing],
  );
  const { asks, live, callCount, sentence, latestCallLabel, iconName, succeeded, failedCallCount, interruptedCallCount } =
    header;
  const hasAskCall = asks.length > 0;
  const showsHeader = !hasAskCall || callCount > 0;
  const outcome = !live && calls.length === 1 && nativeChatToolLineLabel(calls[0]!).command ? calls[0]!.outcome : undefined;
  const viewedImages = useMemo(() => nativeChatToolRunViewedImages(calls), [calls]);

  if (calls.length === 0) {
    return null;
  }

  return (
    <div className="fm-tool-run" data-state={live ? 'live' : 'settled'}>
      {/* Without opening the run: the charts and small pages its calls brought, and the images the agent saw. */}
      <RunShown>
        {renderPage ? calls.map((call) => call.page && <Fragment key={call.itemId}>{renderPage(call.page)}</Fragment>) : null}
        {renderViewedImages && viewedImages.length > 0 ? renderViewedImages(viewedImages) : null}
      </RunShown>
      {hasAskCall ? <OrcaAskRow subject={nativeChatAskRunSubject(asks)} pending={header.askIsActive} /> : null}
      {!showsHeader ? null : (
        <div className="fm-tool-run-head">
          {/* One header across live and settled states; the summary's line height aligns marks and wrapped text. */}
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className="fm-tool-run-button"
            aria-expanded={open}
            aria-live="polite"
            data-state={live ? 'live' : 'settled'}
          >
            {iconName ? (
              <span className="fm-tool-run-mark">
                <OrcaToolGlyph iconName={iconName} />
              </span>
            ) : null}
            {/* Keep the collapsed header bounded; the line carries the full command. */}
            <span className="fm-tool-run-sentence" data-live={live || undefined}>
              {sentence}
            </span>
            {outcome ? <OrcaToolRunOutcome outcome={outcome} /> : <OrcaToolRunCallCounts failed={failedCallCount} interrupted={interruptedCallCount} />}
            {/* Mark only stated success after settlement; idle gaps between live calls are not completion. */}
            {!live && succeeded ? (
              <span className="fm-tool-run-mark">
                <Check aria-hidden className="fm-tool-run-check" />
              </span>
            ) : null}
            {latestCallLabel ? (
              <span className="fm-tool-run-mark fm-tool-run-latest-slot">
                <span className="fm-tool-run-latest">{latestCallLabel}</span>
              </span>
            ) : null}
            <span className="fm-tool-run-mark">
              <CaretRight aria-hidden className="fm-tool-disclosure-chevron" data-open={open || undefined} />
            </span>
          </button>
        </div>
      )}
      {open && showsHeader ? (
        <OrcaToolRunMembers followKey={entries.length} startsAtEnd={live}>
          {entries.map((entry) => {
            if (entry.kind === 'thought') {
              return (
                <div key={`thought:${entry.item.itemId}`} className="fm-tool-run-aside">
                  {renderThought ? (
                    renderThought(entry.item)
                  ) : (
                    <OrcaToolRunThought item={entry.item} turnIsWorking={activeTurnIsWorking} renderMarkdown={renderMarkdown} />
                  )}
                </div>
              );
            }
            return isNativeChatAskCall(entry.call) ? null : <OrcaToolLine key={entry.item.itemId} call={entry.call} composerChat={composerChat} hostedChat={hostedChat} />;
          })}
        </OrcaToolRunMembers>
      ) : null}
    </div>
  );
}

/**
 * An image operation (Orca v1.4.301's `image-operation` message: Codex's "Viewed image", or a generation status):
 * work the agent did, drawn as a line in the run's header look with the eye glyph, under the image as a
 * run's viewed images have it. Nothing opens, so it is not a button.
 */
export function OrcaImageOperationRow({
  text,
  images,
  renderViewedImages,
}: {
  text: string;
  images: readonly NativeChatImageRefBlock[];
  renderViewedImages?: (images: readonly NativeChatImageRefBlock[]) => ReactNode;
}) {
  return (
    <div className="fm-tool-run" data-state="settled" data-image-operation="">
      <RunShown>{renderViewedImages && images.length > 0 ? renderViewedImages(images) : null}</RunShown>
      <div className="fm-tool-run-head">
        <div className="fm-tool-run-button" data-static="">
          <span className="fm-tool-run-mark">
            <OrcaToolGlyph iconName="eye" />
          </span>
          <span className="fm-tool-run-sentence">{text}</span>
        </div>
      </div>
    </div>
  );
}
