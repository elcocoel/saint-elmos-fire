// Fire host file: rename chats the traditional way, as Orca does: a chat's one name, set by hand. The route is the engine's (POST /api/chats/{id}/rename:
// Orca's agentSession.rename for Orca's chats, the app's own session/titleChanged for another app's).
//
// normalizeChatName is ported from stablyai/orca @ ccd4592: src/shared/agent-session/agent-session-conversation-name.ts
// (normalizeAgentSessionConversationName and its limit) and src/shared/surrogate-safe-text-slice.ts (the cut).
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: one file; the cut is inlined.
//
// The name shows at once (holdTitle): the tab and the panel row draw the new name before the app answers, keep it
// until the list (the 3 s tree) shows it, and go back to the list's name when the app says no (dropTitle), or when the
// list still doesn't show it SETTLE_MS after the app's yes (what flows through leads; nothing is checked here).
'use client';

import { answered } from './request-error.ts';
import { useSyncExternalStore } from 'react';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Orca's AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH: past any provider's own cap, short of a pasted essay. */
export const CHAT_NAME_MAX_LENGTH = 200;

/** Whitespace, controls and Cf characters except U+200C/U+200D (Persian, Hindi, joined emoji). */
const UNRENDERABLE_RUN = /(?:[\s\p{Cc}\p{Zl}\p{Zp}]|(?![‌‍])\p{Cf})+/gu;
/** Joiners survive normalization but alone, or with collapsed spaces, still form a blank label. */
const BLANK_ONLY = /^[\s‌‍]+$/u;
/** Unpaired surrogates (rendered as U+FFFD); both halves of astral characters stay. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;
/** A cut inside an emoji sequence strands the joiner that attached it. */
const TRAILING_DANGLE = /[\s‌‍]+$/u;

/** The name Orca would store, or null for no name (blank). */
export function normalizeChatName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(LONE_SURROGATE, '').replace(UNRENDERABLE_RUN, ' ').trim();
  if (!collapsed || BLANK_ONLY.test(collapsed)) return null;
  if (collapsed.length <= CHAT_NAME_MAX_LENGTH) return collapsed;
  // Cut at a character boundary, never between a surrogate pair.
  let end = CHAT_NAME_MAX_LENGTH;
  const last = collapsed.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return collapsed.slice(0, end).replace(TRAILING_DANGLE, '') || null;
}

/** Rename the chat in its app. Throws the engine's (the app's) words when it says no. */
export async function renameChat(sessionId: string, title: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const body = parsed && typeof parsed === 'object' ? parsed : {};
  if (!response.ok || body.ok === false) {
    throw new Error(typeof body.error === 'string' && body.error ? body.error : answered(response.status));
  }
}

// ── the name shown at once ──────────────────────────────────────────────────

/** How long a name the app took waits for the list to show it before the list's name leads again. */
export const SETTLE_MS = 15_000;

type Held = { title: string; token: number; settledAt: number | null };
const held = new Map<string, Held>();
const listeners = new Set<() => void>();
let version = 0;
let nextToken = 1;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** Show `title` for the chat at once; answers a token for settleTitle / dropTitle. */
export function holdTitle(sessionId: string, title: string): number {
  const token = nextToken++;
  held.set(sessionId, { title, token, settledAt: null });
  changed();
  return token;
}

/** The app took the name: keep showing it until the list does, at most SETTLE_MS from `now`. */
export function settleTitle(sessionId: string, token: number, now = Date.now()): void {
  const entry = held.get(sessionId);
  if (!entry || entry.token !== token) return;
  entry.settledAt = now;
  changed();
  const timer = setTimeout(changed, SETTLE_MS + 50); // redraw once the hold has run out
  (timer as unknown as { unref?: () => void }).unref?.();
}

/** The app said no: the list's name again (unless a later rename holds the chat). */
export function dropTitle(sessionId: string, token: number): void {
  const entry = held.get(sessionId);
  if (!entry || entry.token !== token) return;
  held.delete(sessionId);
  changed();
}

/** The name to draw for a chat whose list name is `listTitle`. */
export function shownTitle(sessionId: string, listTitle: string, now = Date.now()): string {
  const entry = held.get(sessionId);
  if (!entry) return listTitle;
  if (entry.title === listTitle) {
    if (entry.settledAt !== null) held.delete(sessionId); // the list caught up: it leads from here
    return listTitle;
  }
  if (entry.settledAt !== null && now - entry.settledAt > SETTLE_MS) {
    held.delete(sessionId);
    return listTitle;
  }
  return entry.title;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** shownTitle(), redrawn whenever a rename starts, is answered or runs out. */
export function useShownTitle(sessionId: string, listTitle: string): string {
  useSyncExternalStore(subscribe, () => version, () => version);
  return shownTitle(sessionId, listTitle);
}
