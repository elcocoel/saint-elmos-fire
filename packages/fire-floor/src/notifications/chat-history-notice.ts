// Orca 1.4.309's large chat history notice, its loop: use-perf-notices.ts (startPerfNoticeLoop, nextNotice), the
// orca-chat-history branch, which is the one Fire serves. Its timings, gates and ledger are Orca's, carried in
// @elmo/orca-chat (src/chat-history.ts: CHAT_HISTORY_TIMING, chatHistoryNoticeMayRead, chatHistoryPastLine,
// chatHistoryNotice; the ledger is Orca's perf-notice-ledger.ts).
//
// Where Fire differs, and why:
// - Orca reads its settings from its own store; Fire asks Orca for them first (`readSettings`, no size), so a notice
//   that can't show still measures nothing.
// - Orca's presence is "trusted input within the away threshold" on a desktop and the window's focus alone in a
//   browser (agent-auto-ack-presence.ts: not gated where there is no idle query). Fire's page has no idle query, so
//   its focus is the gate. Its activity signals are focus, visibility, a press and a key; Orca also counts pointer
//   moves and the wheel, which Fire's waste rule keeps handlers off (tools/check-waste.mjs).
import {
  CHAT_HISTORY_TIMING,
  chatHistoryNotice,
  chatHistoryNoticeMayRead,
  chatHistoryPastLine,
  type ChatHistoryNotice,
  type ChatHistorySettings,
  type OldOrcaChatsPreview,
  type OrcaChatHistoryDiskUsage,
} from '@elmo/orca-chat/generated/chat.js';

const MINUTE = 60_000;

export type ChatHistoryNoticeDeps = {
  /** Orca's three settings, without the size. */
  readSettings(): Promise<ChatHistorySettings | null>;
  /** The history's size, within Orca's own limit; null when Orca can't say. */
  readUsage(): Promise<OrcaChatHistoryDiskUsage | null>;
  /** Orca's preview of its chats from deleted workspaces. */
  readPreview(): Promise<OldOrcaChatsPreview | null>;
  /** Records it in the ledger and shows it. */
  show(notice: ChatHistoryNotice, at: number): void;
  /** Orca's quiet time besides typing: a modal open, or Settings. */
  busy(): boolean;
  /** The window has the user's focus (Orca's isIdle, negated). */
  focused(): boolean;
  now(): number;
};

type Tracking = { checkedAt: number; measuredAt: number };

function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work.catch(() => fallback), new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); })])
    .finally(() => clearTimeout(timer));
}

/** Orca's nextNotice, for orca-chat-history: every gate in its order, each rechecked after every await. */
export async function nextChatHistoryNotice(deps: ChatHistoryNoticeDeps, now: number, blocked: () => boolean,
  tracking: Tracking): Promise<ChatHistoryNotice | null> {
  if (now - tracking.checkedAt < CHAT_HISTORY_TIMING.recheckMs) return null;
  const settings = await deps.readSettings();
  if (blocked() || !chatHistoryNoticeMayRead(settings, now)) return null;
  tracking.checkedAt = now;
  const usage = await withTimeout(deps.readUsage(), CHAT_HISTORY_TIMING.sizeTimeoutMs, null);
  if (blocked() || !chatHistoryPastLine(usage) || now - tracking.measuredAt < CHAT_HISTORY_TIMING.measureIntervalMs
    || !chatHistoryNoticeMayRead(settings, deps.now())) return null;
  tracking.measuredAt = deps.now();
  const preview = await withTimeout(deps.readPreview(), CHAT_HISTORY_TIMING.measureTimeoutMs, null);
  return chatHistoryNotice(preview);
}

/** Orca's startPerfNoticeLoop: one read at a time, only while the window has focus; activity restarts it. A notice
 *  found during quiet time is kept and shown once the quiet ends, until its preview expires. */
export function startChatHistoryNoticeLoop(deps: ChatHistoryNoticeDeps): () => void {
  const tracking: Tracking = { checkedAt: Number.NEGATIVE_INFINITY, measuredAt: Number.NEGATIVE_INFINITY };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let disposed = false;
  let lastKeyAt = Number.NEGATIVE_INFINITY;
  let retained: ChatHistoryNotice | null = null;
  const quiet = () => deps.now() - lastKeyAt < CHAT_HISTORY_TIMING.typingQuietMs || deps.busy();
  const idle = () => disposed || !deps.focused();
  const blocked = () => idle() || quiet();
  const clear = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
  };
  const schedule = (delay: number) => {
    clear();
    if (!reading && !idle()) timer = setTimeout(() => void tick(), delay);
  };
  const tick = async () => {
    timer = null;
    if (idle()) return;
    if (quiet()) { schedule(CHAT_HISTORY_TIMING.quietRetryMs); return; }
    reading = true;
    try {
      const now = deps.now();
      if (retained && retained.expiresAt <= now) {
        retained = null;
        tracking.measuredAt = Number.NEGATIVE_INFINITY;
      }
      const notice = retained ?? await nextChatHistoryNotice(deps, now, blocked, tracking);
      const shownAt = deps.now();
      retained = null;
      // During the read the user may have changed the setting, or another window shown it (Orca's own note).
      if (!disposed && notice && notice.expiresAt > shownAt) {
        const settings = await deps.readSettings();
        if (!disposed && chatHistoryNoticeMayRead(settings, shownAt)) {
          if (!blocked()) deps.show(notice, shownAt);
          else retained = notice;
        }
      }
    } catch {
      // A failed reading waits for the next interval instead of retrying hot.
    } finally {
      reading = false;
    }
    schedule(retained ? CHAT_HISTORY_TIMING.quietRetryMs : CHAT_HISTORY_TIMING.readIntervalMs);
  };
  const onActivity = () => {
    if (timer === null && !reading) schedule(retained ? 0 : MINUTE);
  };
  const onInput = (event: Event) => { if (event.isTrusted) onActivity(); };
  const onKey = () => { lastKeyAt = deps.now(); };
  window.addEventListener('blur', clear);
  window.addEventListener('keydown', onKey, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onActivity);
  window.addEventListener('focus', onActivity);
  window.addEventListener('pointerdown', onInput, { passive: true });
  window.addEventListener('keydown', onInput, { capture: true, passive: true });
  onActivity();
  return () => {
    disposed = true;
    retained = null;
    clear();
    window.removeEventListener('blur', clear);
    window.removeEventListener('keydown', onKey, { capture: true });
    document.removeEventListener('visibilitychange', onActivity);
    window.removeEventListener('focus', onActivity);
    window.removeEventListener('pointerdown', onInput);
    window.removeEventListener('keydown', onInput, { capture: true });
  };
}
