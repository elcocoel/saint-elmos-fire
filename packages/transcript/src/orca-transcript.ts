// Fire integration code (new file): Orca history -> Fire transcript rows.
//
// Pure. Maps the server's ItemView projection of one Orca chat onto Fire's own
// `Turn` row (lib/domain/types.ts), so the lifted ConversationTranscript renders it
// unchanged (decision D6):
//   message/user       -> an operator row (source 'voice' when the companion sent it from speech)
//   message/assistant  -> the agent's row; open while its turn runs, 'interrupted' on a cancel
//   message/reasoning  -> Fire's native-work row (Turn.activity 'thinking', the text as its record)
//   tool-call          -> Fire's native-work row (Turn.activity 'tool_use'); tool output is never forwarded
//   diff               -> the same row, labelled Diff: Codex's finished edit, a line in its tool run (code in the chat)
//   status             -> Fire's native-work row (Turn.activity 'status')
//   a message Orca wrote itself (an automation's run, a connector's delivery, a bot's kickoff, a card's answer, a
//   took-over turn, an envelope Orca unwraps) -> what orca/shared/host-message-kind.ts says: the row with Orca's
//   words, or no row (the layout draws its notice, or nothing)
//   approval, turn     -> no row (approvals are the consent card, and a notice where the user's words went with the answer; turn items set the assistant rows' state)
// Rows follow Orca's `sequence`. A message's `image-ref` blocks ride on its row as `images` (attachments A3).
// A subagent's own items (Orca's `agentId`) are not the chat's rows: Orca v1.4.301 moves them out of the conversation
// (projectNativeChatTranscript), and its subagent row stands for them. An image operation (Codex's "Viewed image",
// presentation `image-operation`) is work the agent did, not words it said: an activity row with its image.
//
// The spoken operator row Fire draws while it hears you (useSwitchBoardVM
// upsertVoiceOperatorTurn) is kept by the VM with its life (HeardTurn: listening, sending, sent, answered, unsent);
// `matchHeardRows` settles it once Orca records the same words as its own user item (Orca's row then keeps its
// key), and a row that did not go out waits at the live edge, Not sent, until it is sent, discarded or joins the next
// message (`placeHeardRows`).
import type { AgentEndpoint, Turn } from '@/lib/domain/types';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { hostDrawingOf, readHostDrawings } from './orca/shared/host-message-kind';
import { withoutPointedNotes } from './orca/shared/native-chat-text-attachment-references';
import { isTaskListProviderFrame } from '@elmo/orca-chat/generated/chat.js';

/** First-seen times, for items Orca does not timestamp. */
export type SeenAt = ReadonlyMap<string, string>;

/** An image of an Orca message (attachments A3): its `image-ref` block, a store or local path, or a URL. */
export type RowImage = Readonly<{ type: 'image-ref'; path?: string; url?: string; alt?: string }>;

/** Fire's row, plus the images of the Orca message it draws (attachments A3; Fire's `Turn` is unchanged), and the other
 *  files another app's message carries (`file-ref` blocks; Orca names its own as `@path` in the words). */
export type OrcaTurn = Turn & { images?: readonly RowImage[]; files?: readonly string[] };

/** A message's `image-ref` blocks, in order, from Orca's own item (`orca.body.blocks`). */
export function imagesOfItem(item: ItemView): RowImage[] {
  const out: RowImage[] = [];
  for (const block of item.orca?.body?.blocks ?? []) {
    if (block.type !== 'image-ref') continue;
    const path = typeof block.path === 'string' && block.path ? block.path : undefined;
    const url = typeof block.url === 'string' && block.url.trim() ? block.url.trim() : undefined;
    const alt = typeof block.alt === 'string' ? block.alt : undefined;
    if (path || url) out.push({ type: 'image-ref', ...(path ? { path } : {}), ...(url ? { url } : {}), ...(alt ? { alt } : {}) });
  }
  return out;
}

/** A message's `file-ref` paths, in order: the files that aren't pictures (engine homes/chat.py message_blocks). */
export function filesOfItem(item: ItemView): string[] {
  const out: string[] = [];
  const blocks = item.orca?.body?.blocks;
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block.type === 'file-ref' && typeof block.path === 'string' && block.path) out.push(block.path);
  }
  return out;
}

