// Fire integration code (new file): the companion server's own routes.
//
// Fire's lifted modules keep calling the routes Fire called (/api/ws, /api/consent,
// /api/cancel, /api/voice-id, /api/speech-pipelines, /api/intake-config). This file
// holds only the companion-only routes ("new"): the Orca chat list,
// the selection, the typed turn when no voice socket is live, and the one SSE stream.
import { answered } from './request-error.ts';
import { useSyncExternalStore } from 'react';
import { openEventStream } from '@elmo/ui/event-streams';

/** One Orca chat, as GET /api/chats lists it. */
export type OrcaChat = Readonly<{
  sessionId: string;
  title: string;
  agent: string;
  worktree: string;
  state: string | null;
}>;

/** One Orca history item, as the server projects it (server lane ItemView). */
/**
 * Orca's own item as the server passes it through (orca_chat.orca_passthrough):
 * the journal body as Orca wrote it (a tool's output removed, its size kept as `outputChars`; a turn's
 * contextUsage removed; long text capped), its turnScope, observedAt and agentId. The page's row
 * classifiers read Orca's fields from here.
 */
export type OrcaItem = Readonly<{
  body: Readonly<{ kind: string } & Record<string, unknown>>;
  turnScope?: Readonly<{ kind: string; turnItemId?: string }> | null;
  observedAt?: number | null;
  agentId?: string | null;
}>;

export type ItemView = Readonly<{
  itemId: string;
  revision?: number | null;
  sequence?: number | null;
  kind: string;
  turnItemId?: string | null;
  role?: string | null;
  text?: string | null;
  origin?: 'voice' | 'typed' | null;
  observedAt?: number | null;
  tool?: Readonly<{
    name?: string | null; state?: string | null; exitCode?: number | null; summary?: string | null;
    input?: string; output?: string; partial?: boolean;
  }> | null;
  approval?: Readonly<{
    title?: string | null;
    detail?: string | null;
    options?: readonly Readonly<{ id: string; label: string }>[];
    state?: string | null;
    selectedOptionId?: string | null;
  }> | null;
  turn?: Readonly<{ state?: string | null; outcome?: string | null }> | null;
  /** The live journal supplied this root turn’s outcome. */
  liveTurn?: boolean;
  /** Orca's own item (above); absent from older servers. */
  orca?: OrcaItem | null;
}>;

/** An item as Orca's journal holds it (AgentJournalRenderItem): its id, revision and sequence with Orca's own fields,
 *  for Orca's code that reads items. Items without `orca` (older servers) are left out. */
export function orcaJournalItems(items: readonly ItemView[]): Readonly<Record<string, unknown>>[] {
  return items.flatMap((item) => (item.orca
    ? [{ itemId: item.itemId, revision: item.revision ?? 0, sequence: item.sequence ?? 0, ...item.orca }]
    : []));
}

/** Fire's consent card shape (lib/agents/types.ts / ConsentApprovalWidget). */
export type HermesConsent = Readonly<{
  type: 'consent';
  requestId: string;
  command: string;
  description: string;
  options?: readonly Readonly<{ value: string; label: string }>[];
}>;

export type HermesNotice = Readonly<{
  type: 'notice';
  level: 'info' | 'warn' | 'error';
  code?: string;
  text: string;
}>;

/**
 * One card of Orca's queue, as the history page publishes it (Orca's
 * AgentSessionQueuedMessage, shared/agent-session/requests/agent-session-queued-message-wire.ts @ ccd4592):
 * a message sent while the agent works waits here until the turn ends, or until its Steer.
 */
export type QueuedMessage = Readonly<{
  messageId: string;
  position: number;
  body: Readonly<{ blocks?: readonly Readonly<{ type: string; text?: string } & Record<string, unknown>>[]; command?: unknown; from?: unknown } & Record<string, unknown>>;
  state: 'waiting' | 'returned';
  paused?: true;
  pausedReason?: string;
  returnedReason?: string | null;
  returnedRejection?: Readonly<{ kind: string } & Record<string, unknown>>;
}>;

