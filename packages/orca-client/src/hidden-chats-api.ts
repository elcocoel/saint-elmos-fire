// Fire host file (closing hides a chat, it never stops it): hide and show.
// Server: fire_engine/hidden_chats.py. A hidden chat leaves this door's panes and ordinary list and keeps running in Orca
// (nothing is sent to Orca); the tree lists it in its workspace's `hidden` fold. "Stop and close" is closeChat
// (chat-lifecycle-api.ts). With no `doors`, the engine acts on the door that serves the page.

import { answered } from './request-error.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function post(path: string, fetcher: Fetch): Promise<Record<string, unknown>> {
  const response = await fetcher(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const body = parsed && typeof parsed === 'object' ? parsed : {};
  if (!response.ok || body.ok === false) {
    throw new Error(typeof body.error === 'string' && body.error ? body.error : answered(response.status));
  }
  return body;
}

const doorsOf = (body: Record<string, unknown>): string[] =>
  Array.isArray(body.hidden) ? body.hidden.filter((d): d is string => typeof d === 'string') : [];

/** Hide the chat in this door; answers the doors it is hidden in. */
export async function hideChat(sessionId: string, fetcher: Fetch = fetch): Promise<string[]> {
  return doorsOf(await post(`/api/chats/${encodeURIComponent(sessionId)}/hide`, fetcher));
}

/** Show a hidden chat again in this door; answers the doors it is still hidden in. */
export async function showChat(sessionId: string, fetcher: Fetch = fetch): Promise<string[]> {
  return doorsOf(await post(`/api/chats/${encodeURIComponent(sessionId)}/show`, fetcher));
}