/** What the page shows of a reply that ends in its turn's own error (engine homes/chat.py): the error line says that part. */
function replyWithoutError(item: ItemView): string | undefined {
  const shown = (item.orca?.body as { shown?: unknown } | undefined)?.shown;
  return typeof shown === 'string' ? shown : undefined;
}

/** Orca's image-operation presentation (native-chat-generated-image.ts): an image view or a generation status. */
export const IMAGE_OPERATION_PRESENTATION = 'image-operation';

/** An assistant message Orca marks as an image operation ("Viewed image" and its image): work, never prose. */
export function isImageOperationItem(item: ItemView): boolean {
  if (item.kind !== 'message' || item.role !== 'assistant') return false;
  const blocks = item.orca?.body?.blocks;
  return Array.isArray(blocks) && blocks.some((block) =>
    !!block && typeof block === 'object' && block.type === 'text' && block.presentation === IMAGE_OPERATION_PRESENTATION);
}

/** A subagent's own item (its calls, thoughts and words): the subagent row's, not the chat's. */
export function isSubagentOwnItem(item: ItemView): boolean {
  return typeof item.orca?.agentId === 'string' && item.orca.agentId.length > 0;
}

function sequenceOf(item: ItemView): number {
  return typeof item.sequence === 'number' ? item.sequence : 0;
}

function createdAtOf(item: ItemView, seenAt: SeenAt): string {
  if (typeof item.observedAt === 'number' && Number.isFinite(item.observedAt)) {
    return new Date(item.observedAt).toISOString();
  }
  return seenAt.get(item.itemId) ?? new Date(0).toISOString();
}

/** A turn item has ended once Orca gives it a terminal state or an outcome. */
function turnEnded(turn: ItemView | undefined): boolean {
  if (!turn?.turn) return false;
  const state = turn.turn.state ?? null;
  return (state !== null && state !== 'running') || !!turn.turn.outcome;
}

export function sortItems(items: Iterable<ItemView>): ItemView[] {
  return [...items].sort((a, b) => sequenceOf(a) - sequenceOf(b));
}

export function orcaTranscript(
  items: readonly ItemView[],
  endpoint: AgentEndpoint,
  options: Readonly<{ working: boolean; seenAt: SeenAt }>,
): OrcaTurn[] {
  readHostDrawings(items);
  const ordered = sortItems(items.filter((item) => !isSubagentOwnItem(item)));
  const turnItems = new Map<string, ItemView>();
  for (const item of ordered) if (item.kind === 'turn') turnItems.set(item.itemId, item);
  const speaker = { endpoint };
  const rows: OrcaTurn[] = [];

  ordered.forEach((item, index) => {
    const turnId = item.turnItemId ?? undefined;
    const createdAt = createdAtOf(item, options.seenAt);
    const base = { id: item.itemId, createdAt, ...(turnId ? { turnId } : {}) };

    // A3: a message's images ride on its row, for Orca's strip (OrcaConversationTranscript).
    const images = item.kind === 'message' ? imagesOfItem(item) : [];
    const withImages = images.length ? { images } : {};
    const files = item.kind === 'message' ? filesOfItem(item) : [];

    // A message Orca wrote itself (host-message-kind.ts): nothing, a notice the layout places, or a row with the words
    // Orca shows. A host card stays this row; the layout draws it as the card.
    const host = item.kind === 'message' ? hostDrawingOf(item) : null;
    if (host?.drawing === 'none' || host?.drawing === 'notice') return;
    const shown = host?.drawing === 'owner' || host?.drawing === 'agent' ? host.text : item.text ?? '';

    if (item.kind === 'message' && item.role === 'user') {
      rows.push({
        ...base,
        speaker: 'operator',
        content: images.length ? withoutPointedNotes(shown) : shown,
        source: item.origin === 'voice' ? 'voice' : 'text',
        complete: true,
        ...withImages,
        ...(files.length ? { files } : {}),
      });
      return;
    }

    if (isImageOperationItem(item)) {
      rows.push({
        ...base,
        speaker,
        content: '',
        complete: true,
        activity: { kind: 'status', ...(item.text ? { label: item.text } : {}) },
        ...withImages,
      });
      return;
    }

    if (item.kind === 'message' && item.role === 'assistant') {
      const own = replyWithoutError(item);
      if (own === '') return;
      const turn = turnId ? turnItems.get(turnId) : undefined;
      // Something after this item in the same turn (or, with no turn item, anything
      // after it at all) means Orca moved on from it.
      const later = ordered.slice(index + 1).some((next) =>
        next.kind !== 'turn' && (turnId ? next.turnItemId === turnId : true));
      const ended = turn ? turnEnded(turn) : !options.working;
      const complete = ended || later;
      const interrupted = turn?.turn?.outcome === 'cancellation';
      rows.push({
        ...base,
        speaker,
        content: own ?? shown,
        complete,
        ...(interrupted ? { state: 'interrupted' as const } : complete ? {} : { state: 'streaming' as const }),
        ...withImages,
      });
      return;
    }

    if (item.kind === 'message' && item.role === 'reasoning') {
      rows.push({
        ...base,
        speaker,
        content: '',
        activity: { kind: 'thinking' },
        record: { text: item.text ?? '' },
      });
      return;
    }

    if (item.kind === 'tool-call') {
      const tool = item.tool ?? {};
      rows.push({
        ...base,
        speaker,
        content: '',
        activity: { kind: 'tool_use', ...(tool.name ? { label: tool.name } : {}) },
        record: { state: tool.state ?? null, exitCode: tool.exitCode ?? null, summary: tool.summary ?? null },
      });
      return;
    }

    if (item.kind === 'diff') {
      // Code in the chat: Codex turns an edit into a diff item; it is a call in the run, "Edited greet.py".
      rows.push({
        ...base,
        speaker,
        content: '',
        activity: { kind: 'tool_use', label: 'Diff' },
        record: { state: 'completed', exitCode: null, summary: null },
      });
      return;
    }

    if (item.kind === 'status') {
      // The to-do list is read from it, above the message box (@elmo/orca-chat, src/task-list.ts); Orca draws no words of it.
      if (isTaskListProviderFrame(item.orca?.body.providerFrame as Parameters<typeof isTaskListProviderFrame>[0])) return;
      rows.push({
        ...base,
        speaker,
        content: '',
        activity: { kind: 'status', ...(item.text ? { label: item.text } : {}) },
      });
    }
    // approval, turn, anything else: no row.
  });
  return rows;
}

