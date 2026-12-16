// fire host file: a queued card's Move, its edit lease and its Save, through the
// engine's queue routes (engine/fire_engine/queue_routes.py), for Orca's reorder and edit in place. `value` is Orca's
// own answer (`status` and so on); a 404 answers `gone`: the card is no longer queued.
import { engineFetch, failedRequest, isAbort, requestLine, unreadableAnswer } from '@elmo/orca-client/request-error';

export type QueueWriteAnswer =
  | Readonly<{ ok: true; value: Record<string, unknown> }>
  | Readonly<{ ok: false; status: number; error: string }>;

export async function queueWrite(
  chat: string,
  messageId: string,
  action: 'move' | 'edit' | 'update',
  body: Record<string, unknown>,
  fetcher: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<QueueWriteAnswer> {
  const base = `/api/chats/${encodeURIComponent(chat)}/queue/${encodeURIComponent(messageId)}`;
  const path = action === 'update' ? base : `${base}/${action}`;
  const init = { method: action === 'update' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const label = { move: 'Moving the queued message', edit: 'Editing the queued message', update: 'Saving the queued message' }[action];
  let response: Response;
  try {
    response = await engineFetch(label, fetcher, path, init);
  } catch (cause) {
    if (isAbort(cause)) throw cause;
    return { ok: false, status: 0, error: cause instanceof Error ? cause.message : String(cause) };
  }
  const answer = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (response.status === 404) return { ok: true, value: { status: 'gone' } };
  if (!response.ok || !answer || answer.ok === false) {
    const failed = !answer && response.ok ? unreadableAnswer(label, requestLine(init.method, path), response) : await failedRequest(label, requestLine(init.method, path), response, answer);
    return { ok: false, status: response.status, error: failed.message };
  }
  return { ok: true, value: answer };
}