/** Orca's queue pause (after a Stop or a failure): automatic sends wait until Resume or the next turn. */
export type QueuePause = Readonly<{ reason: string }>;

/** The queue fields of the selected chat's history page, as the engine forwards them (SSE `chat_queue`). */
export type ChatQueue = Readonly<{
  queuedMessages: readonly QueuedMessage[];
  queuePause: QueuePause | null;
  nextQueuedMessageId: string | null;
}>;

export const EMPTY_CHAT_QUEUE: ChatQueue = Object.freeze({ queuedMessages: [], queuePause: null, nextQueuedMessageId: null });

/** The SSE frames of GET /api/events. Each `data:` line is one JSON object. */
export type CompanionEvent =
  | Readonly<{ event: 'chat_selected'; chat: OrcaChat | null; items: readonly ItemView[] }>
  | Readonly<{ event: 'chat_item'; sessionId: string; item: ItemView }>
  | Readonly<{ event: 'chat_state'; sessionId: string | null; working: boolean; actionablePromptIds: readonly string[] }>
  | Readonly<{ event: 'chat_queue'; sessionId: string | null } & Partial<ChatQueue>>
  | Readonly<{ event: 'hermes'; data: HermesConsent | HermesNotice | Record<string, unknown> }>;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

function errorOf(body: Record<string, unknown>, status: number): string {
  return typeof body.error === 'string' && body.error.trim()
    ? body.error
    : answered(status);
}

export async function listChats(fetcher: Fetch = fetch): Promise<{ chats: OrcaChat[]; selected: string | null }> {
  const response = await fetcher('/api/chats');
  const body = await readJson(response);
  if (!response.ok) throw new Error(errorOf(body, response.status));
  return {
    chats: Array.isArray(body.chats) ? (body.chats as OrcaChat[]) : [],
    selected: typeof body.selected === 'string' ? body.selected : null,
  };
}

export type SelectResult =
  | Readonly<{ ok: true; chat: OrcaChat }>
  | Readonly<{ ok: false; status: number; error: string }>;

export async function selectChat(sessionId: string, fetcher: Fetch = fetch): Promise<SelectResult> {
  const response = await fetcher('/api/chats/select', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });
  const body = await readJson(response);
  if (!response.ok || body.ok === false) {
    return { ok: false, status: response.status, error: errorOf(body, response.status) };
  }
  return { ok: true, chat: body.chat as OrcaChat };
}

/** No chat. The voice lets go of its chat (hidden, with no chat in view); the event stream then says
 *  chat_selected with no chat. A refusal is answered as an error string, never thrown. */
export async function deselectChat(fetcher: Fetch = fetch): Promise<string | null> {
  const response = await fetcher('/api/chats/select', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: null }),
  });
  const body = await readJson(response);
  return !response.ok || body.ok === false ? errorOf(body, response.status) : null;
}

export type TurnResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; error: string }>;

/**
 * A typed turn while no voice socket is live (POST /api/turn). `steer` is Orca's alternate send
 * (Cmd/Ctrl+Enter while the agent works): into the running turn at once instead of Orca's queue;
 * the engine takes it the same way while a voice socket is live.
 */
export async function postTurn(text: string, fetcher: Fetch = fetch, steer = false, attachments?: readonly string[],
  joins?: readonly string[]): Promise<TurnResult> {
  // Orca store paths, sent as Orca's composer sends them (engine: image-ref, or @path).
  const files = attachments?.length ? { attachments: [...attachments] } : {};
  // the waiting words the page put in front of `text`, by the engine's keys: they no longer wait there.
  const joined = joins?.length ? { joins: [...joins] } : {};
  const response = await fetcher('/api/turn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(steer ? { text, steer: true, ...files, ...joined } : { text, ...files, ...joined }),
  });
  const body = await readJson(response);
  if (!response.ok || body.ok === false) return { ok: false, error: errorOf(body, response.status) };
  return { ok: true };
}

/**
 * A Not sent row's "Send here" (voice-input fix): the words the voice held back go as one plain message into the
 * chat whose pane shows the row, selected or not, never as an approval's answer or a steer (POST /api/turn with
 * `resend`). `queued`: Orca holds them as a queued card behind its running turn. `held`: a held one-word
 * reply's Send, by the engine's key for it, so it no longer waits for the next spoken message; `joined`: it already
 * went in front of one, and nothing more was sent.
 */
