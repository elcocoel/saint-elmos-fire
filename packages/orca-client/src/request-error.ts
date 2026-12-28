// One way for a page request to fail in words: the reason when the engine gave one, else "That didn’t work". What Fire was
// doing goes to the console: the line stands where the user did it.
//
// The reason, in order: the route's own `error` (the engine's JSON), FastAPI's `detail` (a string, or the 422 list as
// "field: message"), else a plain line for what happened. What a person can't use (the route, the status, a code, an
// exception's name, a traceback) goes to the window's console with the engine's log beside it, never on screen: the query
// string (it may hold a token or a path), a header, or a body this file didn't understand go nowhere.

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A failed request. `message` is the person's; `reason` is what the engine said, as it said it (a code a caller reads
 *  too), or the plain line; `details` names the request and the status, for a line's Copy. `status` is 0 when no answer came (offline, refused, timed out). */
export class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly reason: string, readonly details: string = message) {
    super(message);
    this.name = 'RequestError';
  }
}

const REASON_MAX = 240;
const DETAIL_ROWS = 3;
const STATUS_NAMES = new Set(['not found', 'method not allowed', 'internal server error', 'bad gateway', 'service unavailable', 'bad request', 'forbidden', 'unauthorized']);

/** The route alone: no query string or fragment, which can carry values the user typed or a token. */
export function routeOf(input: string): string {
  const cut = input.search(/[?#]/);
  return cut < 0 ? input : input.slice(0, cut);
}

/** What the page shows for "METHOD /route". */
export function requestLine(method: string | undefined, input: string): string {
  return `${(method ?? 'GET').toUpperCase()} ${routeOf(input)}`;
}

function oneLine(text: string): string | null {
  const cleaned = text.trim();
  if (!cleaned) return null;
  // A traceback or a multi-line dump isn't a reason for a person: the engine log has it.
  if (/Traceback \(most recent call last\)|\n\s+File "|\n\s+at\s/.test(cleaned) || cleaned.includes('\n')) return null;
  return cleaned.length > REASON_MAX ? `${cleaned.slice(0, REASON_MAX - 1)}…` : cleaned;
}

/** FastAPI's 422: `detail: [{loc: ['body', 'need'], msg: 'Field required', type, input, ctx}]` → "need: Field required".
 *  Only the field's name and the message are read; `input` (the value sent) and `ctx` never are. */
function validationLines(rows: readonly unknown[]): string | null {
  const lines: string[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const { loc, msg } = row as { loc?: unknown; msg?: unknown };
    if (typeof msg !== 'string' || !msg.trim()) continue;
    const field = Array.isArray(loc)
      ? loc.filter((part) => (typeof part === 'string' || typeof part === 'number') && part !== 'body' && part !== 'query' && part !== 'path').join('.')
      : '';
    const line = oneLine(field ? `${field}: ${msg}` : msg);
    if (line) lines.push(line);
  }
  if (!lines.length) return null;
  const shown = lines.slice(0, DETAIL_ROWS).join('; ');
  return lines.length > DETAIL_ROWS ? `${shown}; and ${lines.length - DETAIL_ROWS} more` : shown;
}

/** Words that belong in a log: code marks, a protocol's phrases, an exception's or a method's name, a field, an id. */
const TECHNICAL = [
  /^HTTP \d{3}\b/,
  /[{}<>`]|::|=>|\b0x[0-9a-f]+\b/,
  /\b(internal|parse) error\b|\binvalid (request|params)\b|\bunknown (variant|field|method)\b|\bmethod not found\b|\bmissing field\b|\berrno\b/i,
  /\b[A-Za-z]+(Error|Exception)\b|\b[a-z]{2,}[A-Z][a-z]{2,}/,
  /\b[a-z][\w-]*\/[a-zA-Z]\w*|\b[a-z]+_[a-z_]+\b|\b[a-z]+_[0-9a-f]{6,}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-/,
];

/** An app's or the engine's own words for a line in the window, or null when they are not for a person. The folder or file
 *  a reason names stays in it. */
export function reasonForPeople(text: unknown): string | null {
  const line = typeof text === 'string' ? oneLine(text) : null;
  if (!line || STATUS_NAMES.has(line.replace(/\.$/, '').toLowerCase())) return null;
  const words = line.replace(/(^|[\s"'“‘(])(~|[A-Za-z]:)?[\\/]\S*/g, '$1');
  return TECHNICAL.some((mark) => mark.test(words)) ? null : line;
}

/** A reason a row or card shows that the engine wrote itself (a download's `error`): one plain line, or the log line
 *  when it is a traceback or a dump. */
export function plainReason(text: string | null | undefined): string {
  return (typeof text === 'string' ? oneLine(text) : null) ?? 'It didn’t finish';
}

/** The reason the engine gave in a parsed body, if any: `{error}`, then `{detail}`. */
export function reasonFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const { error, detail } = body as { error?: unknown; detail?: unknown };
  if (typeof error === 'string') {
    const line = oneLine(error);
    if (line) return line;
  }
  // FastAPI's own `detail` for a missing route or method is the status's name, not a reason (a route's explicit one is).
  if (typeof detail === 'string') return STATUS_NAMES.has(detail.trim().toLowerCase()) ? null : oneLine(detail);
  if (Array.isArray(detail)) return validationLines(detail);
  return null;
}

/** The plain line for a status when the route gave no reason of its own. */
export function reasonFromStatus(status: number): string {
  return status === 0 ? 'Fire isn’t answering' : 'That didn’t work';
}

/** The one line for a request that failed and said nothing of its own. 401 is the phone door's: the phone was taken off. */
export function answered(status: number): string {
  return status === 401 ? 'This device is no longer paired.' : 'That did not work. Try again.';
}

/** The error, with the request it was in the console for whoever looks into it. */
function failed(label: string, line: string, status: number, reason: string, words = reason): RequestError {
  const details = `${label} (${line}): ${status || 'no answer'}: ${reason}`;
  if (typeof window !== 'undefined') console.warn(details);
  return new RequestError(words, status, reason, details);
}

/** The error for a response that wasn't ok (or whose body said no). Reads the body once; pass `body` if it is read already. */
export async function failedRequest(label: string, line: string, response: Response, body?: unknown): Promise<RequestError> {
  const parsed = body !== undefined ? body : await response.json().catch(() => null);
  const said = reasonFromBody(parsed);
  const plain = reasonFromStatus(response.status);
  return failed(label, line, response.status, said ?? plain, reasonForPeople(said) ?? plain);
}

/** The error for a request that got no answer. An abort the page asked for is not one: callers keep that signal. */
export function unreachedRequest(label: string, line: string, cause: unknown): RequestError {
  const timedOut = !!cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'TimeoutError';
  return failed(label, line, 0, timedOut ? 'Fire didn’t answer' : reasonFromStatus(0));
}

/** The error for an answer the page couldn't read (a 200 that isn't the JSON the route promises). */
export function unreadableAnswer(label: string, line: string, response: Response): RequestError {
  return failed(label, line, response.status, 'That didn’t work');
}

export function isAbort(cause: unknown): boolean {
  return !!cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'AbortError';
}

/** Fetch, and say in words what failed. An abort passes through as it is (the caller's own cancel); a timeout and any
 *  network failure become a RequestError that names `label` and the route. */
export async function engineFetch(label: string, fetcher: Fetch, input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetcher(input, init);
  } catch (cause) {
    if (isAbort(cause)) throw cause;
    throw unreachedRequest(label, requestLine(init?.method, input), cause);
  }
}

/** The JSON of an ok response, or an error that names the request. A body that isn't JSON (or isn't an object when
 *  `object` is set) is the route's fault, not the person's. */
export async function engineJson<T>(label: string, input: string, init: RequestInit | undefined, response: Response): Promise<T> {
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw unreadableAnswer(label, requestLine(init?.method, input), response);
  }
  if (parsed === null || typeof parsed !== 'object') throw unreadableAnswer(label, requestLine(init?.method, input), response);
  return parsed as T;
}

/** The common case in one call: POST/GET, throw in words when not ok, hand back the parsed object. `ok` false in the
 *  body (the `{ok:false, error}` convention) is a failure too. */
export async function engineRequest<T = Record<string, unknown>>(
  label: string,
  fetcher: Fetch,
  input: string,
  init?: RequestInit,
  { needsOk = false }: { needsOk?: boolean } = {},
): Promise<T> {
  const line = requestLine(init?.method, input);
  const response = await engineFetch(label, fetcher, input, init);
  if (!response.ok) throw await failedRequest(label, line, response);
  const body = await engineJson<Record<string, unknown>>(label, input, init, response);
  if (needsOk ? body.ok !== true : body.ok === false) throw await failedRequest(label, line, response, body);
  return body as T;
}
