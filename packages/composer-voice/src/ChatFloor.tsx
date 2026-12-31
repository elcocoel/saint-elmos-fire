// fire host file (new; moved out of packages/fire-floor/src/CompanionFloor.tsx so every door draws one chat the same
// way). Fire's conversation pieces, as CompanionFloor drew them:
//   - useFloorVM: Fire's view model for this page, with the tab's audio focus and the engine's mic lease;
//   - ChatFloorPane: one pane's body (ChatPane), the connected chat live or any other chat read-only from its
//     watch feed, one component either way so focus never remounts a transcript, and in the focused pane Fire's foot (ActiveFoot: the turn row, the attention
//     row, the control dock with the composer and voice, the output mute, the chat's voice);
//   - AttentionRow, for a door's own empty state.
// Fire's floor (split panes, tab strips, hand-off) puts ChatFloorPane in each pane; another app's door puts it where its own layout has a chat.
// The code below is CompanionFloor's, moved as it was; only ChatFloorPane and useFloorVM are new wrappers.
// Anything about the state of a chat stays visible in a pane that isn't
// selected: the watched pane draws its own chat's approval card and queued cards in its transcript's foot, as the live
// pane does, from its watch feed, and says its own errors (WatchedPaneState.tsx; Orca draws every split pane's chat).
'use client';

import { CopySimple } from '@phosphor-icons/react';
import { ComposerLine, ComposerLines } from '@elmo/ui/ComposerLine';
import { NoticeLine } from '@elmo/ui/NoticeLine';
import { holdPage } from '@elmo/ui/page-follow';
import { memo, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentView, Turn } from '@/lib/domain/types';
import { EMPTY_SESSION_RUNTIME_STATE } from '@/lib/domain/session-runtime-state';
import { AgentConversationComposer } from '@/components/AgentConversationComposer';
import { OrcaConversationTranscript, type OrcaConversationTranscriptProps } from '@elmo/transcript/OrcaConversationTranscript';
import { ComposerFit } from './ComposerFit';
import { copyOf } from './failure-details';
import { TurnQuiet, useTurnQuietPlayer, withTurnQuietPlayer } from './TurnQuiet';
import { withVoiceHome } from './voice-home';
import './composer-fit.css';
import './field-thumb.css';
import './composer-tail.css';
import { ConvertOfferLine } from './ConvertOfferCard';
import { ComposerAttachments } from './ComposerAttachments';
import { useComposerTextPieces } from './composer-text-pieces';
import { PaneFileDrop } from './PaneFileDrop';
import { useTabAudioFocus } from '@/lib/voice/useTabAudioFocus';
import { controlDockWidgetDescriptor } from '@/shared/control-dock-widgets';
import {
  consentApprovalWidgetDescriptor,
  operatorAskWidgetDescriptor,
  workspaceRequestWidgetDescriptor,
} from '@/shared/conversation-widgets';
import { createWidgetRegistry, WidgetDock } from '@/shared/widget-shell';
import { orcaChatEndpoint, useSwitchBoardWindow } from '@/viewmodels/useSwitchBoardVM';
import { sessionScopeKey } from '@/lib/sessions/session-scope';
import { useChatWatch } from '@elmo/orca-client/useChatWatch';
import { appNameOf, useAppOfChat } from '@elmo/orca-client/homes';
import { ChatRailHost, useChatNavigator, type ChatNavigator } from '@elmo/side-pane/ChatNavigator';
import { OrcaLiveContext, useOrcaComposer } from '@elmo/orca-client/orca-live';
import { chatAction, questionsOfItems, type RecoveryOptions } from '@elmo/orca-client/chat-requests';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { ChatConfirmation, LiveComposer, LiveGoal, LiveQuestions, LiveRecovery, cancelRequest } from './LiveChatControls';
import { heardOf, imagesOfItem, orcaTranscript } from '@elmo/transcript/orca-transcript';
import { useHeardRows } from './heard-rows';
import { agentName, type PlacedChat } from '@elmo/orca-client/orca-tree';
import { VoiceOutputMute } from './VoiceOutputMute';
import { ChatVoicePicker } from './ChatVoicePicker';
import { VoiceBoxesInSettings } from './VoiceBoxes';
import { useDoorLease } from './door-lease';
import { useDictationShortcut } from './dictation-shortcut';
import { useDraftKeeper } from './draft-keeper';
import { useSelectedDraft, useWithSelectedDraft } from './draft-store';
import type { DraftCompositionTarget } from './draft-composition-target';
import { QueuedMessages } from './QueuedMessages';
import { chatWorking } from './chat-working';
import { OrcaDockedTaskList } from '@elmo/transcript/orca/components/native-chat/OrcaDockedTaskList';
import { OrcaApprovalCard } from '@elmo/transcript/orca/components/native-chat/prompts/OrcaApprovalCard';
import { approvalRequest } from '@elmo/transcript/orca/shared/native-chat-approval-request';
import { declineWords, pendingPlan, plannedChanges } from '@elmo/transcript/orca/shared/native-chat-edit-diff';
import { agentOf, homeOfId } from '@elmo/orca-client/offers';
import { PaneAttentionRow, WatchedPaneFoot, answerWatchedApproval } from './WatchedPaneState';
import { useWorkerDock, WorkerChip, WorkerChipRoom } from './WorkerChip';
import { WorkerApprovals } from './WorkerApprovals';
import { AppBox, AppGround } from './native-box/AppBox';
import { useLastWords } from './native-box/last-words';
import { useBoxNow } from './native-box/app-box';

