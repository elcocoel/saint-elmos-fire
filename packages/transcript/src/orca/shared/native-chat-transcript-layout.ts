// Fire host file: where Orca's row kinds go in Fire's transcript.
//
// Fire's rows (Turn, from orca-transcript.ts and the voice lane's own heard rows) keep their order and
// Fire's renderer for prose (SpeakerTurn). Around them this lays out Orca's kinds, read from each row's
// Orca item (ItemView.orca):
//   - the turn bar under the prompt that opened the turn (Orca's structuredAgentTurnAnchors: the opening
//     user row, else the turn's first row), "Working for" / "Worked for";
//   - reasoning as "Thought for 4s"; consecutive tool calls and ended thoughts as one run (Orca's work run); status rows and system messages as
//     notices; a message from another agent as Orca's card.
// And Orca's fold (ported from stablyai/orca @ ccd4592, src/shared/native-chat/transcript/native-chat-turn-fold.ts,
// MIT License, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md): a settled turn
// draws its prompt, its answer (the last assistant prose) and the rows that explain the turn (notices) or
// outlive it (agent cards); its other work folds behind the turn bar, which opens it. A turn with no answer
// folds all its work. A turn that hides nothing offers no toggle. A running turn folds nothing.
// Code in the chat: a Codex diff item joins its turn's run as a call, and a turn that edited files gets
// Orca's changed-files card under its last drawn row (from its runs' edits, folded or not).
// Subagents (Orca v1.4.301, native-chat-subagent-items.ts and native-chat-turn-fold.ts): a system row Orca writes per
// subagent is its own row kind, its siblings (one spawning turn, one parent) folded into one row at the first
// sibling; like Orca it never folds into the turn's work (it outlives the turn). Fire's replies carry a speaker
// header, which Orca's do not: a subagent row that would sit right on top of its turn's reply is drawn inside that
// reply instead, under its header and above its words (`lead`), so it never reads as a line above the reply.
// A subagent's own items (`agentId`) are left out, as Orca v1.4.301 leaves them out of the conversation
// (projectNativeChatTranscript); its subagent row stands for them. An image operation ("Viewed image", Orca's
// `image-operation`) is work: its own row with its image, never prose, so never the turn's answer, and it folds
// with the turn's work (Orca's turn fold: rendersProse is false for it).
import type { Turn } from '@/shared/transcript-widgets';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { selectTurnBars, type TurnBar } from './native-chat-turn-status';
import { isProviderRetryItem, isUsageLimitItem, turnOutcomeNotices } from './native-chat-notice';
import { isImageOperationItem, isSubagentOwnItem, renderKeyOf } from '../../orca-transcript';
import { isQuietBotResult, isQuietTurn, quietBotAnswer } from './bot-quiet-result';
import { pageOfItem } from './native-chat-tool-run';
import { hostDrawingOf } from './host-message-kind';
import { pullRequestsOf } from './native-chat-notice';

export type ToolSegment = { kind: 'run'; items: ItemView[] } | { kind: 'item'; item: ItemView };

/** What a settled turn did that Fire knows of: its file edits, and from when to when it ran (ms; null: not said). */
export type TurnMade = Readonly<{ edits: readonly ItemView[]; from: number | null; to: number | null }>;

