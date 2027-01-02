// Fire host file: Fire's conversation transcript with Orca's row
// kinds. Adapted from Fire's own components/ConversationTranscript.tsx (the binding: labels, the one
// runtime, speech playback, unwitnessed rows, holding, notices, the empty state) and
// shared/transcript-widgets/TranscriptPane.tsx (follow-the-foot, load earlier, the live activity anchored
// under the newest round, the session hint lines); those lifted files are unchanged.
//
// What differs from Fire's pane: its "Activity" disclosure of native-work rows gives way to Orca's kinds,
// laid out by orca/shared/native-chat-transcript-layout.ts from each row's Orca item:
//   the turn bar ("Working for 12s", "Worked for 3m 12s", which folds the settled turn's work), reasoning
//   ("Thought for 4s"), grouped tool calls, notices and dividers, and the inter-agent card.
// Operator and agent prose stay Fire's SpeakerTurn, with Fire's speech playback, reading cue and holding.
// A message's images are Orca's strip (NativeChatImageAttachments), in SpeakerTurn's media
// slot above the words and at the top of an inter-agent card's body, read through the engine's image route for
// this chat (named by the agent's /runtime-doors/<id> endpoint); the viewer's words go to the lifecycle toast.
// The stored files an operator message names (`@path` into Orca's store) are Orca's buttons
// after its words (NativeChatTextAttachments, SpeakerTurn's attachments slot); one opens Orca's text preview, read
// through the engine for this chat. Paths as text are ugly, so the row shows its words without
// those `@path`s (Orca leaves them in); the row's own words are unchanged, only what SpeakerTurn draws.
// Agent-side media, Orca's way. The images a tool run's reads showed the agent are Orca's strip
// over the run's line; a markdown image in any of the pane's markdown (prose, reasoning, notices, cards) is Orca's
// inline image with the viewer, through Fire's MarkdownView host hook (MarkdownViewHostContext). Both read through the
// engine's image route for this chat, which serves only what the chat names.
// Replay per message. Every reply row carries its own message's speech control (the engine
// names each phrase's message; use-message-speech-playback.ts keys the projection by it), so Play under a message
// plays that message; phrases named only by their turn keep one control on the turn's last reply row, as before.
// While a reply sounds, its control carries the playback line (speech-line/SpeechLine.tsx):
// a segment per sentence to drag along, the sentence lit in the text, release to play from it.
// Code in the chat: a finished edit is a line in its tool run that opens to its diff, and a turn that changed
// files gets Orca's "N changed files +a −d" card under its reply (OrcaTurnDiffCard), drawn in Fire's own DiffView;
// Fire's Settings hides the card for every app (Chat → Turn diffs, html[data-fire-hide-turn-diffs]).
// Path links: a path in an agent's words, plain text or inline code, links once the chat's host finds it, as in
// Orca (links/NativeChatFilePathLinks.tsx): the agent's replies, reasoning and notices, as Orca's linkifyFilePaths; the
// person's own words stay as written. One checker per chat, asked again when a turn ends.
// Subagents (Orca v1.4.301): the rows Orca writes when an agent starts a subagent draw as Orca's subagent row in Fire's
// task-row look (OrcaSubagentRow.tsx), never as their frozen sentence; one that would sit right on top of its turn's
// reply draws inside it, under the reply's header (native-chat-transcript-layout.ts, `lead`). The subagent's own
// rows are not drawn in this chat, as in Orca. An image operation ("Viewed image") is a work line with its image
// (OrcaImageOperationRow), and a message this chat handed another chat is Orca's event row (OrcaNoticeRow, 'request').
'use client';