/** Fire's widgets, minus the session rail. */
const FLOOR_WIDGET_REGISTRY = createWidgetRegistry([
  controlDockWidgetDescriptor,
  consentApprovalWidgetDescriptor,
  operatorAskWidgetDescriptor,
  workspaceRequestWidgetDescriptor,
]);

/** The window's view model: the selected draft is read from its store (`useSelectedDraft`), so typing renders the composer alone. */
export type FloorViewModel = ReturnType<typeof useSwitchBoardWindow>;
/** Older pages carry Orca's own timestamps; nothing to remember for them. */
const NO_SEEN_AT: ReadonlyMap<string, string> = new Map();

/** The page's one view model: voice and typing for the lane's chat. `keepsVoice`: the page holds the voice while it is
 *  open, whichever window has focus (the HUD): it keeps the engine's lease, and the tab election, which follows
 *  focus, does not mute it. */
export function useFloorVM(audioEnabled = true, draftTarget?: DraftCompositionTarget, keepsVoice = false): FloorViewModel {
  const tabFocused = useTabAudioFocus();
  const holdsLease = useDoorLease(audioEnabled, keepsVoice); // the engine's mic lease across doors
  const shell = typeof window === 'undefined' ? undefined : window.fireShell;
  const background = shell?.capabilities.includes('voice.background');
  const vm = useSwitchBoardWindow({ draftTarget, audioFocused: audioEnabled && (tabFocused || !!background || keepsVoice) && holdsLease, visible: true });
  const resume = useRef(false);
  useEffect(() => {
    if (!audioEnabled || !background || !holdsLease || !shell) return;
    void shell.send({ type: 'voice.state', active: vm.isListening, muted: vm.micMuted }).catch(() => {});
    const onSleep = () => { resume.current = vm.isListening; if (resume.current) vm.stopListening(); };
    const onWake = () => { if (resume.current) { resume.current = false; void vm.startListening(); } };
    window.addEventListener('fire:mute', vm.toggleMicMuted);
    window.addEventListener('fire:sleep', onSleep);
    window.addEventListener('fire:wake', onWake);
    return () => {
      window.removeEventListener('fire:mute', vm.toggleMicMuted);
      window.removeEventListener('fire:sleep', onSleep);
      window.removeEventListener('fire:wake', onWake);
    };
  }, [shell, audioEnabled, background, holdsLease, vm.isListening, vm.micMuted, vm.toggleMicMuted, vm.startListening, vm.stopListening]);
  // Fire for iPad and iPhone reloads into the Mac's newer page only at a calm moment (@elmo/ui/page-follow): never with
  // the microphone open, a message on its way or a turn working, or a reply speaking.
  const holdsPage = vm.isListening || vm.sending || !!vm.audioInterruptEndpoint;
  useEffect(() => (holdsPage ? holdPage() : undefined), [holdsPage]);
  useDraftKeeper(draftTarget ? { ...vm, selectedOrcaChatId: draftTarget.draftKey } : vm); // a half-typed message survives a reload (Fire keeps drafts; draft-keeper.ts)
  return vm;
}

/** A local draft with its own target, on the same composer and microphone as a chat. */
export function DraftComposer({ target, sending }: { target: DraftCompositionTarget; sending: boolean }) {
  const vm = useFloorVM(true, target);
  const player = useTurnQuietPlayer();
  const { isListening, stopListening } = vm;
  useEffect(() => {
    if (sending && isListening) stopListening();
  }, [sending, isListening, stopListening]);
  return (
    <div className="fm-chat-floor compact-viewport">
      <AttentionRow vm={vm} />
      <ComposerLines>
        <ComposerLine />
        <DraftedComposer vm={withTurnQuietPlayer({ ...vm, sending }, player)} />
      </ComposerLines>
      <ComposerFit />
      <TurnQuiet state={vm.agentLiveState} />
      <VoiceBoxesInSettings pipeline={vm.speechPipeline} onPipelineChange={vm.setSpeechPipeline} sessionId={vm.selectedOrcaChatId} />
    </div>
  );
}

/** Fire's composer with the selected chat's draft: the one part of the window a keystroke renders. */
function DraftedComposer({ vm }: { vm: FloorViewModel }) {
  useComposerTextPieces(useChatLifecycle()?.notify); // Orca's typing behaviours on the field (composer-text-pieces.ts)
  return <AgentConversationComposer vm={useWithSelectedDraft(vm)} />;
}

/** The engine's answer for a chat no connected app lists (engine/fire_engine/lane.py, select). */
const UNLISTED_CHAT = /^no Orca chat (\S+)$/;