export type LayoutEntry =
  /** `lead`: subagent rows drawn inside this reply, under its header and above its words. `answers`: this reply is its
   *  settled turn's answer, with the turn's edits and when it ran (the files it made are drawn under it). */
  | { kind: 'row'; key: string; turn: Turn; lead?: SubagentsEntry[]; answers?: TurnMade }
  | { kind: 'agent-card'; key: string; turn?: Turn; item: ItemView }
  | { kind: 'turn-bar'; key: string; bar: TurnBar; foldable: boolean; expanded: boolean }
  | { kind: 'reasoning'; key: string; item: ItemView; live: boolean }
  | { kind: 'tool-run'; key: string; items: ItemView[]; live: boolean; trailing: boolean }
  | { kind: 'notice'; key: string; item: ItemView }
  /** An image operation ("Viewed image"): a work line with its image. */
  | { kind: 'image-op'; key: string; item: ItemView }
  | SubagentsEntry
  /** Under a turn's last drawn row: the edits its runs made (Orca's turn diffs card). */
  | { kind: 'turn-diffs'; key: string; turnId: string; items: ItemView[] }
  /** There as well: the pull requests its commands opened (Orca's card). */
  | { kind: 'pull-requests'; key: string; turnId: string; items: ItemView[] }
  /** An activity row with no Orca item to read: Fire's own row. */
  | { kind: 'work'; key: string; turn: Turn }
  /** A bot's answer that was only the quiet marker and ends its settled turn: "Nothing to report". */
  | { kind: 'quiet-answer'; key: string };

/** A turn's subagents as one row: the system rows folded into it, in order (the first sibling's place). */
export type SubagentsEntry = { kind: 'subagents'; key: string; items: ItemView[]; turnId: string | null };

export type LayoutClassifiers = {
  /** Whether an item draws as one of Orca's notices (status rows, system messages). */
  isNotice: (item: ItemView) => boolean;
  /** Whether a message came from another agent (Orca's card). */
  isAgentMessage: (item: ItemView) => boolean;
  /** Orca's work-run grouping of one stretch of consecutive tool calls and thoughts. */
  toolSegments: (items: readonly ItemView[], working: boolean) => ToolSegment[];
  /** Whether a call is a finished edit, counted in its turn's changed files; without it no card is laid out. */
  isEdit?: (item: ItemView) => boolean;
  /** A system row that is a subagent row: the key its siblings fold under; null for any other item. */
  subagentKey?: (item: ItemView) => string | null;
};

type Placed = { entry: LayoutEntry; turnId: string | null; fold: 'keep' | 'work' | 'prose' };

const isProse = (turn: Turn) => turn.speaker !== 'operator' && !turn.activity && turn.content.trim().length > 0;

/** Words the agent sent the user while its turn went on (Codex's question it doesn't wait for): they never fold. */
const isSentMeanwhile = (item: ItemView | undefined) => (item?.orca?.body as { delivery?: unknown } | undefined)?.delivery === 'async';

