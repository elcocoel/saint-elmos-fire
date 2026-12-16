type Draft = { label: string; host: string; username: string; port: string };
type Endpoint = { host: string; username?: string; port?: string };

function portNumber(text: string) {
  const port = Number(text);
  return /^\d+$/.test(text) && port >= 1 && port <= 65535 ? port : undefined;
}

function decodeUser(value: string) {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

function endpoint(input: string): Endpoint | undefined {
  const text = input.trim();
  if (!text) return;
  if (/^ssh:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (url.hostname) return { host: url.hostname.replace(/^\[|\]$/g, ''), username: decodeUser(url.username), port: url.port || undefined };
    } catch {
      // URL rejects invalid ports. Keep the user's text so they can correct it on blur.
      const parts = /^ssh:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+):([^/?#]*)(?:[/?#]|$)/i.exec(text);
      if (parts && portNumber(parts[2]) === undefined) return { host: parts[1].replace(/^\[|\]$/g, ''), port: parts[2] };
    }
    return;
  }

  const at = text.lastIndexOf('@');
  const username = at > 0 ? text.slice(0, at).trim() : undefined;
  const address = at > 0 ? text.slice(at + 1).trim() : text;
  if (!address) return;
  const bracketed = /^\[([^\]]+)\](.*)$/.exec(address);
  if (bracketed) return { host: bracketed[1], username, port: bracketed[2].startsWith(':') ? bracketed[2].slice(1) : undefined };
  const colon = address.indexOf(':');
  if (colon > 0 && colon === address.lastIndexOf(':')) return { host: address.slice(0, colon), username, port: address.slice(colon + 1) };
  return { host: address, username };
}

function withEndpoint<T extends Draft>(draft: T, parsed: Endpoint): T {
  const port = parsed.port === undefined || !['', '22'].includes(draft.port.trim()) ? draft.port : String(Number(parsed.port));
  return { ...draft, host: parsed.host, username: draft.username.trim() || parsed.username || '', port };
}

export function normalizeSshHostDraft<T extends Draft>(draft: T): T {
  const parsed = endpoint(draft.host);
  if (!parsed || parsed.port !== undefined && portNumber(parsed.port) === undefined) return draft;
  return withEndpoint(draft, parsed);
}

export function inspectSshHostDraft<T extends Draft>(draft: T, configAlias?: string): T | null {
  const parsed = endpoint(draft.host);
  if (parsed?.port !== undefined && portNumber(parsed.port) === undefined) return null;
  const fields = parsed ? withEndpoint(draft, parsed) : { ...draft, host: draft.host.trim(), username: draft.username.trim() };
  const port = Number.parseInt(fields.port, 10);
  if (!fields.host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const label = fields.label.trim() || (fields.username ? `${fields.username}@${fields.host}` : configAlias?.trim() || fields.host);
  return { ...fields, label, port: String(port) };
}