export function AttentionRow({ vm }: { vm: FloorViewModel }) {
  // Fire's attention row, as a line: the error and its ×. An error the VM
  // can't clear hides here until the next one.
  const [hidden, setHidden] = useState<string | null>(null);
  // A chat whose app isn't connected has its own line (NotLive): the engine not knowing the chat says nothing more. It
  // stays hidden as the app connects, until the voice's chat is picked again, which clears it.
  const unlisted = UNLISTED_CHAT.exec(vm.error ?? '')?.[1] ?? null;
  const app = useAppOfChat(unlisted);
  const away = unlisted !== null && !app?.connected;
  const known = app !== null;  // not yet: nothing shows, and nothing is settled
  useEffect(() => { if (away && known) setHidden(vm.error); }, [away, known, vm.error]);
  const lifecycle = useChatLifecycle();
  const notify = lifecycle?.notify;
  const copy = lifecycle && vm.selectedOrcaChatId && vm.error // the window's; the HUD has the line alone
    ? <button className="fm-transcript-action" type="button" title="Copy error" aria-label="Copy error"
        onClick={async () => {
          if (!vm.error) return;
          try {
            await navigator.clipboard.writeText(copyOf(vm.error));
            notify?.('Error copied');
          } catch {
            notify?.('Couldn’t copy');
          }
        }}><CopySimple aria-hidden /></button>
    : undefined;
  if (!vm.error || vm.error === hidden || away) return null;
  const close = () => (vm.errorDismissible ? vm.dismissSelectedError() : setHidden(vm.error));
  return <NoticeLine tone="error" className="fm-attention-line" onClose={close} actions={copy}>
    {app ? `This chat is gone from ${app.name}` : vm.error}
  </NoticeLine>;
}

/** A watched chat's feed is down: a line, hidden by its × until the next error. */
function NotLive({ error }: { error: string }) {
  const [hidden, setHidden] = useState<string | null>(null);
  if (error === hidden) return null;
  return <NoticeLine className="fm-attention-line" onClose={() => setHidden(error)}>{`Not live · ${error}`}</NoticeLine>;
}

const EMPTY_MISSIONS: FloorViewModel['missionsForSelected'] = [];

/** The VM's agent view for a chat, or one built the VM's way (useSwitchBoardVM agentViews). */
function watchedAgent(agentViews: FloorViewModel['agentViews'], sessionId: string, chat: PlacedChat | undefined): AgentView {
  const endpoint = orcaChatEndpoint(sessionId);
  const known = agentViews.find((agent) => agent.endpoint === endpoint);
  if (known) return known;
  const label = (chat?.agent && agentName(agentOf(sessionId, chat.agent))) || chat?.title || appNameOf(sessionId);
  return {
    endpoint,
    agentId: sessionId,
    state: { kind: 'live', intent: 'intake' },
    source: 'remote-url',
    label,
    profile: { id: sessionId, label, monogram: label.slice(0, 2).toUpperCase(), capabilities: ['text', 'audio'] },
  };
}

/** A chat's recovery options (rewind, its goal, its history floor): asked once per chat and epoch, while it is not working.
 *  Another app's chat is asked also while it works: the goal it works on can be paused then. */
function useRecoveryOptions(chat: string | null, ready: boolean, epoch?: string, working?: boolean) {
  const [held, setHeld] = useState<{ chat: string; epoch?: string; options: RecoveryOptions } | null>(null);
  useEffect(() => {
    if (!chat || !ready || (working && epoch !== HOME_EPOCH)) return;
    const controller = new AbortController();
    chatAction<RecoveryOptions>(chat, 'recovery-options', undefined, controller.signal)
      .then((options) => { if (!controller.signal.aborted) setHeld({ chat, epoch, options }); }, () => undefined);
    return () => controller.abort();
  }, [chat, ready, epoch, working]);
  return held && held.chat === chat && held.epoch === epoch ? held.options : undefined;
}

function historyFloor(items: readonly ItemView[], epoch?: string, options?: RecoveryOptions) {
  const host = options?.contextFloor;
  const boundary = items.findLast((item) => item.kind === 'status' && item.orca?.body.presentation === 'context-cleared');
  return Math.max(boundary?.sequence ?? 0, host && host.epoch === epoch ? host.sequence : 0);
}

/** The epoch of another app's chat (the engine's `page_of`), and whether it is in a turn: its row says so. */
const HOME_EPOCH = 'home';
const inTurn = (chat?: PlacedChat) => !!chat && ['working', 'waiting', 'blocked'].includes(chat.state);

const NO_ITEMS: readonly ItemView[] = [];
const NO_TURNS: readonly Turn[] = [];

/** The list it was last time while it holds the same items: the view model makes some lists anew on every render. */
function useSameItems<A extends readonly unknown[]>(items: A): A {
  const held = useRef(items);
  const same = held.current.length === items.length && held.current.every((item, index) => item === items[index]);
  useLayoutEffect(() => { if (!same) held.current = items; });
  return same ? held.current : items;
}

