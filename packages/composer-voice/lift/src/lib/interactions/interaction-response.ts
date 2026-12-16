// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
type InteractionResponse = Pick<Response, 'ok' | 'status' | 'text'>;

type InteractionFetcher = (
  input: string,
  init: RequestInit,
) => Promise<InteractionResponse>;

export class InteractionResponseError extends Error {
  readonly status: number;
  readonly outcome?: string;

  constructor(status: number, detail: string, outcome?: string) {
    super(
      detail
        ? `Interaction response failed with ${status}: ${detail}`
        : `Interaction response failed with ${status}`,
    );
    this.name = 'InteractionResponseError';
    this.status = status;
    this.outcome = outcome;
  }
}

export function isTerminalInteractionResponseError(
  error: unknown,
): error is InteractionResponseError {
  return error instanceof InteractionResponseError && error.status === 409;
}

export function terminalInteractionResponseMessage(
  error: InteractionResponseError,
  subject: string,
  continuation: string,
): string {
  const state = error.outcome === 'cancelled'
    ? 'was cancelled'
    : error.outcome === 'not_found'
      ? 'is no longer pending'
      : 'expired';
  return `This ${subject} ${state}. ${continuation}`;
}

export async function postInteractionResponse(
  path: '/api/ask' | '/api/consent' | '/api/capability',
  body: Record<string, unknown>,
  fetcher: InteractionFetcher = fetch,
): Promise<void> {
  const response = await fetcher(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.ok) return;

  const detail = (await response.text().catch(() => '')).trim();
  let outcome: string | undefined;
  if (detail) {
    try {
      const payload = JSON.parse(detail) as { status?: unknown };
      if (typeof payload.status === 'string' && payload.status.trim()) {
        outcome = payload.status.trim();
      }
    } catch {
      // Plain-text errors remain valid detail; provenance is simply absent.
    }
  }
  throw new InteractionResponseError(response.status, detail, outcome);
}