import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { memo, useCallback, useEffect, useLayoutEffect, useContext, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { agentDisplayLabel, type AgentEndpoint, type AgentView, type Turn } from '@/lib/domain/types';
import type { SessionRuntimeState } from '@/lib/domain/session-runtime-state';
import type { MessagePlaybackProjection } from '@/lib/voice/message-playback';
import {
  ActivityReadout,
  ActivityStrip,
  MarkdownView,
  MissionsStrip,
  SpeakerTurn,
  SpeechPlaybackControls,
  SubagentTree,
  ThinkingPanel,
  TranscriptEmptyState,
  type Mission,
  type SessionRuntimeState as PaneRuntimeState,
  type Turn as PaneTurn,
  type TurnHolding,
  type TurnPlaybackControl,
  type UnconfirmedTurnControl,
} from '@/shared/transcript-widgets';
import { fileRawUrl } from '@elmo/files/files-api';
import { MarkdownViewHostContext } from '@/shared/transcript-widgets/MarkdownView';
import { SpeechButton } from '@/shared/transcript-widgets/SpeakerTurn';
import { FOOT_THRESHOLD_PX, useFollowTheFoot } from '@/shared/web-ui';
import { orcaJournalItems, type ItemView } from '@elmo/orca-client/companion-api';
import { orcaTranscriptLayout, type LayoutClassifiers, type LayoutEntry } from './orca/shared/native-chat-transcript-layout';
import { QUIET_ANSWER_COPY } from './orca/shared/bot-quiet-result';
import { isBotChat, subscribeBotRegistry } from '@elmo/orca-client/bot-space-facts';
import { reasoningFacts } from './orca/shared/native-chat-turn-status';
import { chatAction } from '@elmo/orca-client/chat-requests';
import { ArrowCounterClockwise, ArrowUp, Play, Stop, X } from '@phosphor-icons/react';
import { liveBackgroundTaskNotice, noticeOfItem, pullRequestsNotice, usageLimitSentence, type OrcaBackgroundTaskRun } from './orca/shared/native-chat-notice';
import { structuredAgentLabel, switchingAccountsLabel, usageLimitSwitchHold } from '@elmo/orca-chat/generated/chat.js';
import { MessageCopy, UserMessageFold } from './orca/components/native-chat/MessageActions';
import { heardOf, imagesOfItem, speechTurnIdByReplyRow, type HeardState, type OrcaTurn, type RowImage } from './orca-transcript';
import './heard-rows.css';
import { NativeChatImageAttachments, type ImageSourceOf } from './orca/components/native-chat/media/images/NativeChatImageAttachments';
import { SpeechLine } from './speech-line/SpeechLine';
import { FloatingSpeech } from './speech-line/FloatingSpeech';
import { ensureAudioContext, stepMessage } from '@/shared/voice-web/playback-authority';
import { NATIVE_CHAT_MARKDOWN_IMAGE_HOST, NativeChatMarkdownImageOwnerContext, type NativeChatMarkdownImageOwner } from './orca/components/native-chat/media/images/NativeChatMarkdownImage';
import { NativeChatTextAttachments, NativeChatTextAttachmentScope, hasNativeChatTextAttachments } from './orca/components/native-chat/media/text/NativeChatTextAttachments';
import { withoutStoreAttachmentRefs } from './orca/shared/native-chat-text-attachment-references';
import { ChatFindOpenContext } from '@elmo/side-pane/ChatNavigator';
import { OrcaLiveContext, useOrcaComposer, type LiveChildWork, type LiveJournal } from '@elmo/orca-client/orca-live';
import type { LiveCrews } from '@elmo/orca-client/crew';
import { chatIdOfEndpoint, chatImageUrl } from '@elmo/orca-client/attachments-api';
import { homeOfId } from '@elmo/orca-client/offers';
import { stripAgentMarkers } from '@/shared/transcript-widgets/types';
import { ChatAppPage, ChatVisuals } from './orca/components/native-chat/media/visuals/ChatVisuals';
import { ResultFiles } from './orca/components/native-chat/media/results/ResultFiles';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { cutTurnIds, keptScrollTop } from './keep-place';
import { agentMessageOfItem } from './orca/shared/agent-message-presentation';
import { fileUriToFilesystemPath } from './orca/shared/native-chat-href-routing';
import { workRunSegments, type OrcaCallPage } from './orca/shared/native-chat-tool-run';
import { OrcaReasoningRow, OrcaTurnBar } from './orca/components/native-chat/OrcaTurnRows';
import { OrcaImageOperationRow, OrcaToolRun } from './orca/components/native-chat/OrcaToolRun';
import { OrcaTurnDiffCard } from './orca/components/native-chat/OrcaEditDiff';
import { isOrcaEditItem, orcaTurnDiff } from './orca/shared/native-chat-edit-diff';
import { chatTitleText } from '@elmo/orca-client/chat-title';
import { displayCrewReferenceText } from '@elmo/orca-client/crew-reference';
import { useHandoffProgress } from './orca/components/native-chat/useHandoffProgress';
import type { OrcaNotice } from './orca/shared/native-chat-notice';
import { OrcaNoticeRow, OrcaSwitchingAccountsLine } from './orca/components/native-chat/OrcaNoticeRow';
import { OrcaSubagentRun } from './orca/components/native-chat/OrcaSubagentRow';
import { subagentFoldKeyOfItem } from './orca/shared/native-chat-subagents';
import { TranscriptBox } from './orca/components/native-chat/TranscriptBox';
import { copyError } from '@elmo/ui/copy-error';
import { NoticeBox } from '@elmo/ui/NoticeLine';
import { OrcaAgentMessageCard } from './orca/components/native-chat/OrcaAgentMessageCard';
import { useNativeChatOlderHistoryAutoload } from './orca/components/native-chat/viewport/history/use-native-chat-older-history-autoload';
import { NativeChatOlderHistoryRow } from './orca/components/native-chat/viewport/history/NativeChatOlderHistoryRow';
import { RequestButton } from './orca/components/native-chat/prompts/RequestCard';
import { NativeChatFileLinkExistenceProvider, NativeChatFilePathLinks } from './orca/components/native-chat/links/NativeChatFilePathLinks';

export type OrcaConversationTranscriptProps = {
  agent: AgentView;
  turns: Turn[];
  /** The chat's Orca items (ItemView, with `orca`): what the row kinds are read from. */
  items: readonly ItemView[];
  freshSession: boolean;
  /** What the empty transcript says; absent, the chat is known to be empty ("Send the first message…"). */
  emptyLine?: string;
  runtime: SessionRuntimeState;
  missions: Mission[];
  allAgents: AgentView[];
  conversationKey?: string | null;
  /** What the reader's place belongs to: a new one opens at the foot and starts older history afresh. Defaults to
   * `conversationKey`; a split pane passes its chat, so the pane's focus (live or watched) never moves the reader. */
  placeKey?: string | null;
  onResendUnwitnessed?: (rowId: string) => void;
  onRewind?: (itemId: string) => void;
  onDismissUnwitnessed?: (rowId: string) => void;
  speechPlaybackByTurn?: Readonly<Record<string, MessagePlaybackProjection>>;
  onPlaySpeech?: (turnId: string) => void;
  onPauseSpeech?: () => void;
  onResumeSpeech?: () => void;
  onSkipSpeech?: (turnId: string) => void;
  loadEarlier?: { load: () => void; loading: boolean } | null;
  holdingByRow?: ReadonlyMap<string, TurnHolding>;
  deviceNotices?: readonly { code?: string | null; text: string }[];
  /** The last thing in the transcript's scroll content, below the latest turn and its hints (the live
   * pane's queued messages, ChatFloor.tsx). It grows the content, so a reader at the foot stays there. */
  foot?: ReactNode;
  /** A Not sent row's Send, into this pane's chat. */
  onSendHeard?: (rowId: string) => Promise<unknown>;
  /** a Not sent row's Discard: the row and its waiting words are gone. */
  onDiscardHeard?: (rowId: string) => Promise<unknown>;
};

const renderMarkdown = (markdown: string) => <MarkdownView>{markdown}</MarkdownView>;

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/** Live words: the rehype step that puts a listening row's tentative tail (the end of its words, the engine's
 *  `tentative`) in its own span, for the lighter tone (heard-rows.css). `tails`: the tail now, then the one before (a
 *  growing message draws its newest words a frame later). Only where the block's words and the drawn text both end
 *  with it; otherwise the row draws as it did, in one tone. */
export function tentativeTail(tails: readonly string[]) {
  return (tree: HastNode, file: { value?: unknown }) => {
    const source = String(file.value ?? '').trimEnd();
    const tail = tails.find((candidate) => candidate && source.endsWith(candidate));
    if (!tail) return;
    const texts: { node: HastNode; parent: HastNode }[] = [];
    const walk = (node: HastNode) => node.children?.forEach((child) => (
      child.type === 'text' ? texts.push({ node: child, parent: node }) : walk(child)));
    walk(tree);
    const drawn = texts.map(({ node }) => node.value ?? '').join('');
    const end = drawn.trimEnd().length;
    if (!drawn.slice(0, end).endsWith(tail)) return;
    const start = end - tail.length;
    let offset = 0;
    for (const { node, parent } of texts) {
      const value = node.value ?? '';
      const at = offset;
      offset += value.length;
      const from = Math.max(start, at) - at;
      const to = Math.min(end, at + value.length) - at;
      if (from >= to) continue;
      const parts: HastNode[] = [];
      if (from > 0) parts.push({ type: 'text', value: value.slice(0, from) });
      parts.push({ type: 'element', tagName: 'span', properties: { className: ['fm-heard-tentative'] },
        children: [{ type: 'text', value: value.slice(from, to) }] });
      if (to < value.length) parts.push({ type: 'text', value: value.slice(to) });
      parent.children!.splice(parent.children!.indexOf(node), 1, ...parts);
    }
  };
}

/** Live words: an operator row's prose, its tentative tail (while it is heard) drawn lighter. Every operator row has
 *  one, with or without a tail, so a row that settles or becomes Orca's keeps its elements. */
function HeardTail({ tail, children }: { tail: string | undefined; children: ReactNode }) {
  const host = useContext(MarkdownViewHostContext);
  const previous = useRef(tail);
  const before = previous.current;
  useEffect(() => { previous.current = tail; }, [tail]);
  const value = useMemo(() => (tail ? {
    ...host,
    rehypePlugins: [...(host?.rehypePlugins ?? []), [tentativeTail, before && before !== tail ? [tail, before] : [tail]]],
  } : host) as typeof host, [host, tail, before]);
  return <MarkdownViewHostContext.Provider value={value}>{children}</MarkdownViewHostContext.Provider>;
}

/** A heard row's state word (SpeakerTurn's status slot). Orca's own row has none. */
const HEARD_STATUS: Record<HeardState, { word: string; tone: 'muted' | 'live' | 'error' }> = {
  listening: { word: 'listening', tone: 'live' },
  sending: { word: 'sending', tone: 'muted' },
  sent: { word: 'sending', tone: 'muted' },
  answered: { word: 'answered', tone: 'muted' },
  unsent: { word: 'not sent', tone: 'muted' }, // what went wrong says it in the box under the words
};

/** Words that did not go out, at the live edge: why, when there is a why (a held one-word reply has none), in Fire's box
 *  for what went wrong (NoticeBox), and two round icon buttons, the speech controls' own: Send (arrow up: the words alone, into this pane's chat) and
 *  Discard (x: the row and its words are gone). Left alone, they go in front of the next message in their chat. */
function HeardUnsent({ reason, held, onSend, onDiscard }: {
  reason?: string; held?: boolean; onSend?: () => Promise<unknown>; onDiscard?: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const act = (run?: () => Promise<unknown>) => run ? async () => {
    setBusy(true);
    try { await run(); } finally { setBusy(false); }
  } : undefined;
  const buttons = <>
    {onSend ? <SpeechButton label="Send" glyph={ArrowUp} disabled={busy} onClick={act(onSend)} /> : null}
    {onDiscard ? <SpeechButton label="Discard" glyph={X} disabled={busy} onClick={act(onDiscard)} /> : null}
  </>;
  return (
    <div className="fm-heard-unsent" role="group" aria-label="Not sent">
      {reason && !held ? <NoticeBox tone="error" actions={buttons}><span className="fm-heard-reason">{reason}</span></NoticeBox> : buttons}
    </div>
  );
}

const EMPTY_NOTICES: readonly { code?: string | null; text: string }[] = [];

export const ORCA_CLASSIFIERS: LayoutClassifiers = {
  isNotice: (item) => noticeOfItem(item) !== null,
  isAgentMessage: (item) => agentMessageOfItem(item) !== null,
  toolSegments: (items, working) => workRunSegments(items, { working }),
  isEdit: isOrcaEditItem,
  subagentKey: subagentFoldKeyOfItem,
};

/** Fire's ConversationTranscript binding (the sovereign path), drawing Orca's rows. */
export function OrcaConversationTranscript({
  agent,
  turns,
  items,
  freshSession,
  emptyLine,
  runtime,
  missions,
  allAgents,
  conversationKey = null,
  placeKey,
  onResendUnwitnessed,
  onRewind,
  onDismissUnwitnessed,
  speechPlaybackByTurn,
  onPlaySpeech,
  onPauseSpeech,
  onResumeSpeech,
  onSkipSpeech,
  loadEarlier = null,
  holdingByRow,
  deviceNotices = EMPTY_NOTICES,
  foot = null,
  onSendHeard,
  onDiscardHeard,
}: OrcaConversationTranscriptProps) {
  const labelFor = useMemo(() => {
    const byEndpoint = new Map(allAgents.map((a) => [a.endpoint, agentDisplayLabel(a)]));
    if (!byEndpoint.has(agent.endpoint)) byEndpoint.set(agent.endpoint, agentDisplayLabel(agent));
    return (endpoint: AgentEndpoint) => byEndpoint.get(endpoint) ?? endpoint;
  }, [allAgents, agent]);
  const runtimeBySpeaker = useMemo(() => ({ [agent.endpoint]: runtime }), [agent.endpoint, runtime]);
  // Audio replay: each reply row's own message; else, for phrases named only by their turn, one
  // control per Orca turn on its last reply row (orca-transcript.ts).
  const speechTurnIdByRow = useMemo(() => speechTurnIdByReplyRow(turns), [turns]);
  const speechChatId = chatIdOfEndpoint(agent.endpoint);
  const playbackForTurn = useCallback(
    (rowId: string): TurnPlaybackControl | null => {
      const turnId = speechPlaybackByTurn?.[rowId] ? rowId : speechTurnIdByRow.get(rowId) ?? rowId;
      const playback = speechPlaybackByTurn?.[turnId];
      if (!playback || !onPlaySpeech || !onPauseSpeech || !onResumeSpeech || !onSkipSpeech) return null;
      return {
        ...playback, play: () => onPlaySpeech(turnId), pause: onPauseSpeech, resume: onResumeSpeech, skip: () => onSkipSpeech(turnId),
        ...(conversationKey ? { next: () => { stepMessage(conversationKey, turnId, 1); } } : {}),
        ...(conversationKey ? { line: <SpeechLine conversationKey={conversationKey} chatId={speechChatId} messageKey={turnId} /> } : {}),
      };
    },
    [conversationKey, onPauseSpeech, onPlaySpeech, onResumeSpeech, onSkipSpeech, speechChatId, speechPlaybackByTurn, speechTurnIdByRow],
  );
  // The reply sounding now (playing or paused): the floating player's, and the arrows'. One at a time.
  const soundingKey = useMemo(() => {
    for (const [key, playback] of Object.entries(speechPlaybackByTurn ?? {})) {
      if (playback.state === 'playing' || playback.state === 'paused') return key;
    }
    return null;
  }, [speechPlaybackByTurn]);
  // While a reply sounds, → is its next phrase and ← the one before; in a text field the arrows stay with the text.
  // speech.step (the window as data): this transcript answers it from anywhere while a reply sounds; a
  // speech line answers it first when it has the key (SpeechLine.tsx).
  useScopedCommands('sounding reply', () => null, {
    'speech.step': { description: 'Step the reply that is sounding to its next phrase (direction 1) or the one before (-1), as → and ← do.',
      properties: { direction: { type: 'number', description: '1: the next phrase; -1: the one before.' } }, required: ['direction'],
      run: (args, context) => {
        const direction = Number(args.direction) < 0 ? -1 : 1;
        if (!soundingKey || !conversationKey) return fail('unavailable', 'No reply is sounding.');
        if (context.key && (isTextField(context.key.target) || document.querySelector('dialog[open]'))) return fail('unavailable', 'The arrows stay with the text.');
        ensureAudioContext();
        stepMessage(conversationKey, soundingKey, direction);
        return ok({ said: direction > 0 ? 'The next phrase.' : 'The phrase before.' });
      } },
  }, { anywhere: true, enabled: !!soundingKey && !!conversationKey });
  const floatingPlayback = soundingKey ? playbackForTurn(soundingKey) : null;

  const unconfirmedForTurn = useCallback(
    (rowId: string): UnconfirmedTurnControl | null => {
      if (!onResendUnwitnessed || !onDismissUnwitnessed) return null;
      return { resend: () => onResendUnwitnessed(rowId), dismiss: () => onDismissUnwitnessed(rowId) };
    },
    [onDismissUnwitnessed, onResendUnwitnessed],
  );
  const holdingForTurn = useCallback((rowId: string): TurnHolding | null => holdingByRow?.get(rowId) ?? null, [holdingByRow]);
  const runtimeOwnsTurn = turns.some((turn) => runtime.turnId !== undefined && turn.turnId === runtime.turnId && turn.runtime);
  // This device's own notices are what it lost (the microphone).
  const troubles = useMemo(() => deviceNotices.map((notice) => ({ ...notice, level: 'warn' })), [deviceNotices]);

  return (
    <OrcaTranscriptPane
      turns={turns}
      items={items}
      chatId={chatIdOfEndpoint(agent.endpoint)}
      conversationKey={conversationKey}
      placeKey={placeKey}
      labelFor={labelFor}
      runtimeBySpeaker={runtimeBySpeaker}
      notices={[...troubles, ...(runtimeOwnsTurn ? [] : runtime.notices)]}
      progress={runtimeOwnsTurn ? null : runtime.progress}
      missions={missions}
      emptyState={<ConversationEmptyState agent={agent} freshSession={freshSession} line={emptyLine} />}
      playbackForTurn={playbackForTurn}
      floatingPlayback={floatingPlayback ? { messageKey: soundingKey!, playback: floatingPlayback } : null}
      unconfirmedForTurn={unconfirmedForTurn}
      holdingForTurn={holdingByRow ? holdingForTurn : undefined}
      loadEarlier={loadEarlier}
      onRewind={onRewind}
      foot={foot}
      onSendHeard={onSendHeard}
      onDiscardHeard={onDiscardHeard}
    />
  );
}

type PaneProps = {
  turns: readonly PaneTurn[];
  items: readonly ItemView[];
  /** The Orca chat these rows are from, for its images; null draws them as label-only chips. */
  chatId?: string | null;
  labelFor: (endpoint: AgentEndpoint) => string;
  runtimeBySpeaker: Readonly<Record<AgentEndpoint, PaneRuntimeState>>;
  notices: readonly { code?: string | null; text: string }[];
  progress: string | null;
  missions: readonly Mission[];
  emptyState: ReactNode;
  loadEarlier: { load: () => void; loading: boolean } | null;
  playbackForTurn?: (turnId: string) => TurnPlaybackControl | null;
  onRewind?: (itemId: string) => void;
  /** The sounding reply's controls, again, floating above the composer while its own line is out of view. */
  floatingPlayback?: { messageKey: string; playback: TurnPlaybackControl } | null;
  unconfirmedForTurn?: (rowId: string) => UnconfirmedTurnControl | null;
  holdingForTurn?: (rowId: string) => TurnHolding | null;
  conversationKey: string | null;
  /** OrcaConversationTranscriptProps.placeKey; `conversationKey` when not given. */
  placeKey?: string | null;
  /** Drawn last in the scroll content (OrcaConversationTranscriptProps.foot). */
  foot?: ReactNode;
  /** A Not sent row's Send and Discard (OrcaConversationTranscriptProps.onSendHeard, onDiscardHeard). */
  onSendHeard?: (rowId: string) => Promise<unknown>;
  onDiscardHeard?: (rowId: string) => Promise<unknown>;
};

/** Right at the foot: the part pixels a browser rounds a scroll by. */
const VIEW_FOOT_PX = 4;
/** How long after a move WebKit's answer to it can still come. */
const ECHO_MS = 1000;
const HANDS = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'] as const;

/**
 * Fire: keep a reader who was at the foot there when the transcript grows without a row change.
 *
 * Fire's follow policy (follow-the-foot.ts, lifted, unchanged) re-runs only when its signals change, from a
 * passive effect. A chat's Play controls arrive a moment after its rows, from the
 * speech list; late layout (fonts, code) can grow it too. A scroll event dispatched in the frame between that
 * growth and the effect reads "scrolled away" and disengages the follow, so a freshly opened chat stopped
 * 70-150 px short of its newest reply. This observes the content and, when the viewport was at the foot
 * BEFORE the growth (the height it had then), puts it back at the foot. A reader who scrolled up is left alone.
 * The view itself changes too: the message box arrives after the chat and takes 160-180 px from it, and grows with what is
 * typed. That hid the newest lines, an approval among them, in the same way; so the view's own height is watched as well.
 * There only a reader right at the foot is kept at it: one who pulled the chat up a little, as a finger does while the
 * phone's keyboard goes, keeps the place it was pulled to.
 * The assignment fires a scroll at the foot, which re-engages Fire's policy.
 * WebKit can answer it with a place short of the foot: its scrolling still has the sizes of a moment ago, those of a
 * layout in between when an answer grows several times at once. That is no reader scrolling up, so a scroll to somewhere
 * between where the foot just was and where it is now is put at the foot once more, once for each move, and never after
 * the reader's own hand. Of a chat that had nothing to scroll yet only the very top counts: after a reload the page puts a
 * chat back at the row that was being read (page-follow.ts), which lies between.
 */
function useStayAtFootOnGrowth<T extends HTMLElement>(threshold = FOOT_THRESHOLD_PX): {
  ref: (node: T | null) => void;
  /** Someone else just placed the scroll for this growth (Load earlier): measure from here, don't follow it. */
  rebase: () => void;
} {
  const detach = useRef<(() => void) | null>(null);
  const viewportRef = useRef<HTMLElement | null>(null);
  const before = useRef({ content: 0, view: 0 });
  const ref = useCallback(
    (content: T | null) => {
      detach.current?.();
      detach.current = null;
      const viewport = content?.parentElement ?? null;
      viewportRef.current = viewport;
      if (!content || !viewport || typeof ResizeObserver === 'undefined') return;
      before.current = { content: viewport.scrollHeight, view: viewport.clientHeight };
      const observer = new ResizeObserver((changed) => {
        const after = viewport.scrollHeight;
        const slack = changed.some((entry) => entry.target === content) ? threshold : VIEW_FOOT_PX;
        const wasEnd = before.current.content - before.current.view;
        const wasAtFoot = wasEnd - viewport.scrollTop <= slack;
        before.current = { content: after, view: viewport.clientHeight };
        if (!wasAtFoot || finding()) return;
        const from = Math.max(0, Math.min(viewport.scrollTop, wasEnd));
        viewport.scrollTop = after;
        if (viewport.scrollTop - from > VIEW_FOOT_PX) left = [...left.filter(recent), { place: from, at: performance.now() }];
      });
      let left: { place: number; at: number }[] = [];
      const recent = (one: { at: number }) => performance.now() - one.at < ECHO_MS;
      const finding = () => viewport.parentElement?.hasAttribute('data-chat-find-open');
      const onScroll = () => {
        if (!left.length || viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= VIEW_FOOT_PX || finding()) return;
        const top = viewport.scrollTop;
        const echo = left.findLast(({ place, at }) => recent({ at }) && (place > 0 ? top >= place - VIEW_FOOT_PX : top <= VIEW_FOOT_PX));
        if (!echo) return;
        left = left.filter((one) => one !== echo);
        viewport.scrollTop = viewport.scrollHeight;
      };
      const onHand = () => { left = []; };
      viewport.addEventListener('scroll', onScroll, { passive: true });
      for (const hand of HANDS) viewport.addEventListener(hand, onHand, { passive: true });
      observer.observe(content);
      observer.observe(viewport);
      detach.current = () => {
        observer.disconnect();
        viewport.removeEventListener('scroll', onScroll);
        for (const hand of HANDS) viewport.removeEventListener(hand, onHand);
      };
    },
    [threshold],
  );
  const rebase = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport) before.current = { content: viewport.scrollHeight, view: viewport.clientHeight };
  }, []);
  return { ref, rebase };
}