/** A pane's rail and transcript, drawn again only when one of its props changes (ChatPane keeps them steady). */
const PaneTranscript = memo(function PaneTranscript({ navigator, findChat, agentKind, working, ...transcript }:
  OrcaConversationTranscriptProps & { navigator: ChatNavigator; findChat?: string; agentKind?: string; working: boolean }) {
  return (
    <ChatRailHost navigator={navigator} findChat={findChat}>
      <OrcaConversationTranscript {...transcript} />
      {/* The chat's to-do list, between the transcript and the message box, as Orca docks it, on the transcript's ground. */}
      <OrcaDockedTaskList key={transcript.conversationKey} items={transcript.items} agent={agentKind} working={working} />
    </ChatRailHost>
  );
});

/**
 * One pane's chat, live or watched. One component for both, so focusing a pane changes its props and never its type:
 * the transcript stays mounted, and the reader's scroll, folds, selection and older pages stay where they were.
 *  - live (the focused pane's chat, the lane's): the VM's rows, with voice, rewind, the approval card and the queue;
 *  - watched (any other): the chat's watch feed, read-only, with its own approval and queued cards.
 * Neither source starts with rows when focus moves: the lane names the newly focused chat before its items come, and the
 * pane that lost focus opens its watch feed again. So a newly focused pane keeps drawing from its watch feed until the
 * lane has the chat's items, and a pane that loses focus keeps the rows it drew until its feed's snapshot comes.
 */
