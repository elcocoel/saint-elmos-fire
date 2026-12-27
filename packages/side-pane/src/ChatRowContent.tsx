import { createContext, forwardRef, useContext, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type RefObject, type ReactNode } from 'react';
import { BellSimple, Circle, SpeakerSimpleHigh } from '@phosphor-icons/react';
import { agentOf } from '@elmo/orca-client/offers';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { HiddenMark } from '@elmo/chat-lifecycle/PanelPieces';
import { useChatContext } from '@elmo/orca-client/chat-facts';
import { agentName, rowState, STATE_WORDS, type RowState, type TreeChat } from '@elmo/orca-client/orca-tree';
import { contextUsageRingReadout, summarizeContextUsage } from '@elmo/transcript/orca/shared/native-chat-context-usage-summary';
import { ChatRowLabel } from './orca/components/agent/ChatRowLabel';
const LIVE_MARKS: readonly RowState[] = ['working', 'blocked', 'waiting', 'failed'];

/** Every working light breathes in step: a light that starts later (a chat that just began working) joins the beat
 *  of those already breathing, instead of pulsing out of phase beside them. */
function useInStep(node: RefObject<HTMLSpanElement | null>, state: RowState, background: boolean) {
  useLayoutEffect(() => {
    const el = node.current;
    if (!el?.getAnimations) return;
    for (const animation of el.getAnimations()) animation.startTime = 0;
  }, [node, state, background]);
}

export function Dot({ state, background = false, detail }: { state: RowState; background?: boolean; detail?: string }) {
  const node = useRef<HTMLSpanElement | null>(null);
  useInStep(node, state, background);
  if (!LIVE_MARKS.includes(state)) return null;
  const label = background && state === 'working' ? 'Working · background task' : STATE_WORDS[state];
  const title = detail ? `${label} · ${detail}` : label;
  return (
    <span
      ref={node}
      className="fm-dot"
      data-s={state}
      data-background={background && state === 'working' ? '' : undefined}
      role={detail ? 'img' : undefined}
      aria-label={detail ? title : undefined}
      title={title}
    />
  );
}

/**
 * Audio replay R2: Fire's queued-audio mark, with Fire's words (from Saint Elmo Systems). The engine marks a chat
 * whose reply finished, while a voice session was open, unseen; selecting it plays it. Fire's
 * accent dot was the working light's colour in most themes, so the mark is a small speaker in the accent.
 */
export function AudioQueuedDot() {
  return (
    <span className="fm-unheard" title="Audio queued — select to play" aria-label="Audio queued">
      <SpeakerSimpleHigh aria-hidden="true" focusable="false" weight="fill" />
    </span>
  );
}

function UnreadCompletionMark({ attention }: { attention: NonNullable<TreeChat['attention']> }) {
  const label = attention.outcome === 'failure' ? 'Unread agent failure' : 'Unread agent completion';
  const title = attention.prompt ? `${label} · ${attention.prompt}` : label;
  return (
    <span className="fm-unheard" role="img" title={title} aria-label={title}>
      <BellSimple aria-hidden="true" focusable="false" />
    </span>
  );
}

/** Orca gives an active state priority, then the unread bell, then the settled state. */
export function ChatActivityMark({ chat }: { chat: TreeChat }) {
  const state = rowState(chat);
  const waiting = state === 'blocked' || state === 'waiting';
  if (state !== 'working' && !waiting && chat.attention?.kind === 'turnCompleted') {
    return <UnreadCompletionMark attention={chat.attention} />;
  }
  const detail = waiting && chat.attention?.kind === 'prompt' ? chat.attention.prompt : undefined;
  return <Dot state={state} background={chat.background} detail={[chat.liveActivityDetail, detail].filter(Boolean).join(' · ') || undefined} />;
}

/** The stroke around a row's logo: how full its chat's context is, as the composer's wheel draws it (its proportion,
 *  its critical threshold and colour); nothing when the chat reports no context. */
export function ContextRing({ filled, critical }: { filled: number; critical: boolean }) {
  return (
    <svg className="fm-context-ring" viewBox="0 0 22 22" aria-hidden="true" focusable="false" data-critical={critical ? '' : undefined}
      style={{ '--fm-context-left': String(1 - filled / 100) } as CSSProperties}>
      <circle className="fm-context-ring-track" cx="11" cy="11" r="10.375" pathLength={1} />
      {filled > 0 ? <circle className="fm-context-ring-fill" cx="11" cy="11" r="10.375" pathLength={1} /> : null}
    </svg>
  );
}