/**
 * Fire: "Load earlier" keeps your place, as Orca's transcript does ("the virtualizer preserves
 * position", use-native-chat-older-history-autoload.ts @ ccd4592). The button sits at the very top, where the
 * browser's own scroll anchoring does not apply, so the older page used to land with the view still at 0: you were
 * thrown to the oldest row just loaded and the one you were reading went 10,000 px down. Before the load the
 * viewport's height and scroll are marked; when the rows grow, the scroll moves down by what was added.
 */
function useKeepPlaceOnLoadEarlier(rowCount: number, loading: boolean, placed: () => void) {
  const content = useRef<HTMLElement | null>(null);
  const mark = useRef<{ height: number; top: number; rows: number } | null>(null);
  const before = useCallback(() => {
    const viewport = content.current?.parentElement;
    mark.current = viewport ? { height: viewport.scrollHeight, top: viewport.scrollTop, rows: rowCount } : null;
  }, [rowCount]);
  useLayoutEffect(() => {
    const kept = mark.current;
    const viewport = content.current?.parentElement;
    if (!kept || !viewport) return;
    if (rowCount > kept.rows) {
      viewport.scrollTop = keptScrollTop(kept, viewport.scrollHeight);
      placed(); // the stay-at-foot observer measures from this place, so it doesn't read the jump as "at the foot"
      mark.current = null;
    } else if (!loading) {
      mark.current = null; // the load ended with nothing older
    }
  }, [rowCount, loading, placed]);
  return { content, before };
}