export async function resendSpoken(
  chat: string,
  text: string,
  { held }: { held?: string } = {},
  fetcher: Fetch = fetch,
): Promise<TurnResult & { queued?: boolean; joined?: boolean }> {
  const response = await fetcher('/api/turn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(held ? { text, sessionId: chat, resend: true, held } : { text, sessionId: chat, resend: true }),
  });
  const body = await readJson(response);
  if (!response.ok || body.ok === false) return { ok: false, error: errorOf(body, response.status) };
  if (body.joined === true) return { ok: true, joined: true };
  return body.queued ? { ok: true, queued: true } : { ok: true };
}

/**
 * words that did not go out, waiting at the live edge (POST /api/heard, engine voice_held.py). `mute`: the mic
 * was muted, so the chat's voice ends the utterance it is hearing and its words wait (muting stops the frames: the
 * utterance would otherwise never end). `wait`: a row the page itself gave up on waits like the engine's own, so the
 * next spoken message takes it. `discard`: Discard, the words are forgotten.
 */
export async function heardAction(
  chat: string,
  action: 'mute' | 'wait' | 'discard',
  { key, text }: { key?: string; text?: string } = {},
  fetcher: Fetch = fetch,
): Promise<boolean> {
  const response = await fetcher('/api/heard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: chat, action, ...(key ? { key } : {}), ...(text !== undefined ? { text } : {}) }),
  });
  return response.ok;
}

/**
 * A queued card's action, through the engine's queue routes (engine/fire_engine/queue_routes.py):
 * `send` is Orca's Steer while the agent works (its Send when idle), `delete` its Delete,
 * `resume` lifts the queue's pause. A 404 means the card is no longer queued.
 */
export async function queueAction(
  chat: string,
  action: 'send' | 'delete' | 'resume',
  messageId?: string,
  fetcher: Fetch = fetch,
): Promise<TurnResult & { status?: number }> {
  const base = `/api/chats/${encodeURIComponent(chat)}/queue`;
  const response = action === 'resume'
    ? await fetcher(`${base}/resume`, { method: 'POST' })
    : await fetcher(`${base}/${encodeURIComponent(messageId ?? '')}${action === 'send' ? '/send' : ''}`, {
      method: action === 'send' ? 'POST' : 'DELETE',
    });
  const body = await readJson(response);
  if (!response.ok || body.ok === false) return { ok: false, status: response.status, error: errorOf(body, response.status) };
  return { ok: true };
}

let startedAgain = 0;
const startWatchers = new Set<() => void>();

/** How often the engine came back to this page with no chat picked: it was restarted (an update does that). */
export function useEngineStartedAgain(): number {
  return useSyncExternalStore((changed) => { startWatchers.add(changed); return () => { startWatchers.delete(changed); }; },
    () => startedAgain, () => startedAgain);
}

/** The one stream of /api/events, on the page's stream socket (@elmo/ui/event-streams). Returns its close. */
export function subscribeCompanionEvents(
  onEvent: (event: CompanionEvent) => void,
  onReachable?: (reachable: boolean) => void,
): () => void {
  const source = openEventStream('/api/events');
  let opens = 0;
  let snapshotDue = false;
  source.onopen = () => { opens += 1; snapshotDue = true; onReachable?.(true); };
  source.onerror = () => onReachable?.(false);
  source.onmessage = (message) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.data);
    } catch {
      return;
    }
    if (parsed && typeof parsed === 'object' && typeof (parsed as { event?: unknown }).event === 'string') {
      const event = parsed as CompanionEvent;
      onEvent(event);
      // Every opening starts with the engine's own pick; none on a line that was open before means it started again.
      const again = snapshotDue && opens > 1 && event.event === 'chat_selected' && !event.chat;
      snapshotDue = false;
      if (again) {
        startedAgain += 1;
        for (const watcher of [...startWatchers]) watcher();
      }
    }
  };
  return () => source.close();
}