export function orcaTranscriptLayout(
  turns: readonly Turn[],
  items: readonly ItemView[],
  { expanded, classify, botChat = false, heldTurn = null, unansweredBars = false }: {
    expanded: ReadonlySet<string>;
    classify: LayoutClassifiers;
    /** A bot's chat: its answers never draw the quiet marker (NO_REPLY), and a quiet turn draws only what opened it. */
    botChat?: boolean;
    /** Orca 1.4.309: the usage-limit turn another saved account may still take over (usageLimitSwitchHold). Like
     *  Orca's useNativeChatHeldSettledTurns it is not settled here: no bar, nothing folded; and its usage-limit row
     *  stays out, the switching line saying it (NativeChatInterruptedContinue.tsx :220-223). */
    heldTurn?: string | null;
    /** Another app's chat: a turn that ended before a word of an answer has its bar under its prompt. Orca's draws none. */
    unansweredBars?: boolean;
  },
): LayoutEntry[] {
  items = items.filter((item) => !isSubagentOwnItem(item));
  const byId = new Map(items.map((item) => [item.itemId, item]));
  const bars = selectTurnBars(items);
  if (heldTurn !== null) bars.delete(heldTurn);
  const rowIds = new Set(turns.map((turn) => turn.id));
  const barAfter = new Map<string, TurnBar>();
  for (const bar of bars.values()) if (rowIds.has(bar.anchorItemId)) barAfter.set(bar.anchorItemId, bar);
  const barred = new Set<string>();
  const placed: Placed[] = [];

  const retries = new Map<string, Placed>();
  let promptId: string | undefined;
  const placeNotice = (item: ItemView, key: string, turnId: string | null) => {
    if (heldTurn !== null && (item.turnItemId ?? turnId) === heldTurn && isUsageLimitItem(item)) return;
    if (isProviderRetryItem(item)) {
      if (turnId && !item.orca?.agentId && bars.get(turnId)?.running === false) return;
      const scope = JSON.stringify([turnId ?? promptId, item.orca?.agentId]);
      const previous = retries.get(scope);
      if (previous?.entry.kind === 'notice') {
        previous.entry = { ...previous.entry, item };
        return;
      }
      const row: Placed = { entry: { kind: 'notice', key, item }, turnId, fold: 'keep' };
      retries.set(scope, row);
      placed.push(row);
      return;
    }
    placed.push({ entry: { kind: 'notice', key, item }, turnId, fold: 'keep' });
  };

  let tools: { turnId: string | null; items: ItemView[] } | null = null;
  const flushTools = () => {
    if (!tools) return;
    const live = !!(tools.turnId && bars.get(tools.turnId)?.running);
    for (const segment of classify.toolSegments(tools.items, live)) {
      if (segment.kind === 'item' && segment.item.kind === 'message' && segment.item.role === 'reasoning') {
        placed.push({ entry: { kind: 'reasoning', key: segment.item.itemId, item: segment.item, live }, turnId: tools.turnId, fold: 'work' });
        continue;
      }
      const run = segment.kind === 'run' ? segment.items : [segment.item];
      placed.push({ entry: { kind: 'tool-run', key: `tools:${run[0]!.itemId}`, items: run, live, trailing: false }, turnId: tools.turnId,
        fold: run.some(pageOfItem) ? 'keep' : 'work' }); // a page on screen is the result the user works in (Orca's fold too)
    }
    tools = null;
  };

  // System messages, and agent-start / agent-handoff records, are not Fire rows; they join by Orca's sequence.
  const isCreation = (item: ItemView) => (item.kind === 'agent-start' || item.kind === 'agent-handoff') && classify.isAgentMessage(item);
  const subagentKey = (item: ItemView) => (item.kind === 'message' && item.role === 'system' ? classify.subagentKey?.(item) ?? null : null);
  const subagentRows = new Map<string, SubagentsEntry>();
  const notices = items
    .filter((item) => !rowIds.has(item.itemId) && ((item.kind === 'approval' && classify.isNotice(item)) || (item.kind === 'message' && item.role === 'system' && (subagentKey(item) !== null || classify.isNotice(item))) || isCreation(item)
      // Orca's own rows (host-message-kind.ts): a bot's kickoff, a took-over divider, an automation saved, a wait, an item note.
      || (hostDrawingOf(item)?.drawing === 'notice' && classify.isNotice(item))))
    .concat(turnOutcomeNotices(items))
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  let nextNotice = 0;
  const noticesBefore = (sequence: number | null | undefined) => {
    while (nextNotice < notices.length && (sequence == null || (notices[nextNotice]!.sequence ?? 0) < sequence)) {
      const item = notices[nextNotice++]!;
      flushTools(); // a notice ends a run of tool calls
      const key = subagentKey(item);
      if (key !== null) {
        // Siblings fold into the first sibling's row.
        const row = subagentRows.get(key);
        if (row) {
          row.items.push(item);
        } else {
          const entry: SubagentsEntry = { kind: 'subagents', key: `subagents:${key}`, items: [item], turnId: item.turnItemId ?? null };
          subagentRows.set(key, entry);
          placed.push({ entry, turnId: entry.turnId, fold: 'keep' });
        }
      } else if (isCreation(item)) {
        placed.push({ entry: { kind: 'agent-card', key: `agent:${item.itemId}`, item }, turnId: item.turnItemId ?? null, fold: 'keep' });
      } else {
        // An answer kept with its words can be its turn's first row: the bar goes above it, as above any first row.
        const bar = item.kind === 'approval' && item.turnItemId ? bars.get(item.turnItemId) : undefined;
        if (bar && !rowIds.has(bar.anchorItemId)) placeBar(bar);
        placeNotice(item, `notice:${item.itemId}`, item.turnItemId ?? null);
      }
    }
  };
  const placeBar = (bar: TurnBar) => {
    if (barred.has(bar.turnItemId)) return;
    barred.add(bar.turnItemId);
    placed.push({ entry: { kind: 'turn-bar', key: `bar:${bar.turnItemId}`, bar, foldable: false, expanded: false }, turnId: bar.turnItemId, fold: 'keep' });
  };

  for (const turn of turns) {
    const item = byId.get(turn.id);
    const turnId = turn.turnId ?? item?.turnItemId ?? null;
    if (item?.sequence != null) noticesBefore(item.sequence);
    // Orca's work runs: tool calls and thoughts, until any other drawn row.
    const isTool = !!item && !!turn.activity && (item.kind === 'tool-call' || item.kind === 'diff' || (item.kind === 'message' && item.role === 'reasoning'));
    if (!isTool || (tools && tools.turnId !== turnId)) flushTools();
    // A turn whose opening prompt is not a row here: its bar goes above its first row.
    const bar = turnId ? bars.get(turnId) : undefined;
    if (bar && !rowIds.has(bar.anchorItemId) && turn.speaker !== 'operator') placeBar(bar);

    if (isTool) {
      tools ??= { turnId, items: [] };
      tools.items.push(item!);
    } else if (item && classify.isAgentMessage(item)) {
      // Orca writes `from` on the user-role message another agent sent; agent-start / -handoff too.
      placed.push({ entry: { kind: 'agent-card', key: turn.id, turn, item }, turnId, fold: 'keep' });
    } else if (turn.speaker === 'operator') {
      promptId = turn.id;
      // Orca's took-over turn: its divider, then the owner's goal as their words.
      const host = item ? hostDrawingOf(item) : null;
      if (host?.drawing === 'owner' && host.divider) placeNotice(item!, `divider:${turn.id}`, turnId);
      // A heard row and the Orca row that settles it share one key: the spoken line becomes the sent message in place.
      placed.push({ entry: { kind: 'row', key: renderKeyOf(turn), turn }, turnId, fold: 'keep' });
    } else if (turn.activity && item && isImageOperationItem(item)) {
      placed.push({ entry: { kind: 'image-op', key: turn.id, item }, turnId, fold: 'work' });
    } else if (turn.activity && item && classify.isNotice(item)) {
      placeNotice(item, turn.id, turnId);
    } else if (turn.activity) {
      placed.push({ entry: { kind: 'work', key: turn.id, turn }, turnId, fold: 'work' });
    } else {
      placed.push({ entry: { kind: 'row', key: turn.id, turn }, turnId, fold: isProse(turn) && !isSentMeanwhile(item) ? 'prose' : 'keep' });
    }
    const after = barAfter.get(turn.id);
    if (after) placeBar(after);
  }
  flushTools();
  noticesBefore(null);
  // A turn that ended before a word of an answer has no first row to stand above: its bar says so under the prompt.
  for (const bar of unansweredBars ? bars.values() : []) {
    if (barred.has(bar.turnItemId) || bar.workedSeconds == null || !bar.verdict || bar.verdict === 'success') continue;
    const prompt = placed.findIndex((p) => p.turnId === bar.turnItemId && p.entry.kind === 'row' && p.entry.turn.speaker === 'operator');
    if (prompt < 0) continue;
    placeBar(bar);
    placed.splice(prompt + 1, 0, placed.pop()!);
  }
  if (botChat) quietBotTurns(placed, bars, classify);

  // Orca's fold: per settled turn, the last prose is the answer; other work and prose fold unless opened.
  const answers = new Map<string, number>();
  placed.forEach((p, index) => {
    if (p.turnId && p.fold === 'prose') answers.set(p.turnId, index);
  });
  const folds = (p: Placed, index: number) =>
    p.turnId !== null && (p.fold === 'work' || (p.fold === 'prose' && answers.get(p.turnId) !== index));
  const foldable = new Set<string>();
  placed.forEach((p, index) => {
    const bar = p.turnId ? bars.get(p.turnId) : undefined;
    if (bar && bar.workedSeconds != null && folds(p, index)) foldable.add(p.turnId!);
  });

  // Only a working turn's trailing run stays live.
  const lastRun = new Map<string, number>();
  placed.forEach((p, index) => {
    if (p.entry.kind === 'tool-run' && p.turnId) lastRun.set(p.turnId, index);
  });

  // Code in the chat: each turn's edits, whether its runs are folded or open (Orca's turn diffs).
  const edits = new Map<string, ItemView[]>();
  if (classify.isEdit) {
    for (const p of placed) {
      if (p.entry.kind !== 'tool-run' || !p.turnId) continue;
      const made = p.entry.items.filter(classify.isEdit);
      if (made.length) edits.set(p.turnId, [...(edits.get(p.turnId) ?? []), ...made]);
    }
  }

  const opened = new Map<string, ItemView[]>();
  for (const p of placed) {
    if (p.entry.kind !== 'tool-run' || !p.turnId) continue;
    const made = p.entry.items.filter((item) => pullRequestsOf(item).length > 0);
    if (made.length) opened.set(p.turnId, [...(opened.get(p.turnId) ?? []), ...made]);
  }
  const hasCard = (turnId: string) => edits.has(turnId) || opened.has(turnId);

  const out: LayoutEntry[] = [];
  const lastDrawn = new Map<string, number>();
  placed.forEach((p, index) => {
    if (p.entry.kind === 'tool-run') p.entry = { ...p.entry, trailing: !p.turnId || lastRun.get(p.turnId) === index };
    if (p.entry.kind === 'turn-bar') {
      const id = p.entry.bar.turnItemId;
      if (hasCard(id)) lastDrawn.set(id, out.length);
      out.push({ ...p.entry, foldable: foldable.has(id), expanded: expanded.has(id) });
      return;
    }
    if (p.turnId && foldable.has(p.turnId) && !expanded.has(p.turnId) && folds(p, index)) return;
    if (p.turnId && hasCard(p.turnId)) lastDrawn.set(p.turnId, out.length);
    const bar = p.turnId && answers.get(p.turnId) === index ? bars.get(p.turnId) : undefined;
    if (bar?.workedSeconds == null || p.entry.kind !== 'row') { out.push(p.entry); return; }
    const from = bar.startedAt;
    const to = bar.clockAt ?? (from === null ? null : from + (bar.workedSeconds + 1) * 1000);
    out.push({ ...p.entry, answers: { edits: edits.get(p.turnId!) ?? [], from, to } });
  });
  // The card goes under the turn's last drawn row (its reply, once settled), as Orca draws it.
  const cards = [...lastDrawn].sort((a, b) => b[1] - a[1]);
  for (const [turnId, at] of cards) {
    if (opened.has(turnId)) out.splice(at + 1, 0, { kind: 'pull-requests', key: `pull-requests:${turnId}`, turnId, items: opened.get(turnId)! });
    if (edits.has(turnId)) out.splice(at + 1, 0, { kind: 'turn-diffs', key: `turn-diffs:${turnId}`, turnId, items: edits.get(turnId)! });
  }
  return leadIntoReplies(out, byId);
}