/** Whether a row is on screen (its fold open, scrolled into view): only those read their chat's context. Where nothing
 *  can tell (no IntersectionObserver: tests, a server render), no row reads it, and no stroke is drawn. */
const inView = new Map<Element, (seen: boolean) => void>();
let viewObserver: IntersectionObserver | null = null;
function useInView(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    viewObserver ??= new IntersectionObserver((entries) => {
      for (const entry of entries) inView.get(entry.target)?.(entry.isIntersecting);
    }, { rootMargin: '64px' });
    inView.set(el, setSeen);
    viewObserver.observe(el);
    return () => {
      inView.delete(el);
      viewObserver?.unobserve(el);
    };
  }, [ref]);
  return seen;
}

/** A chat's identity and context, drawn once for every place a chat shows: its agent's logo with the context ring
 *  around it (the side panel's row and a pane's tab communicate a chat the same way). Context reads stay
 *  visibility-limited and use Fire's shared options cache. `seenRef` is the element whose visibility gates the read
 *  (the row, or this mark itself); `markRef` lands on the mark. */
function useGlyphParts({ sessionId, agent, chat }: { sessionId: string; agent: string; chat?: TreeChat }, seenRef: RefObject<Element | null>) {
  const seen = useInView(seenRef);
  const finished = chat?.state === 'done' ? chat.lastActiveAt : undefined;
  const context = useChatContext(sessionId, seen && chat?.selectable === true, finished);
  const usage = context ? summarizeContextUsage(context) : null;
  const ring = usage ? contextUsageRingReadout(usage) : null;
  const contextTitle = ring ? `Context ${ring.used} of ${ring.window} tokens, ${usage!.percentage}% used` : null;
  return { ring, contextTitle };
}

function GlyphMark({ agent, ring, contextTitle, markRef, className, working }: {
  agent: string; working: boolean; ring: ReturnType<typeof contextUsageRingReadout> | null; contextTitle: string | null;
  markRef?: RefObject<HTMLSpanElement>; className?: string;
}) {
  return (
    <span ref={markRef} data-working={working ? '' : undefined} className={className ? `fm-glyph ${className}` : 'fm-glyph'} aria-label={agentName(agent)} title={contextTitle ?? undefined}>
      <AgentIcon agent={agent} />
      {ring ? <ContextRing filled={ring.filled} critical={ring.critical} /> : null}
    </span>
  );
}

export function useChatRowGlyph(chat: { sessionId: string; agent: string; chat?: TreeChat }, ref: RefObject<Element | null>) {
  const { ring, contextTitle } = useGlyphParts(chat, ref);
  return { glyph: <GlyphMark working={chat.chat ? rowState(chat.chat) === 'working' && !chat.chat.background : false} agent={agentOf(chat.sessionId, chat.agent)} ring={ring} contextTitle={contextTitle} />, contextTitle };
}

/** The same mark for a pane's tab: its own element gates the context read. */
export function ChatTabGlyph({ sessionId, agent, chat, className, working }: { sessionId: string; agent: string; chat?: TreeChat; className?: string; working: boolean }) {
  const markRef = useRef<HTMLSpanElement>(null);
  const { ring, contextTitle } = useGlyphParts({ sessionId, agent, chat }, markRef);
  return <GlyphMark working={working} agent={agentOf(sessionId, agent)} ring={ring} contextTitle={contextTitle} markRef={markRef} className={className} />;
}

/** Closed chats retain their identity without an invented live state. */
/** What Orca's agent row shows beside a chat (DashboardAgentRow.tsx), when Orca's organization draws the card: Orca's
 *  dot for every state, its last message on the second line, "+N" for the child agents folded under it, and its model
 *  chip on the title line, left of the time (DashboardAgentRow.tsx:356, worktree-card-compact-agent-row.tsx:212). */
export type OrcaRowFacts = Readonly<{
  dot: string; facts: string | null; children: number | null; model?: string | null;
  /** The row's time ("5m ago"), its tool or status line, and its "interrupted" mark ('user': stopped by the user). */
  time?: string | null; line?: string | null; interrupted?: 'user' | 'other' | null;
  /** The Agents list's unread mark (activity-thread-row.tsx:225). */
  unread?: boolean;
  /** A card's agent row with lineage children (WorktreeCardAgents.tsx: childAgentCount, childAgentsExpanded): its pane
   *  key for the toggle, whether its children are shown, and while they are not, their most urgent live state. */
  childKey?: string; childrenOpen?: boolean; childSignal?: string | null;
}>;

/** Opens or folds a card row's lineage children by its pane key (Orca's toggleLineageParent); stable, so the rows'
 *  facts stay plain data. */
export const OrcaChildToggle = createContext<((key: string) => void) | null>(null);