export function ChatPane({ vm, sessionId, chat, live, liveAgent, options }: {
  vm: FloorViewModel;
  sessionId: string | null;
  chat: PlacedChat | undefined;
  live: boolean;
  liveAgent?: AgentView;
  options?: RecoveryOptions;
}) {
  const stream = useContext(OrcaLiveContext);
  const lifecycle = useChatLifecycle();
  const journal = sessionId ? stream.journals?.[sessionId] : undefined;
  const status = sessionId ? stream.statuses.get(sessionId) : undefined;
  // Orca 1.4.309: while another saved account may take the limited turn over, its card steps aside and the
  // transcript's switching line says it (NativeChatInterruptedContinue.tsx :220-223, NativeChatUsageLimitDock.tsx :42-46).
  const usage = status?.usageLimitSwitch && status.usageLimitSwitch.turnItemId === status.usageLimitContinue?.turnItemId
    ? undefined : status?.usageLimitContinue;
  const laneItems = live ? vm.selectedOrcaItems : NO_ITEMS;
  // The watch feed: a watched pane's; when the pane takes focus, it keeps drawing until the lane has the chat's items
  // (or the feed says the chat has none). A pane live from the start reads the lane alone, as the single pane does.
  const [handing, setHanding] = useState(!live);
  const watching = !!sessionId && (!live || (handing && laneItems.length === 0));
  if (handing !== watching) setHanding(watching);
  const fromLane = live && !watching;
  const watch = useChatWatch(watching ? sessionId : null);
  if (live && watching && watch.ready && watch.items.length === 0) setHanding(false);
  const shown = useRef<{ sessionId: string | null; items: readonly ItemView[] }>({ sessionId: null, items: NO_ITEMS });
  const items = fromLane ? laneItems
    : watch.ready ? watch.items
    : shown.current.sessionId === sessionId ? shown.current.items : NO_ITEMS;
  useLayoutEffect(() => { shown.current = { sessionId, items }; });

  const { agentViews } = vm;
  const builtAgent = useMemo(() => watchedAgent(agentViews, sessionId ?? '', chat), [agentViews, sessionId, chat]);
  const agent = live && liveAgent ? liveAgent : builtAgent;
  const watchedAgents = useMemo(() => [agent], [agent]);
  const [paneError, setPaneError] = useState<{ sessionId: string | null; error: string } | null>(null);
  const [rewinding, setRewinding] = useState<{ itemId: string; epoch: string } | null>(null);
  const [rewindPending, setRewindPending] = useState(false);
  const epoch = journal?.cursor?.epoch;
  // Another app's chat has no journal: the engine reads the app's own turns (homes/chat.py `page_of`).
  const otherApps = homeOfId(sessionId) !== null;
  const floor = journal ? historyFloor(items, epoch, options) : 0;
  const navigator = useChatNavigator(sessionId, items, epoch, floor); // the message rail, older pages

  async function rewind() {
    if (!sessionId || !rewinding || rewindPending) return;
    const item = navigator.items.find((item) => item.itemId === rewinding.itemId);
    if (!item) return;
    setRewindPending(true);
    try {
      const result = await chatAction<{ itemId: string; epoch: string }>(sessionId, 'rewind', {
        itemId: item.itemId, expectedEpoch: rewinding.epoch, confirm: true,
      });
      if (!result.epoch || result.itemId !== item.itemId) throw new Error();
      vm.setSelectedDraft((draft) => {
        const images = imagesOfItem(item).flatMap((image) => image.path ?
          [{ path: image.path, name: image.path.split('/').pop() || 'Image' }] : []);
        return {
          ...draft,
          value: [draft.value, item.text ?? ''].filter(Boolean).join('\n\n'),
          attachments: [...draft.attachments, ...images.filter((image) =>
            !draft.attachments.some((attached) => attached.path === image.path))],
        };
      });
      document.querySelector<HTMLTextAreaElement>('.se-text-composer-widget textarea')?.focus();
    } catch {
      lifecycle?.notify?.('Didn’t rewind');
    } finally {
      setRewindPending(false);
      setRewinding(null);
    }
  }
  // Live, from the lane: older pages go in front of the VM's own rows (they end before its window).
  const olderTurns = useMemo(
    () => (fromLane && navigator.older.length ? orcaTranscript(navigator.older, agent.endpoint, { working: false, seenAt: NO_SEEN_AT }) : []),
    [fromLane, navigator.older, agent.endpoint],
  );
  const laneTurns = useMemo(
    () => {
      if (!fromLane) return null;
      const visible = floor > 0 ? new Set(navigator.items.map((item) => item.itemId)) : null;
      // J (voice-input fix): the rows Fire draws while it hears the person are not Orca's items; past a context-cleared
      // boundary they used to be filtered out with the history before it.
      const selected = visible ? vm.selectedTranscript.filter((row) => visible.has(row.id) || !!heardOf(row)) : vm.selectedTranscript;
      return olderTurns.length ? [...olderTurns, ...selected] : selected;
    },
    [fromLane, floor, olderTurns, navigator.items, vm.selectedTranscript],
  );
  // Else from the watch feed (or the rows last drawn, until it has its snapshot).
  const watchRows = useMemo(
    () => (fromLane ? NO_TURNS : orcaTranscript(navigator.items, agent.endpoint, { working: watch.working, seenAt: watch.seenAt })),
    [fromLane, navigator.items, watch.working, watch.seenAt, agent.endpoint],
  );
  // Words that began in this pane stay with it after another pane was clicked: still growing, sent,
  // or Not sent (heard-rows.ts). From the lane, the VM draws them itself.
  const watchTurns = useHeardRows(vm, fromLane ? '' : sessionId ?? '', watchRows, fromLane ? NO_ITEMS : navigator.items, watch.seenAt, watch.queue);
  const { sendHeard: sendHeardTo, discardHeard: discardHeardIn } = vm;
  const sendHeard = useCallback((rowId: string) => sendHeardTo(sessionId ?? '', rowId), [sendHeardTo, sessionId]);
  const discardHeard = useCallback((rowId: string) => discardHeardIn(sessionId ?? '', rowId), [discardHeardIn, sessionId]);
  const turns = laneTurns ?? watchTurns;
  const placeKey = sessionId ?? vm.conversationKey;
  // With no rows to draw: the chat is empty only when the lane or the feed has said so. Until then, its app isn't
  // connected yet, or its text is on its way.
  const known = !sessionId || (fromLane ? vm.selectedOrcaChatId === sessionId : watch.ready && !watch.error);
  const app = useAppOfChat(known ? null : sessionId);
  const emptyLine = known ? undefined : app && !app.connected ? `This chat opens when ${app.name} is connected.` : '';

  // Everything the rail and transcript take keeps its identity while what it comes from is unchanged, so PaneTranscript
  // draws again only for this pane's own reasons, not for every commit of the window's view model (a focus change makes
  // about eight: every row of both transcripts drew in each).
  const cursorEpoch = otherApps ? HOME_EPOCH : journal?.cursor?.epoch;
  const canRewind = !!(live && cursorEpoch && options?.rewind?.supported && !status?.rewindBlockedReason
    && status?.status !== 'working' && status?.status !== 'attention' && !(otherApps && inTurn(chat)));
  const onRewind = useCallback((itemId: string) => { if (cursorEpoch) setRewinding({ itemId, epoch: cursorEpoch }); }, [cursorEpoch]);
  const { hasEarlierTranscript, loadEarlierTranscript, loadingEarlierTranscript } = vm;
  const laneEarlier = useMemo(() => (live && hasEarlierTranscript ? { load: loadEarlierTranscript, loading: loadingEarlierTranscript } : null),
    [live, hasEarlierTranscript, loadEarlierTranscript, loadingEarlierTranscript]);
  // QueuedMessages reads these of the view model, no more.
  const { selectedQueue, steerTarget, sendQueued, deleteQueued, resumeQueue, markAlternateSend, stoppingTurn, readSelectedDraft,
    selectedOrcaChatId, setSelectedDraft } = vm;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const queueVM = useMemo(() => vm, [selectedQueue, steerTarget, sendQueued, deleteQueued, resumeQueue, markAlternateSend, stoppingTurn,
    readSelectedDraft, selectedOrcaChatId, setSelectedDraft]);
  const { pendingConsent, answerConsent } = vm;
  // Orca's requests come with its journal; another app's questions are on the chat's own items.
  const paneItems = live ? laneItems : watch.items;
  const requestItems = useMemo(() => (journal || !otherApps ? journal?.requestItems : questionsOfItems(paneItems)),
    [journal, otherApps, paneItems]);
  const pendingApproval = live ? requestItems?.find((request) =>
    request.body.kind === 'approval' && request.itemId === pendingConsent?.requestId) : undefined;
  const consentChanges = useMemo(() => plannedChanges(navigator.items, pendingConsent?.requestId), [navigator.items, pendingConsent?.requestId]);
  const consentRequest = useMemo(() => approvalRequest(navigator.items, pendingConsent?.requestId), [navigator.items, pendingConsent?.requestId]);
  const consentPlan = useMemo(() => pendingPlan(navigator.items, pendingConsent?.requestId), [navigator.items, pendingConsent?.requestId]);
  const consentWords = useMemo(() => declineWords(navigator.items, pendingConsent?.requestId), [navigator.items, pendingConsent?.requestId]);
  const notify = lifecycle?.notify;
  const onPaneError = useCallback((error: string | null) => setPaneError(error ? { sessionId, error } : null), [sessionId]);
  // The words beside a no, from either pane's card. An app that takes them only as a message gets the answer first; should that
  // message not go, the words wait in the chat's message box.
  const { drafts } = vm;
  const onWords = useCallback(async (itemId: string, optionId: string, words: string) => {
    if (!sessionId) return;
    const answer = await answerWatchedApproval(sessionId, itemId, optionId, words);
    const problem = answer.ok ? answer.unsent : answer.error;
    if (answer.ok && problem) {
      const scope = sessionScopeKey(orcaChatEndpoint(sessionId), sessionId);
      drafts.update((all) => {
        const draft = drafts.selected(scope);
        return { ...all, [scope]: { ...draft, value: [draft.value, words].filter(Boolean).join('\n\n') } };
      });
    }
    if (live) { if (problem) notify?.(problem); } else onPaneError(problem ?? null);
    if (!answer.ok) throw new Error(answer.error);
  }, [sessionId, drafts, live, notify, onPaneError]);
  // Orca 1.4.309's worker chip, over the transcript's end while the chat has work (WorkerChip.tsx); the transcript keeps
  // the chip's footprint free at its end.
  const workerDock = useWorkerDock(sessionId, navigator.items);
  const chipShown = !!(sessionId && workerDock?.shown);
  const liveFoot = useMemo(() => (live ? (
    <>
      {sessionId && (journal || otherApps) ? <LiveGoal chat={sessionId} items={navigator.items} options={options} /> : null}
      {sessionId && usage ? <LiveRecovery key={JSON.stringify([sessionId, usage.turnItemId, usage.resetsAt])}
        chat={sessionId} usage={usage} /> : null}
      {pendingConsent ? (
        <OrcaApprovalCard key={pendingConsent.requestId} consent={pendingConsent} request={consentRequest} changes={consentChanges} plan={consentPlan} words={consentWords}
          onAnswer={answerConsent} onWords={(choice, words) => onWords(pendingConsent.requestId, choice, words)}
          onCancel={sessionId && pendingApproval ? async () => {
            try { await cancelRequest(sessionId, pendingApproval)(); }
            catch (error) { notify?.(error instanceof Error ? error.message : `${appNameOf(sessionId)} didn’t cancel this`); throw error; }
          } : undefined} />
      ) : null}
      <QueuedMessages vm={queueVM} />
      {chipShown ? <WorkerChipRoom /> : null}
    </>
  ) : null), [live, sessionId, journal, navigator.items, options, usage, pendingConsent, consentRequest, consentChanges, consentPlan, consentWords, onWords, answerConsent, pendingApproval, notify, queueVM, chipShown]);
  const watchedFoot = useMemo(() => (!live && sessionId ? (
    <>
      <LiveQuestions chat={sessionId} requests={requestItems} />
      <WatchedPaneFoot
        sessionId={sessionId}
        requests={requestItems}
        queue={watch.queue}
        working={watch.working}
        items={watch.items}
        actionable={watch.actionable}
        onWords={onWords}
        onError={onPaneError}
      />
      {chipShown ? <WorkerChipRoom /> : null}
    </>
  ) : null), [live, sessionId, requestItems, watch.queue, watch.working, watch.items, watch.actionable, onWords, onPaneError, chipShown]);
  const missions = useSameItems(vm.missionsForSelected);
  const deviceNotices = useSameItems(vm.selectedDeviceNotices);
  return (
    <>
      {!live && watch.error ? <NotLive key={sessionId} error={watch.error} /> : null}
      <PaneAttentionRow error={!live && paneError?.sessionId === sessionId ? paneError.error : null} onDismiss={() => setPaneError(null)} />
      <PaneTranscript
        navigator={navigator}
        findChat={live && lifecycle ? sessionId ?? undefined : undefined} // the window's; the HUD has no find
        items={navigator.items}
        onRewind={canRewind ? onRewind : undefined}
        loadEarlier={navigator.loadEarlier ?? laneEarlier}
        agent={agent}
        agentKind={sessionId && chat?.agent ? agentOf(sessionId, chat.agent) : undefined}
        working={chatWorking(chat, live ? status?.status === 'working' : watch.working)}
        turns={turns}
        freshSession={live && vm.freshSessionId !== null}
        emptyLine={emptyLine}
        runtime={live ? vm.runtime : EMPTY_SESSION_RUNTIME_STATE}
        missions={live ? missions : EMPTY_MISSIONS}
        allAgents={live ? vm.agentViews : watchedAgents}
        conversationKey={live ? vm.conversationKey : `watch:${sessionId}`}
        placeKey={placeKey}
        onResendUnwitnessed={live ? vm.resendUnwitnessedTurn : undefined}
        onDismissUnwitnessed={live ? vm.dismissUnwitnessedTurn : undefined}
        speechPlaybackByTurn={live ? vm.speechPlaybackByTurn : undefined}
        onPlaySpeech={live ? vm.playMessageSpeech : undefined}
        onPauseSpeech={live ? vm.pauseMessageSpeech : undefined}
        onResumeSpeech={live ? vm.resumeMessageSpeech : undefined}
        onSkipSpeech={live ? vm.skipMessageSpeech : undefined}
        holdingByRow={live ? vm.selectedRowHolding : undefined}
        deviceNotices={live ? deviceNotices : undefined}
        onSendHeard={sessionId ? sendHeard : undefined}
        onDiscardHeard={sessionId ? discardHeard : undefined}
        // The transcript's newest items, below the latest turn and inside its scroll, so
        // nothing in the dock moves when they come. First the approval the running turn waits on (Orca's
        // approval card in the inter-agent card's language,
        // OrcaApprovalCard.tsx, with Fire's behaviour: the same choices, its answer route, the spoken yes and no,
        // gone once Orca resolves it); then Orca's queued messages (QueuedMessages.tsx; the dock's row
        // above the composer is left to the state). A watched pane's are from its watch feed.
        foot={live ? liveFoot : watchedFoot}
      />
      {chipShown && sessionId && workerDock ? <WorkerChip key={sessionId} sessionId={sessionId} plan={workerDock} /> : null}
      {rewinding && <ChatConfirmation title="Rewind to here?" action="Rewind" pending={rewindPending}
        close={() => setRewinding(null)} confirm={() => void rewind()}>
        This deletes this message and everything after it. The message goes back to the box. File changes stay.
      </ChatConfirmation>}
    </>
  );
}