/** Orca's quiet answers in a bot's chat (bot-quiet-result.ts, native-chat-quiet-turns.ts): a settled turn that ended
 *  with only the marker and that no person typed into draws only what opened it (another agent's message); a
 *  marker-only answer elsewhere draws nothing, or "Nothing to report" when it ends its settled turn; mixed words lose
 *  the marker, and while streaming, what could still become it is held back. */
function quietBotTurns(placed: Placed[], bars: ReadonlyMap<string, TurnBar>, classify: LayoutClassifiers): void {
  const facts = new Map<string, { markerEnds: boolean; prose: boolean; asked: boolean; keeps: boolean; lastMarker: number }>();
  const factsOf = (turnId: string) => {
    let f = facts.get(turnId);
    if (!f) facts.set(turnId, (f = { markerEnds: false, prose: false, asked: false, keeps: false, lastMarker: -1 }));
    return f;
  };
  placed.forEach((p, index) => {
    if (!p.turnId) return;
    const f = factsOf(p.turnId);
    const { entry } = p;
    if (entry.kind === 'row' && entry.turn.speaker === 'operator') f.asked = true;
    else if (entry.kind === 'row' && !entry.turn.activity) {
      if ((entry.turn as { images?: readonly unknown[] }).images?.length) f.keeps = true;
      if (isQuietBotResult(entry.turn.content)) {
        f.markerEnds = true;
        f.lastMarker = index;
      } else if (entry.turn.content.trim()) {
        f.markerEnds = false;
        f.prose = true;
      }
    } else if (entry.kind === 'image-op' || (entry.kind === 'tool-run' && (entry.items.some(pageOfItem) || (classify.isEdit && entry.items.some(classify.isEdit))))) {
      f.keeps = true;
    }
  });
  // The prompt a person typed opens its turn (the bar's anchor), even when the row itself names no turn.
  const typed = new Set(placed.flatMap((p) => (p.entry.kind === 'row' && p.entry.turn.speaker === 'operator' ? [p.entry.turn.id] : [])));
  for (const bar of bars.values()) if (typed.has(bar.anchorItemId)) factsOf(bar.turnItemId).asked = true;
  const settledQuietly = (turnId: string) => {
    const bar = bars.get(turnId);
    return !!bar && bar.workedSeconds != null && (bar.verdict === undefined || bar.verdict === 'success');
  };
  const quiet = new Set([...facts].filter(([turnId, f]) => isQuietTurn({ ...f, settledQuietly: settledQuietly(turnId) })).map(([id]) => id));
  for (let index = placed.length - 1; index >= 0; index -= 1) {
    const p = placed[index]!;
    if (p.turnId && quiet.has(p.turnId)) {
      if (p.entry.kind !== 'agent-card') placed.splice(index, 1);
      continue;
    }
    const { entry } = p;
    if (entry.kind !== 'row' || entry.turn.speaker === 'operator' || entry.turn.activity) continue;
    const answer = quietBotAnswer(entry.turn.content, { streaming: !entry.turn.complete });
    if (!answer.quiet && answer.words.trim()) {
      if (answer.words !== entry.turn.content) p.entry = { ...entry, turn: { ...entry.turn, content: answer.words } };
      continue;
    }
    // A turn that reported first says nothing more; one that said nothing reads "Nothing to report".
    const f = p.turnId ? facts.get(p.turnId) : undefined;
    const endsSettledTurn = answer.quiet && !!f && !f.prose && f.lastMarker === index && bars.get(p.turnId!)?.workedSeconds != null;
    if (endsSettledTurn) placed[index] = { entry: { kind: 'quiet-answer', key: entry.key }, turnId: p.turnId, fold: 'keep' };
    else placed.splice(index, 1);
  }
}

/** Subagent rows that sit right on top of their own turn's reply are drawn inside it, under its header. */
function leadIntoReplies(out: LayoutEntry[], byId: ReadonlyMap<string, ItemView>): LayoutEntry[] {
  const laid: LayoutEntry[] = [];
  let waiting: SubagentsEntry[] = [];
  for (const entry of out) {
    if (entry.kind === 'subagents') {
      if (waiting.length && waiting[0]!.turnId !== entry.turnId) {
        laid.push(...waiting);
        waiting = [];
      }
      waiting.push(entry);
      continue;
    }
    const turnId = entry.kind === 'row' ? entry.turn.turnId ?? byId.get(entry.turn.id)?.turnItemId ?? null : null;
    if (waiting.length && entry.kind === 'row' && isProse(entry.turn) && turnId !== null && turnId === waiting[0]!.turnId) {
      laid.push({ ...entry, lead: [...(entry.lead ?? []), ...waiting] });
    } else {
      laid.push(...waiting, entry);
    }
    waiting = [];
  }
  laid.push(...waiting);
  return laid;
}
