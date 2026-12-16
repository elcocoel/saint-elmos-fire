// fire host file: the stop-and-close question, answerable by voice.
// While the page asks "Stop the running agent and close?", the engine knows which chat it asks about
// (engine/fire_engine/close_ask.py), so the user's spoken yes or no answers it on the mic path. The page asks, watches for
// that answer, and clears the question when it goes (a click, Escape, a click away).
//   POST /api/close-ask {sessionId, title}   GET /api/close-ask   POST /api/close-ask/clear {sessionId}
export const CLOSE_ASK = '/api/close-ask';

export type CloseAskState = Readonly<{
  pending: { sessionId: string; title: string } | null;
  answered: { sessionId: string; outcome: 'closed' | 'kept' } | null;
}>;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const post = (fetcher: Fetch, url: string, body: unknown) =>
  fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function openCloseAsk(sessionId: string, title: string | null, fetcher: Fetch = fetch): Promise<void> {
  await post(fetcher, CLOSE_ASK, { sessionId, title: title ?? undefined }).catch(() => undefined);
}

export async function clearCloseAsk(sessionId: string, fetcher: Fetch = fetch): Promise<void> {
  await post(fetcher, `${CLOSE_ASK}/clear`, { sessionId }).catch(() => undefined);
}

export async function readCloseAsk(fetcher: Fetch = fetch): Promise<CloseAskState | null> {
  try {
    const response = await fetcher(CLOSE_ASK);
    return response.ok ? ((await response.json()) as CloseAskState) : null;
  } catch {
    return null;
  }
}

/** The spoken outcome for this chat's question, if the engine has one. */
export function spokenOutcome(state: CloseAskState | null, sessionId: string): 'closed' | 'kept' | null {
  return state?.answered?.sessionId === sessionId ? state.answered.outcome : null;
}