/** Orca's state dot (AgentStateDot): drawn for every state, named as Orca names it. */
function OrcaAgentDot({ state }: { state: string }) {
  const node = useRef<HTMLSpanElement | null>(null);
  useInStep(node, state as RowState, false);
  return <span ref={node} className="fm-dot" data-s={state} data-orca-dot="" title={state} />;
}

export function ChatRowContent({ sessionId, glyph, title, chat, current = false, orca }: {
  sessionId: string; glyph: ReactNode; title: string; chat?: TreeChat; current?: boolean; orca?: OrcaRowFacts | null;
}) {
  if (orca) return <>
    {glyph}
    <span className="fm-row-text">
      <span className="fm-label">{title}</span>
      {orca.line ? <span className="fm-row-facts" data-orca-step={orca.line}>{orca.line}</span> : null}
      {orca.facts || orca.interrupted ? <span className="fm-row-facts">
        {orca.interrupted ? <span data-orca-interrupted={orca.interrupted}
          aria-label={orca.interrupted === 'user' ? 'Interrupted by user' : 'Interrupted'}>interrupted </span> : null}
        {orca.facts}
      </span> : null}
    </span>
    {orca.children ? <span className="fm-row-children" data-orca-children={orca.children}
      data-orca-children-open={orca.childrenOpen ? '' : undefined}
      title={`${orca.childrenOpen ? 'Hide' : 'Show'} ${orca.children} child agent${orca.children === 1 ? '' : 's'}`}>
      +{orca.children}{!orca.childrenOpen && orca.childSignal ? <OrcaAgentDot state={orca.childSignal} /> : null}
    </span> : null}
    {orca.model ? <span className="fm-trail" data-orca-model={orca.model} title={orca.model}>{orca.model}</span> : null}
    {orca.time ? <span className="fm-trail" data-orca-time={orca.time}>{orca.time}</span> : null}
    {orca.unread ? <Circle weight="fill" className="fm-ws-unread" aria-label="Unread" data-orca-unread="" /> : null}
    {chat?.hiddenInOrca ? <HiddenMark /> : null}
    {chat?.unheard && !current ? <AudioQueuedDot /> : null}
    {orca.dot ? <OrcaAgentDot state={orca.dot} /> : null}
  </>;
  return <>
    {glyph}
    <ChatRowLabel sessionId={sessionId} title={title} />
    {chat?.hiddenInOrca ? <HiddenMark /> : null}
    {chat?.unheard && !current ? <AudioQueuedDot /> : null}
    {chat ? <ChatActivityMark chat={chat} /> : null}
  </>;
}

/** The actual sidebar row, also seated in another app's drawer. Hosts supply actions and optional tree/age slots. */
export const ChatRowButton = forwardRef<HTMLButtonElement, Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  sessionId: string;
  label: string;
  glyph: ReactNode;
  chat?: TreeChat;
  current?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  density?: 'default' | 'compact';
  divided?: boolean;
  /** Orca's organization: the facts Orca's agent row shows, drawn in place of Fire's own. */
  orca?: OrcaRowFacts | null;
}>(function ChatRowButton({ sessionId, label, glyph, chat, current = false, leading, trailing, className, density = 'default', divided = false, orca, onClick, onKeyDown, ...button }, ref) {
  // A card's agent row with children is a tree row, as Orca's is: its "+N" opens or folds them, and so do the arrows.
  const toggleChildren = useContext(OrcaChildToggle);
  const key = orca?.children && orca.childKey && toggleChildren ? orca.childKey : null;
  return (
    <button {...button} ref={ref} type="button" className={className ? `fm-row ${className}` : 'fm-row'}
      aria-expanded={key ? !!orca?.childrenOpen : button['aria-expanded']}
      onClick={(event) => {
        if (key && (event.target as Element).closest?.('[data-orca-children]')) { event.preventDefault(); toggleChildren!(key); return; }
        onClick?.(event);
      }}
      onKeyDown={(event) => {
        if (key && (event.key === 'ArrowRight' ? !orca?.childrenOpen : event.key === 'ArrowLeft' && !!orca?.childrenOpen)) {
          event.preventDefault();
          toggleChildren!(key);
          return;
        }
        onKeyDown?.(event);
      }}
      data-session-id={sessionId} aria-current={current ? 'true' : undefined}
      data-density={density === 'compact' ? density : undefined} data-divided={divided ? '' : undefined}>
      {leading}
      <ChatRowContent sessionId={sessionId} glyph={glyph} title={label} chat={chat} current={current} orca={orca} />
      {trailing}
    </button>
  );
});

