// Ported from stablyai/orca 1.4.315, its approval card (NativeChatApprovalCard.tsx):
//   what a request says for itself (its description, the reason it needs a yes, the path it needs, a plan's file, the page
//   it asks to open), and its call as Orca shows it: a shell tool's command as the plain line, with the call's other
//   arguments under it; any other tool's detail (a file edit, the web, an MCP server's tool) as the app sent it.
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: read from the journal item itself, which Fire's engine passes on whole. Fire's other apps write their line plain
//   and have none of this. No preview fold: the card's block scrolls instead. A call's arguments are read as "name: value"
//   lines (`argumentLines`), where Orca shows the JSON.
import type { ItemView } from '@elmo/orca-client/companion-api';
import { isCommandToolName, readOrcaToolInput } from './native-chat-tool-run';

export type ApprovalRequest = Readonly<{
  description: string | null;
  reason: string | null;
  /** The path it needs, when nothing else on the card names it. */
  access: string | null;
  /** The command as the plain line; null where the detail is shown as it is. */
  command: string | null;
  /** The shell call's other arguments, as Orca writes them. */
  others: string | null;
  planFile: string | null;
  /** It asks the user to open a page (a sign-in). */
  asksPage: boolean;
  /** That page; null when its address isn't one of the web's (http, https). */
  page: Readonly<{ host: string; href: string }> | null;
  /** An address it asks to open that isn't one of the web's, as it came: shown, and never opened. */
  address: string | null;
}>;

const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A shell tool's call as its command and the rest of it; null for any other tool, and for a detail that isn't one. */
export function shellCall(detail: string | null, toolName: string | null, description: string | null): { command: string; said: string | null; others: string | null } | null {
  if (detail === null || toolName === null || !isCommandToolName(toolName)) return null;
  const { input, truncated } = readOrcaToolInput(detail);
  if (truncated || input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const { command, dangerouslyDisableSandbox, description: said, ...rest } = input as Record<string, unknown>;
  const line = typeof command === 'string' ? command.trim() : '';
  if (!line) return null;
  // What the agent says the command does is the request's own description when it has no other.
  const own = typeof said === 'string' && said !== '' && description === null;
  const repeated = own || (typeof said === 'string' && !!description?.includes(said));
  const others = JSON.stringify({ dangerouslyDisableSandbox, ...(repeated ? {} : { description: said }), ...rest });
  return { command: line, said: own ? said : null, others: others === '{}' ? null : others };
}

const BEFORE_PATH = /[\s'"`(=,[<>|;&@]/;
const AFTER_PATH = /[\s'"`/\\]/;

function namesPath(text: string, path: string): boolean {
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + 1)) {
    const before = text[at - 1];
    const after = text[at + path.length];
    if ((before === undefined || BEFORE_PATH.test(before)) && (after === undefined || AFTER_PATH.test(after))) return true;
  }
  return false;
}

/** What of a long text is in view at once: its first lines. A path named further down still gets its own line. */
function firstLines(text: string): string {
  const head = text.slice(0, 512).split('\n', 4).join('\n');
  return head === text ? text : `${head.trimEnd()}…`;
}

function webPage(url: unknown): { host: string; href: string } | null {
  try {
    const { protocol, host, href } = new URL(String(url));
    return protocol === 'http:' || protocol === 'https:' ? { host, href } : null;
  } catch {
    return null;
  }
}

/** What the card says of a waiting request beside its title, detail and plan; null for a request that isn't here. */
export function approvalRequest(items: readonly ItemView[], requestId: string | undefined): ApprovalRequest | null {
  const body = requestId === undefined ? undefined : items.findLast((entry) => entry.itemId === requestId)?.orca?.body;
  if (!body) return null;
  const description = str(body.description);
  const reason = str(body.decisionReason);
  const detail = str(body.detail);
  const subject = body.subject as { kind?: unknown; text?: unknown; filePath?: unknown; url?: unknown } | undefined;
  const plan = subject?.kind === 'plan';
  const planFile = plan ? str(subject.filePath) : null;
  const call = subject === undefined ? shellCall(detail, str(body.toolName), description) : null;
  const path = str(body.blockedPath);
  const shown = plan ? [str(subject.text), planFile] : call ? [firstLines(call.command), call.others] : [detail && firstLines(detail)];
  const named = path !== null && [description ?? call?.said ?? null, reason, ...shown].some((text) => text !== null
    && [path, JSON.stringify(path).slice(1, -1)].some((form) => namesPath(text, form)));
  const asksPage = subject?.kind === 'url';
  const page = asksPage ? webPage(subject?.url) : null;
  return {
    description: description ?? call?.said ?? null, reason, planFile,
    access: named ? null : path,
    command: call?.command ?? null,
    others: call?.others ?? null,
    asksPage, page,
    address: asksPage && !page ? str(subject?.url) : null,
  };
}

export type ArgumentLine = Readonly<{ name: string; value: unknown; text: string;
  /** A command, a path or an address: drawn in code type. */
  exact: boolean }>;

const EXACT = /(^|[._])(command|cmd|cwd|url|uri|path|paths|file|dir|directory|folder)$/i;
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function lineText(value: unknown): string {
  if (typeof value === 'string') return value || '""';
  if (value === null) return 'none';
  if (Array.isArray(value)) {
    if (!value.length) return 'none';
    if (value.every((item) => typeof item === 'number' || typeof item === 'boolean' || (typeof item === 'string' && item && !item.includes('\n')))) return value.join('\n');
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** Is that the same JSON, whatever its spaces? A name said twice, or a number too long for the page, would read otherwise. */
const sameJson = (raw: string, value: unknown): boolean =>
  (raw.match(/"(?:[^"\\]|\\.)*"|[^\s"]+/g) ?? []).join('') === JSON.stringify(value);

/** A call's arguments (a JSON object) as lines to read, each value whole; null for anything else, which stays as it came. */
export function argumentLines(detail: string): readonly ArgumentLine[] | null {
  let given: unknown;
  try { given = JSON.parse(detail); } catch { return null; }
  if (!isObject(given) || !Object.keys(given).length || !sameJson(detail, given)) return null;
  const lines: ArgumentLine[] = [];
  const read = (value: Record<string, unknown>, before: string) => {
    for (const [key, item] of Object.entries(value)) {
      const name = before + key;
      if (isObject(item) && Object.keys(item).length) read(item, `${name}.`);
      else lines.push({ name, value: item, text: isObject(item) ? 'none' : lineText(item), exact: typeof item !== 'object' ? EXACT.test(name) : EXACT.test(name) && item !== null });
    }
  };
  read(given, '');
  return new Set(lines.map((line) => line.name)).size === lines.length ? lines : null;
}

/** What a drawn diff already shows of the call: the file, and its old and new words. */
const IN_THE_DIFF = new Set(['content', 'contents', 'old_string', 'new_string', 'oldString', 'newString', 'edits', 'patch', 'diff']);
export function shownByDiffs(changes: readonly { path: string; patch: { truncated: boolean } }[]): ((name: string, value: unknown) => boolean) | undefined {
  if (!changes.length || changes.some((change) => change.patch.truncated)) return undefined;
  return (name, value) => IN_THE_DIFF.has(name) || changes.some((change) => change.path === value);
}