/**
 * Audio replay: which row carries each Orca turn's speech controls (row id -> turn id).
 *
 * Fire had one assistant message per turn, so every row with the turn id got the controls. An
 * Orca turn can hold several assistant messages (between tool calls). So
 * each reply row carries its own message's control (the phrases name their message), and this map
 * is only the fallback for phrases named by their turn alone: the turn's last reply row gets them,
 * so such a turn shows one Play/Replay row.
 */
export function speechTurnIdByReplyRow(rows: readonly Turn[]): Map<string, string> {
  const lastReply = new Map<string, string>();
  for (const row of rows) {
    if (row.turnId && row.speaker !== 'operator' && !row.activity) lastReply.set(row.turnId, row.id);
  }
  const byRow = new Map<string, string>();
  for (const [turnId, rowId] of lastReply) byRow.set(rowId, turnId);
  return byRow;
}

/** The newest Orca turn item, running or ended: the turn session notices belong to. */
export function latestTurnItemId(items: readonly ItemView[]): string | null {
  const turns = sortItems(items).filter((item) => item.kind === 'turn');
  return turns[turns.length - 1]?.itemId ?? null;
}

/** The open turn's item id, if a turn is running: the newest turn item not yet ended. */
export function openTurnItemId(items: readonly ItemView[]): string | null {
  const turns = sortItems(items).filter((item) => item.kind === 'turn');
  const last = turns[turns.length - 1];
  return last && !turnEnded(last) ? last.itemId : null;
}

/** How an Orca turn ended, in Fire's terminal words; null while it runs or when unknown. */
export function turnTerminal(items: readonly ItemView[], turnItemId: string): 'completed' | 'failed' | 'cancelled' | null {
  const turn = items.find((item) => item.itemId === turnItemId && item.kind === 'turn');
  if (!turn || !turnEnded(turn)) return null;
  const outcome = turn.turn?.outcome ?? null;
  if (outcome === 'cancellation') return 'cancelled';
  if (outcome === 'success' || (outcome === null && turn.turn?.state === 'completed')) return 'completed';
  return 'failed';
}