/** The connected chat on its own (the HUD): ChatPane, live. */
export function LivePane({ vm, agent, options }: { vm: FloorViewModel; agent: AgentView; options?: RecoveryOptions }) {
  return <ChatPane vm={vm} sessionId={vm.selectedOrcaChatId} chat={undefined} live liveAgent={agent} options={options} />;
}

/** The active pane's foot: Fire's turn row, attention row and control dock, as FloorView stacks them. */
export function ActiveFoot({ vm, live, options, composerPrompts }: {
  vm: FloorViewModel; live: boolean; options?: RecoveryOptions; composerPrompts?: boolean;
}) {
  const shortcuts = useOrcaComposer(vm.selectedOrcaChatId);
  useDictationShortcut(live && shortcuts && vm.selectedSupportsVoice, vm.shortcutDictation, vm.toggleComposerDictation);
  const player = useTurnQuietPlayer();
  const stream = useContext(OrcaLiveContext);
  const lifecycle = useChatLifecycle();
  const chat = vm.selectedOrcaChatId;
  const journal = chat ? stream.journals?.[chat] : undefined;
  const laneItems = vm.selectedOrcaItems;
  const requests = useMemo(() => journal?.requestItems ?? (homeOfId(chat) ? questionsOfItems(laneItems) : undefined),
    [journal?.requestItems, chat, laneItems]);
  const attachments = useSelectedDraft(vm, (draft) => draft.attachments);
  const promptHome = composerPrompts && import.meta.env?.VITE_FIRE_COMPOSER_PROMPTS !== 'off' ? chat?.split('~')[0] : undefined;
  // The orb, its wave and its words show the voice only while it is this pane's chat's: an utterance that began in
  // another pane keeps the voice there until it lands (voice-home.ts).
  const voiceHere = withVoiceHome(vm);
  const appBox = useBoxNow().height !== null;
  const lastWords = useLastWords(vm, appBox);
  const renderDock = (dockVM: FloorViewModel) => <WidgetDock
    app="fire"
    surface="floor"
    registry={FLOOR_WIDGET_REGISTRY}
    capabilities={vm.selectedSupportsVoice ? ['voice'] : []}
    placements={[{
      id: 'control-dock',
      bind: () => <DraftedComposer vm={withTurnQuietPlayer(withVoiceHome(lastWords ? { ...dockVM, isListening: true } : dockVM), player)} />,
    }]}
  />;
  return (
    <ComposerLines>
      {/* What follows, up to the app's box, stands over the chat that runs on under that box (native-box/). */}
      {live ? <AppGround /> : null}
      {/* One calm row, never an alarm and never a wall. It is bounded and
          scrolls internally, so no error text — however long, however
          often re-stated — can grow between the transcript and the
          composer and push the controls off the floor. */}
      <AttentionRow vm={vm} />
      <ComposerLine />
      {live ? <ConvertOfferLine sessionId={vm.selectedOrcaChatId} attachments={attachments} onRemove={vm.removeDraftAttachment} onSettled={vm.addDraftAttachment} /> : null}
      {live && chat && requests && <LiveQuestions chat={chat} requests={requests} atComposer />}
      {/* Orca 1.4.309: the chat's workers' open prompts, above the composer, not in it (WorkerApprovals.tsx). */}
      {live && chat ? <WorkerApprovals key={chat} sessionId={chat} /> : null}
      {/* Only once the lane has this pane's chat: until then a typed turn would reach the previous one. */}
      {live ? (chat && (journal || promptHome)
        ? <LiveComposer key={chat} chat={chat} journal={journal} promptHome={promptHome} vm={vm} options={options} render={renderDock} openChat={lifecycle?.show} />
        : renderDock(vm)) : null}
      {/* The ladder binds to the dock it finds when it mounts: it is remounted with the dock above, so a new dock
          (the live journal arriving, another chat) gets the ladder again. Its key must differ from LiveComposer's:
          two siblings with one key make React keep the old dock in the pane beside the new one. */}
      {live && !appBox ? <ComposerFit key={chat && (journal || promptHome) ? `fit:${chat}` : 'fit'} /> : null}
      {/* The quiet moment at the end of a voice turn: the voice line recedes to its centre (turn-quiet.ts). */}
      {live ? <TurnQuiet state={voiceHere.agentLiveState} /> : null}
      {/* Orca's `+` in Fire's empty button slot and Orca's chips above the text (ComposerAttachments.tsx). */}
      {live ? (
        <ComposerAttachments
          sessionId={vm.selectedOrcaChatId}
          attachments={attachments}
          onSettled={vm.addDraftAttachment}
          onRemove={vm.removeDraftAttachment}
        />
      ) : null}
      {/* The model's voice off, text only: Fire's own output mute, above the gear in the voice bay. */}
      {live ? <VoiceOutputMute outputMuted={vm.outputMuted} listening={vm.isListening} onToggle={vm.toggleOutputMuted} /> : null}
      {/* The voice picker: a chip in the composer's bottom row, between the model and Send ("EN · Juno F"):
          the chat's language, then its voice, for this chat or all chats. `pipeline` is Voice settings' box, the base. */}
      {live ? <ChatVoicePicker sessionId={vm.selectedOrcaChatId} pipeline={vm.speechPipeline} /> : null}
      {/* Voice settings' voice boxes: Orca's Speech Model list for our boxes, open, in place of Fire's
          "Speech pipeline" card; a pick sets Fire's own pipeline preference (VoiceBoxes.tsx). */}
      {live ? <VoiceBoxesInSettings pipeline={vm.speechPipeline} onPipelineChange={vm.setSpeechPipeline} sessionId={vm.selectedOrcaChatId} /> : null}
      {/* Fire for iPhone's own message box, when the user chose it there (native-box/): it works the dock above. */}
      {live ? <AppBox vm={vm} /> : null}
    </ComposerLines>
  );
}