/** This chat's part of Orca's live streams: what the pane draws from them. */
type LiveSlices = {
  handoffProgress: OrcaNotice | null;
  composerChat: string | null;
  childWork: LiveChildWork | undefined;
  liveCrew: LiveCrews[string] | undefined;
  journal: LiveJournal | undefined;
  /** Orca's status for this chat: the turn its `usageLimitSwitch` names, and its agent. */
  switchTurn: string | null;
  statusAgent: string | null;
};

/** Fire's TranscriptPane, with Orca's row kinds in place of the "Activity" disclosure. It reads Orca's live streams here
 * and hands the body its own chat's part, so a frame about another chat (any chat's status or journal, several a second
 * while agents work, more when focus moves between panes) does not draw this transcript's rows again. */
export function OrcaTranscriptPane(props: PaneProps) {
  const live = useContext(OrcaLiveContext);
  const chatId = props.chatId ?? null;
  const composer = useOrcaComposer(chatId);
  const lifecycle = useChatLifecycle();
  const progress = useHandoffProgress(lifecycle?.liveTabs ? chatId : undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handoffProgress = useMemo(() => progress, [progress?.tone, progress?.text]);
  return (
    <TranscriptPaneBody
      {...props}
      handoffProgress={handoffProgress}
      composerChat={composer ? chatId : null}
      childWork={chatId ? live.childWork[chatId] : undefined}
      liveCrew={chatId ? live.crew[chatId] : undefined}
      journal={chatId ? live.journals?.[chatId] : undefined}
      switchTurn={(chatId ? live.statuses.get(chatId)?.usageLimitSwitch?.turnItemId : null) ?? null}
      statusAgent={(chatId ? live.statuses.get(chatId)?.agent : null) ?? null}
    />
  );
}

const TranscriptPaneBody = memo(function TranscriptPaneBody({
  handoffProgress,
  composerChat,
  childWork,
  liveCrew,
  journal,
  switchTurn,
  statusAgent,
  turns,
  items,
  chatId = null,
  labelFor,
  runtimeBySpeaker,
  notices,
  progress,
  missions,
  emptyState,
  loadEarlier,
  playbackForTurn,
  floatingPlayback = null,
  unconfirmedForTurn,
  holdingForTurn,
  conversationKey,
  placeKey: givenPlaceKey,
  onRewind,
  foot = null,
  onSendHeard,
  onDiscardHeard,
}: PaneProps & LiveSlices) {
  const placeKey = givenPlaceKey === undefined ? conversationKey : givenPlaceKey;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((turnItemId: string) => {
    setExpanded((was) => {
      const next = new Set(was);
      if (next.has(turnItemId)) next.delete(turnItemId);
      else next.add(turnItemId);
      return next;
    });
  }, []);
  const finding = useContext(ChatFindOpenContext);
  const signals = useRef<readonly unknown[]>([turns, items, notices, progress, runtimeBySpeaker]);
  if (!finding) signals.current = [turns, items, notices, progress, runtimeBySpeaker];
  const viewportRef = useFollowTheFoot<HTMLElement>({
    signals: signals.current,
    anchorKey: placeKey,
  });
  const stay = useStayAtFootOnGrowth<HTMLDivElement>();
  const keepPlace = useKeepPlaceOnLoadEarlier(turns.length, loadEarlier?.loading ?? false, stay.rebase);
  const stayRef = stay.ref;
  const floatingViewport = useCallback(() => keepPlace.content.current?.parentElement ?? null, [keepPlace.content]);
  const contentRef = useCallback((node: HTMLDivElement | null) => {
    keepPlace.content.current = node;
    stayRef(node);
  }, [keepPlace.content, stayRef]);
  // Older history loads by itself near the top, Orca's way, in place of Fire's "Load earlier" button;
  // each load keeps your place: the scroll mark (keepPlace.before), and the turn the window cuts through stays open, so
  // the page that brings its turn item does not fold the rows being read (cutTurnIds). Orca's button comes back only
  // when auto-loading stops.
  const showOlderHistory = loadEarlier !== null && turns.length > 0;
  const beforeOlderPage = () => {
    keepPlace.before();
    const cut = cutTurnIds(turns, items);
    if (cut.length) setExpanded((was) => (cut.every((id) => was.has(id)) ? was : new Set([...was, ...cut])));
  };
  const olderHistory = useNativeChatOlderHistoryAutoload({
    scrollRoot: () => keepPlace.content.current?.parentElement ?? null,
    historyKey: placeKey ?? '',
    hasMore: showOlderHistory,
    loadingEarlier: loadEarlier?.loading ?? false,
    progress: items.length,
    loadEarlier: () => loadEarlier?.load(),
    onBeforeLoad: beforeOlderPage,
  });

  // Fire: the live speaker's activity goes under its latest incomplete row inside the newest operator round.
  const anchorByEndpoint = useMemo(() => {
    let out: Record<AgentEndpoint, string> = {};
    for (const turn of turns) {
      if (turn.speaker === 'operator') {
        out = {};
        continue;
      }
      if (turn.complete || turn.activity) continue;
      out[turn.speaker.endpoint] = turn.id;
    }
    return out;
  }, [turns]);
  const unanchored = useMemo(
    () =>
      Object.keys(runtimeBySpeaker).filter(
        (endpoint) =>
          !anchorByEndpoint[endpoint] &&
          !turns.some(
            (turn) =>
              turn.speaker !== 'operator' &&
              turn.speaker.endpoint === endpoint &&
              turn.runtime &&
              runtimeBySpeaker[endpoint]!.turnId !== undefined &&
              turn.runtime.turnId === runtimeBySpeaker[endpoint]!.turnId,
          ),
      ),
    [runtimeBySpeaker, anchorByEndpoint, turns],
  );

  const otherApp = homeOfId(chatId) !== null;
  const botChat = useSyncExternalStore(subscribeBotRegistry, () => isBotChat(chatId), () => false);
  // Orca 1.4.309: while another saved account may take a usage-limit turn over, that turn is held (no bar, no limit
  // row) and the switching line says so where Orca's turn activity goes (NativeChatMessageList.tsx :384-386).
  const latestTurn = journal?.latestTurn;
  const switchHold = useMemo(() => switchTurn === null ? null : usageLimitSwitchHold({
    items: orcaJournalItems(items),
    latestTurn,
    usageLimitSwitch: { turnItemId: switchTurn },
  }), [switchTurn, items, latestTurn]);
  const heldTurn = switchHold?.turnItemId ?? null;
  const layout = useMemo(
    () => orcaTranscriptLayout(turns, items, { expanded, classify: ORCA_CLASSIFIERS, botChat, heldTurn, unansweredBars: otherApp }),
    [turns, items, expanded, botChat, heldTurn, otherApp],
  );
  useEffect(() => {
    const viewport = floatingViewport();
    const reveal = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      setExpanded((before) => before.has(id) ? before : new Set([...before, id]));
    };
    viewport?.addEventListener('fire:reveal-chat-match', reveal);
    return () => viewport?.removeEventListener('fire:reveal-chat-match', reveal);
  }, [floatingViewport]);
  // Path links: a turn's end may have made or moved files, so the chat's paths are asked about again then (Orca).
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [continuing, setContinuing] = useState<string | null>(null);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  const replying = turns.some((turn) => turn.speaker !== 'operator' && !turn.complete);

  // A3: Orca's image strip for a message's images, read through the engine for this chat.
  const lifecycle = useChatLifecycle();
  // The small tools on a message and a notice (copy, fold, dismiss) are the window's, for any app's chat.
  const toolsChat = lifecycle ? chatId : null;
  const notify = lifecycle?.notify;
  const imageSrc = useMemo<ImageSourceOf | null>(() => (chatId ? (block) => {
    const path = block.path ?? (block.url?.startsWith('file://') ? fileUrlPath(block.url) : undefined);
    return path ? chatImageUrl(chatId, path) : null;
  } : null), [chatId]);
  const mediaFor = (images: readonly RowImage[] | undefined) =>
    images?.length ? <NativeChatImageAttachments blocks={images} imageSrc={imageSrc} onNotice={notify} /> : null;
  // A8: what a tool run's reads showed the agent, under its header; markdown images through the MarkdownView hook.
  const viewedImagesFor = (images: readonly RowImage[]) => (
    <NativeChatImageAttachments blocks={images} imageSrc={imageSrc} onNotice={notify} className="fm-media-strip-run" />
  );
  const pageFor = (page: OrcaCallPage) => chatId ? <ChatAppPage key={page.version} chat={chatId} page={page} /> : null;
  const markdownImageOwner = useMemo<NativeChatMarkdownImageOwner>(
    () => ({ localImageSrc: chatId ? (path) => chatImageUrl(chatId, path) : null,
      localVideoSrc: chatId ? (path) => fileRawUrl(chatId, path) : null, onNotice: notify }),
    [chatId, notify],
  );
  // A6: Orca's buttons for the stored files an operator's words name.
  const filesFor = (content: string, files: readonly string[] | undefined) =>
    files?.length || hasNativeChatTextAttachments(content) ? <NativeChatTextAttachments content={content} files={files} sessionId={chatId ?? null} onNotice={notify} /> : null;

  const stopTask = chatId && journal && childWork?.supportsTaskStop === true
    ? (task: OrcaBackgroundTaskRun) => {
      if (!childWork.tasks?.some((row) => row.id === task.taskId && row.stoppable !== false)) return null;
      return <button className="fm-transcript-action" type="button" title="Stop background task" aria-label="Stop background task"
        disabled={stopping.has(task.taskId)} onClick={async () => {
          setStopping((before) => new Set([...before, task.taskId]));
          try {
            const result = await chatAction<{ cancelled: boolean }>(chatId, 'tasks/stop', { taskId: task.taskId });
            if (!result.cancelled) throw new Error();
          } catch {
            notify?.('Not stopped');
          } finally {
            setStopping((before) => new Set([...before].filter((id) => id !== task.taskId)));
          }
        }}><Stop aria-hidden /></button>;
    } : undefined;
  const drawnTasks = useMemo(() => {
    if (!childWork?.supportsTaskStop) return new Set<string>();
    return new Set(layout.flatMap((entry) => entry.kind === 'notice'
      ? noticeOfItem(entry.item, { childWork })?.tasks?.map((task) => task.taskId) ?? [] : []));
  }, [childWork, layout]);
  const liveTasksNotice = journal ? liveBackgroundTaskNotice(childWork, drawnTasks) : null;

  const renderEntry = (entry: LayoutEntry) => {
    switch (entry.kind) {
      case 'turn-bar':
        return (
          <OrcaTurnBar
            key={entry.key}
            startedAt={entry.bar.startedAt}
            clockAt={entry.bar.clockAt}
            workedSeconds={entry.bar.workedSeconds}
            verdict={entry.bar.verdict}
            expanded={entry.expanded}
            onToggleExpanded={entry.foldable ? () => toggle(entry.bar.turnItemId) : undefined}
          />
        );
      case 'reasoning':
        return (
          <NativeChatFilePathLinks key={entry.key} streaming={entry.live}>
            <OrcaReasoningRow markdown={entry.item.text ?? ''} facts={reasoningFacts(entry.item)} turnIsWorking={entry.live} renderMarkdown={renderMarkdown} />
          </NativeChatFilePathLinks>
        );
      case 'tool-run':
        return <OrcaToolRun key={entry.key} items={entry.items} activeTurnIsWorking={entry.live} trailing={entry.trailing} renderMarkdown={renderMarkdown} renderViewedImages={viewedImagesFor} renderPage={pageFor} composerChat={composerChat} hostedChat={chatId} />;
      case 'notice': {
        const event = noticeOfItem(entry.item, { childWork });
        const source = lifecycle?.liveTabs && event?.forkedFrom?.sourceName;
        const notice = source && event ? { ...event, text: event.text.replace(source, chatTitleText(source)) } : event;
        const noticeKey = `${placeKey}:${entry.item.itemId}:${entry.item.revision}`;
        if (!notice || dismissed.has(noticeKey)) return null;
        const turnItemId = entry.item.turnItemId;
        const canContinue = chatId && turnItemId && journal?.latestTurn?.itemId === turnItemId &&
          journal.latestTurn.turn.state === 'interrupted' && entry.item.orca?.body.orcaStop;
        const continueAction = canContinue && notice.look === 'line' ? (
          <RequestButton disabled={continuing === turnItemId}
            onClick={async () => {
              setContinuing(turnItemId);
              try {
                const result = await chatAction<{ outcome?: string }>(chatId, 'continue-interrupted', { turnItemId });
                if (result.outcome !== 'continued' && result.outcome !== 'pending') throw new Error();
              } catch {
                setContinuing(null);
                notify?.('Maybe not continued. Check the chat');
              }
            }}><Play aria-hidden /> Continue</RequestButton>
        ) : null;
        return (
          <NativeChatFilePathLinks key={entry.key}>
            <OrcaNoticeRow notice={notice} renderBody={renderMarkdown} actions={continueAction} stopTask={stopTask}
              onDismiss={toolsChat && notice.look === 'line' && notice.tone && !canContinue ? () => setDismissed((before) => new Set([...before, noticeKey])) : undefined}
              onCopy={toolsChat && notice.look === 'line' && notice.tone === 'error' ? () => copyError([notice.text, notice.detail].filter(Boolean).join('\n'), notify) : undefined} />
          </NativeChatFilePathLinks>
        );
      }
      case 'image-op':
        return (
          <OrcaImageOperationRow key={entry.key} text={entry.item.text ?? ''} images={imagesOfItem(entry.item)}
            renderViewedImages={viewedImagesFor} />
        );
      case 'subagents':
        return (
          <NativeChatFilePathLinks key={entry.key}>
            <OrcaSubagentRun items={entry.items} renderBody={renderMarkdown} />
          </NativeChatFilePathLinks>
        );
      case 'agent-card': {
        const message = agentMessageOfItem(entry.item, liveCrew, { includeOrchestrationPayload: !lifecycle?.liveTabs });
        return message ? <OrcaAgentMessageCard key={entry.key} message={message} renderBody={renderMarkdown} media={mediaFor(imagesOfItem(entry.item))} /> : null;
      }
      case 'turn-diffs': {
        const diff = orcaTurnDiff(entry.items);
        return diff ? <OrcaTurnDiffCard key={entry.key} diff={diff} chat={composerChat ?? (homeOfId(chatId) ? chatId : null)} /> : null;
      }
      case 'pull-requests': {
        const opened = pullRequestsNotice(entry.items);
        return opened ? <OrcaNoticeRow key={entry.key} notice={opened} /> : null;
      }
      case 'work':
        return <SpeakerTurn key={entry.key} turn={entry.turn} labelFor={labelFor} />;
      case 'quiet-answer':
        // Orca's quiet bot answer: no speaker and no marker, the faint words only.
        return <p key={entry.key} className="fm-notice-quiet" data-quiet-answer="">{QUIET_ANSWER_COPY.nothingToReport}</p>;
      case 'row': {
        const originalTurn = entry.turn;
        const content = lifecycle?.liveTabs && originalTurn.speaker === 'operator'
          ? displayCrewReferenceText(originalTurn.content) : originalTurn.content;
        const turn = content === originalTurn.content ? originalTurn : { ...originalTurn, content };
        const endpoint = turn.speaker === 'operator' ? null : turn.speaker.endpoint;
        const runtime = turn.runtime ?? (endpoint ? runtimeBySpeaker[endpoint] : undefined);
        const live = endpoint && runtime && (turn.runtime || anchorByEndpoint[endpoint] === turn.id) ? runtime : undefined;
        // Subagent rows this reply carries (`lead`): under its header, above its words.
        const lead = entry.lead?.length ? (
          <div className="fm-reply-lead">
            {entry.lead.map((rows) => <OrcaSubagentRun key={rows.key} items={rows.items} renderBody={renderMarkdown} />)}
          </div>
        ) : null;
        const activity = live || lead ? (
          <>
            {lead}
            {live && hasActivity(live) && (
              <LiveActivity>
                <SpeakerActivity runtime={live} />
              </LiveActivity>
            )}
            {/* The pane's own notices are at its foot, once; a turn with a runtime of its own keeps its own here. */}
            {live && turn.runtime ? <SessionHint notices={live.notices} progress={null} /> : null}
          </>
        ) : null;
        const files = endpoint === null ? filesFor(turn.content, (turn as OrcaTurn).files) : null;
        // A spoken row's life (heard, sending, answered, not sent) in its eyebrow and its words'
        // tone; Orca's row that settles it has none and keeps its key (the same element: no remount).
        const heard = endpoint === null ? heardOf(turn) : undefined;
        // The files a settled answer hands over, under its words (the window's; the HUD has no viewer beside it).
        const results = endpoint && chatId && lifecycle && entry.answers
          ? <ResultFiles words={turn.content} made={entry.answers} /> : null;
        const visuals = endpoint && chatId && !homeOfId(chatId) && (turn.content.includes('::orca-') ||
          (!turn.complete && /^ {0,3}:/m.test(turn.content))) ? () => (
            <ChatVisuals chat={chatId} text={stripAgentMarkers(turn.content)} streaming={!turn.complete} prose={renderMarkdown} />
          ) : undefined;
        const row = (
          <SpeakerTurn
            key={entry.key}
            turn={files ? { ...turn, content: withoutStoreAttachmentRefs(turn.content) } : turn}
            labelFor={labelFor}
            accentIntent={runtime?.identity?.accentIntent ?? (endpoint ? runtimeBySpeaker[endpoint]?.identity?.accentIntent : undefined)}
            playback={playbackForTurn?.(turn.speechTurnId ?? turn.id)}
            unconfirmed={unconfirmedForTurn?.(turn.id)}
            holding={holdingForTurn?.(turn.id)}
            activity={activity}
            media={mediaFor((turn as OrcaTurn).images)}
            attachments={files}
            renderProse={endpoint === null ? (markdown) => (
              <HeardTail tail={heard?.state === 'listening' ? heard.tentative : undefined}>
                {toolsChat ? <UserMessageFold text={withoutStoreAttachmentRefs(turn.content)}>{markdown}</UserMessageFold> : markdown}
              </HeardTail>
            ) : (markdown) => <>{visuals ? visuals() : markdown}{results}</>}
            status={heard ? HEARD_STATUS[heard.state] : null}
          />
        );
        // The chat navigator (ChatNavigator.tsx): the rail finds each user message by this mark. A
        // plain wrapper (no padding or border), so SpeakerTurn's margin and the layout are unchanged.
        // Path links: an agent's words link their paths (Orca's linkifyFilePaths), once its text has settled.
        const copy = toolsChat && turn.complete && turn.content && !turn.activity && !heard
          ? <MessageCopy text={turn.content} chat={toolsChat} item={turn.id} onNotice={notify} /> : null;
        return endpoint === null ? (
          <div key={entry.key} className={[copy ? 'fm-message-row' : '', heard ? 'fm-heard-row' : ''].join(' ').trim() || undefined}
            data-heard={heard?.state} data-rail-item={turn.id} data-chat-find-item={turn.id}>
            {row}{copy}
            {heard?.state === 'unsent' ? (
              <HeardUnsent reason={heard.reason} held={!!heard.held}
                onSend={onSendHeard ? () => onSendHeard(turn.id) : undefined}
                onDiscard={onDiscardHeard ? () => onDiscardHeard(turn.id) : undefined} />
            ) : null}
            {onRewind && items.some((item) => item.itemId === turn.id && typeof item.sequence === 'number') ?
              <button className="fm-transcript-action fm-rewind-action" type="button" title="Rewind to here" aria-label="Rewind to here"
                onClick={() => onRewind(turn.id)}><ArrowCounterClockwise aria-hidden /></button> : null}
          </div>
        ) : (
          <NativeChatFilePathLinks key={entry.key} streaming={!turn.complete}>
            {lifecycle // the window's; the HUD draws the row alone
              ? <div className={copy ? 'fm-message-row' : undefined} data-chat-find-item={turn.id}>{row}{copy}</div>
              : row}
          </NativeChatFilePathLinks>
        );
      }
    }
  };

  return (
    <NativeChatTextAttachmentScope sessionId={chatId ?? null} onNotice={notify}>
    <NativeChatMarkdownImageOwnerContext.Provider value={markdownImageOwner}>
    <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
    <NativeChatFileLinkExistenceProvider sessionId={chatId ?? null} busy={replying}>
    <section ref={viewportRef} data-other-app={otherApp ? '' : undefined} className="fm-transcript-viewport flex-1 overflow-y-auto bg-[var(--background)]">
      {showOlderHistory ? <NativeChatOlderHistoryRow olderHistory={olderHistory} loadingEarlier={loadEarlier.loading} /> : null}
      <div ref={contentRef} className="compact-transcript-content mx-auto max-w-reading px-6 py-10 sm:px-8 lg:py-14">
        {handoffProgress ? <OrcaNoticeRow notice={handoffProgress} /> : null}
        {missions.length > 0 && <TranscriptBox><MissionsStrip missions={[...missions]} /></TranscriptBox>}
        {turns.length === 0 && layout.length === 0 && !items.some((item) => item.liveTurn) ? emptyState : layout.map(renderEntry)}
        {unanchored.map((endpoint) => (
          <div key={endpoint}>
            {hasActivity(runtimeBySpeaker[endpoint]!) && (
              <LiveActivity>
                <SpeakerActivity runtime={runtimeBySpeaker[endpoint]!} />
              </LiveActivity>
            )}
          </div>
        ))}
        {progress && (
          <LiveActivity>
            <SessionHint notices={[]} progress={progress} />
          </LiveActivity>
        )}
        <SessionHint notices={notices} progress={null} />
        <FloatingSpeech current={floatingPlayback} viewport={floatingViewport} />
        {liveTasksNotice && <OrcaNoticeRow notice={liveTasksNotice} stopTask={stopTask} />}
        {switchHold && statusAgent ? (
          <OrcaSwitchingAccountsLine
            label={switchingAccountsLabel(statusAgent)}
            limit={usageLimitSentence(switchHold.resetsAt !== undefined ? { resetsAt: switchHold.resetsAt } : undefined,
              { agentName: structuredAgentLabel(statusAgent) })}
          />
        ) : null}
        {foot}
      </div>
    </section>
    </NativeChatFileLinkExistenceProvider>
    </MarkdownViewHostContext.Provider>
    </NativeChatMarkdownImageOwnerContext.Provider>
    </NativeChatTextAttachmentScope>
  );
});