function words(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function sameWords(a: string, b: string): boolean {
  return words(a) === words(b);
}

/** Orca's `@path` references (attachments.py file_reference: bare, or quoted when the path holds a space or `@`). */
const ATTACHMENT_REFS = /^(?:@(?:"(?:[^"\\]|\\.)*"|'[^']*'|\S+)\s*)+$/;

/**
 * Orca's message for these spoken words (D): the same words, or the words with the chips the spoken turn carried,
 * which Orca stores after them as `@path` references ("words @/store/a.png"). Without this a spoken turn with a
 * file chip never matched its row, which then stayed as if unsent.
 */
export function sameMessage(orcaText: string, spoken: string): boolean {
  const orca = words(withoutPointedNotes(orcaText));
  const said = words(spoken);
  if (orca === said) return true;
  if (!said || !orca.startsWith(`${said} @`)) return false;
  return ATTACHMENT_REFS.test(orca.slice(said.length).trim());
}

// ── the heard row's life (unsent at the live edge) ─────────────────────────
//
// Fire draws the words while it hears them, and that row becomes the sent message in place. Its states, and how each
// one ends (HEARD_EXITS; a test walks them all, so no state can become a dead end):
//   listening  partials are arriving: the line grows (each partial is the whole utterance so far). It ends at its
//              final; or Not sent when the mic is muted (the engine ends the utterance: `hold_heard`), when its session
//              ends (`endHeardRows`), or when the engine said the speech ended and no final came within HEARD_STALL_MS
//              (`speechEndedRows`, `expireHeardRows`);
//   sending    the final arrived; what became of it is not known yet. Orca's row settles it, or after
//              HEARD_UNMATCHED_MS it is Not sent;
//   sent       the engine sent it (Orca's receipt); it settles when Orca's own row arrives, which takes its key, or
//              after HEARD_UNMATCHED_MS it is Not sent;
//   answered   it answered an approval, the close question or a queued card's steer (`reason`: the notice's words). It
//              is a record, not a message: it stays where it was resolved (`after`);
//   unsent     it did not go out (`reason`: why, when there is one). It lives only at the live edge, after the last item
//              of its chat, never in history, with two round buttons: Send (it goes alone) and Discard (it is gone).
//              Left alone it goes in front of the next message the user sends in its chat, typed or spoken, several
//              in order (the engine keeps its words by `key`: `voice_held.py`; spoken, its `held_joined`, typed, the
//              page joins them: `joinHeldRows`, `joinedMessage`). A one-word reply (`held`) shows no reason.
// Nothing that did not go out leaves silently or looks sent.

export type HeardState = 'listening' | 'sending' | 'sent' | 'answered' | 'unsent';

export type Heard = Readonly<{
  state: HeardState;
  /** Why it was not sent, or the answer it gave. */
  reason?: string;
  /** Not sent, the engine's key for its words (its utterance's correlation key): they wait, by this key, for
   *  Send, Discard or the next message in its chat. */
  key?: string;
  /** still listening when the engine said the speech ended (its `speech_end`, ms since the epoch): a final is
   *  due. None within HEARD_STALL_MS and the row is Not sent. A new partial or new speech clears it. */
  endedAt?: number;
  /** Not sent by the page itself (its session ended, its timer ran out): the engine is told its words wait. */
  local?: boolean;
  /** Orca holds the words as a queued card: they settle when it sends them, however long that takes. */
  queued?: boolean;
  /** When the final arrived (ms since the epoch): a final no Orca row matches within the expiry is Not sent. */
  finishedAt?: number;
  /** An answer stays after Orca's item with this sequence instead of under every later row. */
  after?: number;
  /** a one-word reply the voice held back, by the engine's key for it (its utterance's correlation key). It
   *  waits like any Not sent row but shows no reason, and no Orca row settles it (other words like it are not it). */
  held?: string;
  /** Live words: while listening, the end of the row's words that may still change (the engine's `tentative`). */
  tentative?: string;
}>;

/** A heard row: Fire's row plus its life, and (on Orca's row that settled it) the React key it keeps. */
export type HeardTurn = OrcaTurn & { heard?: Heard; renderKey?: string };

export function heardOf(row: Turn): Heard | undefined {
  return (row as HeardTurn).heard;
}

/** The React key a row draws with: a settled heard row's own, so Orca's row takes its place without a remount. */
export function renderKeyOf(row: Turn): string {
  return (row as HeardTurn).renderKey ?? row.id;
}

/** How long a finished row waits for Orca's own row before it says Not sent. */
export const HEARD_UNMATCHED_MS = 10_000;

/**
 * how long a row still listening waits for its final once the engine said the speech ended. Partials come once
 * per pause, never on a clock (voice/pipeline.py: the SPEAKING to STOPPING edge), and on this machine's logs the gap
 * between two in one utterance reached 76 s (p99 43 s), so no clock on partials alone is safe. The engine's
 * `speech_end` is its turn end: from it to the final took at most 3.6 s (p99 0.17 s, 1670 utterances). The clock
 * starts only there, so a sentence still being spoken is never cut.
 */
export const HEARD_STALL_MS = 10_000;

/**
 * Every heard state and its ways out (the exit walk in heard-exits.test.ts drives each one through these functions).
 * `answered` is a record in history (`after`), not words waiting at the live edge.
 */
export const HEARD_EXITS: Readonly<Record<HeardState, readonly string[]>> = {
  listening: ['final', 'mute', 'session end', 'stall after speech end'],
  sending: ['Orca row', 'sent', 'unsent outcome', 'unmatched timer'],
  sent: ['Orca row', 'unmatched timer'],
  answered: ['record in history'],
  unsent: ['Send', 'Discard', 'join spoken', 'join typed'],
};

/** The engine's key for a heard row's words: its own, or its utterance's (the row is `optimistic:<key>`). */
export function heardKeyOf(row: Turn): string {
  const key = heardOf(row)?.key ?? heardOf(row)?.held;
  if (key) return key;
  return row.id.startsWith('optimistic:') ? row.id.slice('optimistic:'.length) : row.id;
}

/** Not sent: its words wait at the live edge, by the engine's key for them. */
function unsentHeard(row: HeardTurn, heard: Omit<Heard, 'state' | 'key'>): HeardTurn {
  return resolvedHeard(row, { ...heard, state: 'unsent', key: heardKeyOf(row), local: true });
}

/** The rows waiting at the live edge (Not sent), oldest first: the words the next message takes in front. */
export function waitingRows(rows: readonly Turn[]): Turn[] {
  return rows.filter((row) => heardOf(row)?.state === 'unsent' && row.content.trim() !== '');
}

/**
 * The waiting words in front of `text`, as one message (the engine's `joined_message`, voice_held.py): "Yeah." +
 * "Let's do the lists." is "Yeah, let's do the lists." A piece's final period (or comma) becomes a comma and what
 * follows starts lower case ("I" and a word with more capitals keep theirs); a question or an exclamation keeps its
 * mark and what follows its capital.
 */
export function joinedMessage(words: readonly string[], text: string): string {
  let out = '';
  for (const raw of [...words, text]) {
    const piece = raw.trim();
    if (!piece) continue;
    const base = out.replace(/[.…,;: ]+$/u, '');
    if (!base) out = piece;
    else if (out.endsWith('?') || out.endsWith('!')) out = `${out} ${piece}`;
    else out = `${base}, ${lowerStart(piece)}`;
  }
  return out;
}

function lowerStart(text: string): string {
  const first = text.split(/\s+/u, 1)[0] ?? '';
  if (first === 'I' || first.startsWith("I'") || first.startsWith('I’')) return text;
  const head = first.slice(0, 1);
  if (head === head.toLowerCase() || head !== head.toUpperCase()) return text;
  if ([...first.slice(1)].some((c) => c !== c.toLowerCase())) return text;
  return head.toLowerCase() + text.slice(1);
}

/** the engine said the speech ended (`speech_end`): rows still listening start their stall clock. */
export function speechEndedRows(rows: readonly Turn[], now: number): Turn[] {
  let changed = false;
  const next = rows.map((row) => {
    const heard = heardOf(row);
    if (!heard || heard.state !== 'listening' || heard.endedAt !== undefined) return row;
    changed = true;
    return { ...row, heard: { ...heard, endedAt: now } } as HeardTurn;
  });
  return changed ? next : rows as Turn[];
}

/** speech again (`speech_start`): the rows still listening are being heard; no stall clock runs. */
export function speechStartedRows(rows: readonly Turn[]): Turn[] {
  let changed = false;
  const next = rows.map((row) => {
    const heard = heardOf(row);
    if (!heard || heard.state !== 'listening' || heard.endedAt === undefined) return row;
    changed = true;
    const { endedAt: _gone, ...rest } = heard;
    return { ...row, heard: rest } as HeardTurn;
  });
  return changed ? next : rows as Turn[];
}

/** Discard: the row is gone, nothing stays behind. `rows` itself when no row has that id. */
export function discardHeardRow(rows: readonly Turn[], rowId: string): Turn[] {
  const left = rows.filter((row) => row.id !== rowId);
  return left.length === rows.length ? rows as Turn[] : left;
}

/** One heard row's life moved on; `rows` itself when no row has that id. */
export function withHeard(rows: readonly Turn[], rowId: string, change: (row: HeardTurn) => HeardTurn): Turn[] {
  const index = rows.findIndex((row) => row.id === rowId);
  if (index === -1) return rows as Turn[];
  const next = change(rows[index] as HeardTurn);
  return next === rows[index] ? rows as Turn[] : [...rows.slice(0, index), next, ...rows.slice(index + 1)];
}

/** Resolve a heard row (keeps its words; `after`: where it stays once resolved). */
export function resolvedHeard(row: HeardTurn, heard: Heard): HeardTurn {
  return { ...row, complete: true, pending: undefined, heard: { ...heard, finishedAt: row.heard?.finishedAt ?? heard.finishedAt } } as HeardTurn;
}

/**
 * Waiting words went in front of the message `rowId` (`text` the joined words): spoken, the engine's `held_joined`;
 * typed, the page's own join, `source` 'text'. Their rows (`heldIds`) leave as that row shows the
 * joined words, in one change, so neither flashes nor shows twice; a row the page has not drawn yet (Push to Talk draws
 * at the final; a typed message has none) is drawn now, sending. `rows` itself when nothing changes.
 */
export function joinHeldRows(rows: readonly Turn[], rowId: string, text: string, heldIds: readonly string[],
  now = Date.now(), source: 'voice' | 'text' = 'voice'): Turn[] {
  const gone = new Set(heldIds);
  const left = rows.filter((row) => !gone.has(row.id));
  const index = left.findIndex((row) => row.id === rowId);
  if (index === -1) {
    if (!text.trim()) return left.length === rows.length ? rows as Turn[] : left;
    const row: HeardTurn = {
      id: rowId, speaker: 'operator', content: text, createdAt: new Date(now).toISOString(), source,
      complete: true, heard: { state: 'sending', finishedAt: now },
    };
    return [...left, row];
  }
  const row = left[index] as HeardTurn;
  const joined: HeardTurn = {
    ...row, content: text, complete: true, pending: undefined,
    heard: { state: 'sending', finishedAt: row.heard?.finishedAt ?? now },
  };
  return [...left.slice(0, index), joined, ...left.slice(index + 1)];
}

/**
 * Rows still being heard when their session ended (voice off, the socket gone): Not sent, with `reason`, waiting at
 * the live edge. Returns `rows` itself when none was.
 */
export function endHeardRows(rows: readonly Turn[], reason: string): Turn[] {
  let changed = false;
  const next = rows.map((row) => {
    const heard = heardOf(row);
    if (!heard || heard.state !== 'listening' || !row.content.trim()) return row;
    changed = true;
    return unsentHeard(row as HeardTurn, { reason });
  });
  return changed ? next : rows as Turn[];
}

/** When a row's timer ends it: a finished row's unmatched wait, a stalled line's wait after its speech ended. */
function heardDeadline(heard: Heard | undefined, afterMs: number): number | null {
  if (!heard) return null;
  if (heard.state === 'listening') return heard.endedAt === undefined ? null : heard.endedAt + HEARD_STALL_MS;
  if ((heard.state !== 'sending' && heard.state !== 'sent') || heard.queued || heard.finishedAt === undefined) return null;
  return heard.finishedAt + afterMs;
}

/**
 * Rows whose timer ran out: a finished row no Orca row matched within `afterMs` of its final, and a line still
 * listening HEARD_STALL_MS after the engine said its speech ended. Not sent, waiting at the live edge. A queued card's
 * words wait for Orca (it sends them when the turn ends). Returns `rows` itself when none expired.
 */
export function expireHeardRows(rows: readonly Turn[], now: number, afterMs = HEARD_UNMATCHED_MS): Turn[] {
  let changed = false;
  const next = rows.map((row) => {
    const at = heardDeadline(heardOf(row), afterMs);
    if (at === null || now < at) return row;
    if (!row.content.trim()) return row; // nothing heard: liveHeardRows drops a finished empty row
    changed = true;
    return unsentHeard(row as HeardTurn, {});
  });
  return changed ? next : rows as Turn[];
}

/** The next moment a row's timer ends, or null when none runs. */
export function nextHeardExpiry(rows: readonly Turn[], afterMs = HEARD_UNMATCHED_MS): number | null {
  let next: number | null = null;
  for (const row of rows) {
    if (!row.content.trim()) continue;
    const at = heardDeadline(heardOf(row), afterMs);
    if (at !== null && (next === null || at < next)) next = at;
  }
  return next;
}

/** The newest Orca sequence among `items` (where a row resolved now stays), or undefined for none. */
export function latestSequence(items: Iterable<ItemView>): number | undefined {
  let latest: number | undefined;
  for (const item of items) {
    if (typeof item.sequence === 'number' && (latest === undefined || item.sequence > latest)) latest = item.sequence;
  }
  return latest;
}

/**
 * An answer resolved while its chat's items were not at hand (it began in a pane that is no longer selected) stays
 * after the newest item there is when it is first drawn: `pinned` remembers that per row. Not sent rows are never
 * pinned: they live at the live edge. `rows` itself when none changes.
 */
export function pinHeardRows(rows: readonly Turn[], items: Iterable<ItemView>, pinned: Map<string, number>): Turn[] {
  let latest: number | undefined | null = null;
  let changed = false;
  const out = rows.map((row) => {
    const heard = heardOf(row);
    if (!heard || heard.state !== 'answered' || heard.after !== undefined) return row;
    let after = pinned.get(row.id);
    if (after === undefined) {
      if (latest === null) latest = latestSequence(items);
      if (latest === undefined) return row;
      after = latest;
      pinned.set(row.id, after);
    }
    changed = true;
    return { ...row, heard: { ...heard, after } } as HeardTurn;
  });
  return changed ? out : rows as Turn[];
}

/** Orca's rows, each one that settled a heard row carrying that row's key (`keys`: Orca item id -> heard row id). */
export function keyedRows(rows: readonly Turn[], keys: ReadonlyMap<string, string>): Turn[] {
  if (keys.size === 0) return rows as Turn[];
  let changed = false;
  const out = rows.map((row) => {
    const key = keys.get(row.id);
    if (!key || (row as HeardTurn).renderKey === key) return row;
    changed = true;
    return { ...row, renderKey: key } as HeardTurn;
  });
  return changed ? out : rows as Turn[];
}

/**
 * Orca's rows with the heard rows among them. A row being heard or sent, and every Not sent row, is drawn
 * last: the live edge, after the last item of its chat, where the person is looking. An answer stays where it was
 * resolved, after Orca's item `after`, so it never sticks under every later row. `rows` itself when there are none.
 */
export function placeHeardRows(rows: readonly Turn[], heard: readonly Turn[], items: Iterable<ItemView>): Turn[] {
  if (heard.length === 0) return rows as Turn[];
  const sequence = new Map<string, number>();
  for (const item of items) if (typeof item.sequence === 'number') sequence.set(item.itemId, item.sequence);
  const out = [...rows];
  const last: Turn[] = [];
  for (const row of heard) {
    const heard = heardOf(row);
    const after = heard?.state === 'unsent' ? undefined : heard?.after;
    if (after === undefined) {
      last.push(row);
      continue;
    }
    let at = out.length;
    for (let index = out.length - 1; index >= 0; index -= 1) {
      const seq = sequence.get(out[index]!.id);
      if (seq !== undefined && seq > after) at = index;
      else if (seq !== undefined) break;
    }
    out.splice(at, 0, row);
  }
  return last.length ? [...out, ...last] : out;
}

/**
 * How long before a heard row was drawn Orca may have recorded the same words. A Push-to-Talk
 * final carries no partial before it, and a delivery into a running turn reaches Orca before
 * its final reaches the page, so Orca's time can lead the row's by the send and the render.
 */
const HEARD_SETTLE_LEAD_MS = 5_000;

/**
 * The heard rows worth drawing:
 *   - a complete row with no words is gone: an empty final, nothing was said (the engine no longer drops what it
 *     heard this way; it resolves the row Not sent with its words);
 *   - an unfinished row with a later heard row after it ended without its final (the engine starts a new utterance
 *     only after the previous one is finalized): it stays, Not sent, never silently gone.
 * Returns `heard` itself when nothing changes.
 */
export function liveHeardRows(heard: readonly Turn[]): Turn[] {
  let changed = false;
  const kept: Turn[] = [];
  heard.forEach((row, index) => {
    if (row.complete && row.content.trim() === '') {
      changed = true;
      return;
    }
    if (!row.complete && index !== heard.length - 1) {
      changed = true;
      if (row.content.trim()) kept.push(unsentHeard(row as HeardTurn, {}));
      return;
    }
    kept.push(row);
  });
  return changed ? kept : (heard as Turn[]);
}

/** The words of one queued card (Orca's AgentSessionQueuedMessage body): its text blocks, one per line. */
function queuedCardWords(card: Readonly<{ body?: Readonly<{ blocks?: readonly Readonly<{ type: string; text?: string }>[] }> }>): string {
  return (card.body?.blocks ?? []).flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n');
}

/**
 * A spoken utterance that became Orca's queued card shows once, as the card.
 * A heard row is hidden once a card holds the same words, and stays hidden (`hidden` remembers
 * its id) until Orca's own user row settles it (`settleHeardRows`), so it never flashes back between
 * the card leaving and Orca's row arriving. A deleted card's words were never sent; its row stays gone.
 * Returns `heard` itself when nothing is hidden.
 */
export function queuedHeardRows(
  heard: readonly Turn[],
  queued: readonly Readonly<{ body?: Readonly<{ blocks?: readonly Readonly<{ type: string; text?: string }>[] }> }>[],
  hidden: Set<string>,
): Turn[] {
  // Every card, waiting or returned: the card is where those words show.
  const waiting = queued.map(queuedCardWords).filter((words) => words.trim() !== '');
  const kept = heard.filter((row) => {
    if (hidden.has(row.id)) return false;
    const state = heardOf(row)?.state;
    if (!row.complete || state === 'unsent' || state === 'answered') return true;
    if (!waiting.some((card) => sameMessage(card, row.content))) return true;
    hidden.add(row.id);
    return false;
  });
  return kept.length === heard.length ? (heard as Turn[]) : kept;
}

/**
 * Which heard rows Orca has now recorded as its own user rows: a complete row (not an answer, which never becomes a
 * message) whose words are a user item's (`sameMessage`, attachments' references allowed) first seen at or after the
 * row was drawn (or just before it, HEARD_SETTLE_LEAD_MS). A Not sent row matches too: its Send, or a late Orca row,
 * settles it (the VM then forgets the engine's copy); a held one-word reply only once its Send made it a sending row. `kept`: the rows still drawn
 * (after `liveHeardRows`); `matched`: Orca item id -> heard row id, the key Orca's row keeps so it takes the heard
 * row's place without a remount.
 */
export function matchHeardRows(heard: readonly Turn[], items: readonly ItemView[], seenAt: SeenAt):
  { kept: Turn[]; matched: Map<string, string> } {
  const matched = new Map<string, string>();
  const users = sortItems(items).filter((item) => item.kind === 'message' && item.role === 'user');
  const live = liveHeardRows(heard);
  if (users.length === 0) return { kept: live, matched };
  const kept = live.filter((row) => {
    // A held one-word reply was never sent: another message with its words (typed, say) is not it.
    if (!row.complete || heardOf(row)?.state === 'answered' || heardOf(row)?.held) return true;
    const drawnAt = Date.parse(row.createdAt);
    const match = users.find((item) =>
      !matched.has(item.itemId)
      && sameMessage(item.text ?? '', row.content)
      && Date.parse(createdAtOf(item, seenAt)) >= drawnAt - HEARD_SETTLE_LEAD_MS);
    if (!match) return true;
    matched.set(match.itemId, row.id);
    return false;
  });
  return { kept: kept.length === live.length ? live : kept, matched };
}

/** The heard rows still drawn once Orca's own rows settle them (`matchHeardRows`); `heard` itself when none did. */
export function settleHeardRows(heard: readonly Turn[], items: readonly ItemView[], seenAt: SeenAt): Turn[] {
  const { kept } = matchHeardRows(heard, items, seenAt);
  return kept.length === heard.length && kept.every((row, index) => row === heard[index]) ? (heard as Turn[]) : kept;
}