/**
 * One pane's chat: live when it is the focused pane's and the lane has it, else read-only from the watch feed;
 * the focused pane also carries the foot. `sessionId` null is an empty pane. Every pane takes a drop of files
 * (A5, PaneFileDrop.tsx); a drop on an unfocused one focuses it first through `onFocus`.
 */
export function ChatFloorPane({ vm, sessionId, chat, focused, onFocus }: {
  vm: FloorViewModel;
  sessionId: string | null;
  chat: PlacedChat | undefined;
  focused: boolean;
  onFocus?: () => void;
}) {
  const live = !!(focused && sessionId !== null && sessionId === vm.selectedOrcaChatId && vm.selectedView);
  const stream = useContext(OrcaLiveContext);
  const journal = sessionId ? stream.journals?.[sessionId] : undefined;
  // A pane that becomes live draws its live rows (speech and rewind controls, the lane's rows) in a later, interruptible
  // render, not in the frame of the click, which already draws the strips, the focus and the composer; its watch feed
  // shows the chat until then (ChatPane). Leaving live is at once: the view model is already another chat's.
  const deferredLive = useDeferredValue(live);
  const shownLive = live && deferredLive;
  // Every pane's, live or watched: a focus change neither asks again nor drops what its pane draws from them.
  const otherApps = homeOfId(sessionId) !== null;
  const app = useAppOfChat(otherApps ? sessionId : null);
  const options = useRecoveryOptions(sessionId, otherApps ? !!app?.connected : !!journal, otherApps ? HOME_EPOCH : journal?.cursor?.epoch,
    otherApps ? inTurn(chat) : sessionId ? stream.statuses.get(sessionId)?.status === 'working' : false);
  return (
    <>
      {/* One component, live or watched: focus changes its props, so its transcript stays mounted (ChatPane). */}
      {sessionId ? <ChatPane vm={vm} sessionId={sessionId} chat={chat} live={shownLive} liveAgent={shownLive ? vm.selectedView! : undefined} options={options} /> : null}
      {focused ? <ActiveFoot vm={vm} live={live} options={options} composerPrompts={chat?.composerPrompts} /> : null}
      {/* Orca's drop on the whole pane, its overlay while files are over it. */}
      <PaneFileDrop sessionId={sessionId} focused={focused} onFocus={onFocus} onSettled={vm.addDraftAttachment} />
    </>
  );
}