/** The local path of a `file://` URL, or undefined. */
function fileUrlPath(url: string): string | undefined {
  try {
    return fileUriToFilesystemPath(new URL(url)) || undefined;
  } catch {
    return undefined;
  }
}

// ── Fire's pieces, as TranscriptPane draws them ──────────────────────────────

function LiveActivity({ children }: { children: ReactNode }) {
  return (
    <details className="mb-3 text-[var(--text-tertiary)]" data-transcript-activity="">
      <summary className="cursor-pointer font-display text-label">Activity</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function hasActivity(runtime: PaneRuntimeState): boolean {
  return !!(runtime.activity || runtime.thoughtLog || runtime.plan?.length || runtime.usage || runtime.subagents.length || runtime.progress);
}

function SpeakerActivity({ runtime }: { runtime: PaneRuntimeState }) {
  return (
    <>
      <TranscriptBox><ActivityStrip runtime={runtime} /></TranscriptBox>
      <TranscriptBox><ThinkingPanel thoughtLog={runtime.thoughtLog} /></TranscriptBox>
      <TranscriptBox><SubagentTree subagents={runtime.subagents} /></TranscriptBox>
      <ActivityReadout runtime={runtime} accentIntent={runtime.identity?.accentIntent} />
      <SessionHint notices={[]} progress={runtime.progress} />
    </>
  );
}

const HINT_LINE =
  'mb-6 border-l-2 border-[var(--accent)] pl-4 font-display text-label uppercase tracking-widest text-[var(--text-secondary)]';

/** What a stop says about itself is whole without its code; every other notice keeps the code that names it. */
const STOP_CODES: ReadonlySet<string> = new Set(['cancel-turn', 'stop-output', 'no_live_turn']);

type SessionNotice = { code?: string | null; text: string; level?: string };
/** A notice that something went wrong (the engine's `warn`: a message not delivered; a lost microphone), not one that informs. */
const wentWrong = (notice: SessionNotice) => notice.level === 'warn' && !(notice.code && STOP_CODES.has(notice.code));

function SessionHint({ notices: all, progress }: { notices: readonly SessionNotice[]; progress: string | null }) {
  const [closed, setClosed] = useState<ReadonlySet<SessionNotice>>(new Set());
  const lifecycle = useChatLifecycle(); // the window's; the HUD draws the box alone
  const wrong = all.filter((notice) => wentWrong(notice) && !closed.has(notice));
  const notices = all.filter((notice) => !wentWrong(notice));
  if (notices.length === 0 && wrong.length === 0 && !progress) return null;
  return (
    <>
      {wrong.map((notice, index) => (
        <TranscriptBox key={`wrong:${index}`}>
          <NoticeBox tone="error" role="alert" onCopy={lifecycle ? () => void copyError(notice.text, lifecycle.notify) : undefined}
            onClose={lifecycle ? () => setClosed((before) => new Set([...before, notice])) : undefined}>{notice.text}</NoticeBox>
        </TranscriptBox>
      ))}
      <div role="status" aria-live="polite" aria-atomic="false">
        {notices.map((notice, index) => (
          <div key={`${notice.code ?? 'notice'}:${index}`} className={HINT_LINE}>
            {[notice.code && STOP_CODES.has(notice.code) ? null : notice.code, notice.text].filter(Boolean).join(' · ')}
          </div>
        ))}
      </div>
      {progress && <div className={HINT_LINE}>{progress}</div>}
    </>
  );
}

/** Fire's words for a conversation with nothing said yet (ConversationTranscript.tsx). */
function ConversationEmptyState({ agent, freshSession, line = 'No messages yet' }: {
  agent: AgentView; freshSession: boolean; line?: string;
}) {
  const offline = agent.profile === null;
  return (
    <TranscriptEmptyState
      // Fire's own words: the lifted pane's "floor" and "intake" are another app's mission language, never a chat's.
      title={offline ? 'Unreachable' : freshSession ? `New session · ${agentDisplayLabel(agent)}` : agentDisplayLabel(agent)}
      body={
        offline
          ? 'The agent isn’t answering'
          : line
      }
    />
  );
}

/** A place the arrows belong to the text: an input, a text area, anything editable. */
function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"]')) return true;
  return (target as HTMLElement).isContentEditable === true;
}
