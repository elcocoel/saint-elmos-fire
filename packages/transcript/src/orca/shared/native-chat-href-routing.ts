// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/native-chat-href-routing.ts (routeNativeChatHref, createNativeChatFileHref)
//   src/shared/file-links/file-uri-path.ts (fileUriToFilesystemPath)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: a file: URL's drive path loses the URL's slash as in Orca ("/C:/a" is "C:/a"); Orca's other
// Windows drive and UNC branches are left out; otherwise Orca's routing as it is. A8 uses it for a markdown image's
// source; links use the same routing.

/** What an href in a chat names: a web page, a file (its path as written, and a line), or nothing. */
export type NativeChatHrefRoute =
  | { kind: 'web'; url: string }
  | { kind: 'file'; pathText: string; line: number | null; pathKind?: 'literal' }
  | { kind: 'none' };

const WEB_SCHEME_PATTERN = /^(?:https?|mailto):/i;
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/;
// Why (Orca): `README.md:5` is a file location; the scheme pattern alone reads `README.md:` as a scheme.
const BARE_FILE_LOCATION_PATTERN = /^[^\s:/\\?#]+\.[\p{L}\p{N}_+-]+:\d+(?::\d+)?$/u;
export const NATIVE_CHAT_FILE_HREF_PREFIX = '#orca-native-chat-file=';
const NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX = '#orca-native-chat-file-path=';
const MAX_NATIVE_CHAT_FILE_HREF_DECODES = 4;

/** Location text keeps reply parsing; known tool paths retain every filename character. */
export function createNativeChatFileHref(pathText: string, pathKind: 'location' | 'literal' = 'location'): string {
  const prefix = pathKind === 'literal' ? NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX : NATIVE_CHAT_FILE_HREF_PREFIX;
  return `${prefix}${encodeURIComponent(pathText)}`;
}

function decodeNativeChatFileHref(href: string, prefix = NATIVE_CHAT_FILE_HREF_PREFIX): string | null {
  if (!href.startsWith(prefix)) return null;
  try {
    const decoded = decodeURIComponent(href.slice(prefix.length));
    if (prefix === NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX) return decoded || null;
    return decoded && !decoded.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX) ? decoded : null;
  } catch {
    return null;
  }
}

function parseLineFragment(hash: string): number | null {
  if (!hash) return null;
  let decoded = hash;
  try {
    decoded = decodeURIComponent(hash);
  } catch {}
  const match = /^(?:L|line-?)([1-9]\d*)\b/i.exec(decoded);
  return match ? Number.parseInt(match[1]!, 10) : null;
}

function stripQueryAndHash(value: string): { pathText: string; line: number | null } {
  const hashIndex = value.indexOf('#');
  const queryIndex = value.indexOf('?');
  const suffixIndex = hashIndex === -1 ? queryIndex : queryIndex === -1 ? hashIndex : Math.min(hashIndex, queryIndex);
  const pathText = suffixIndex === -1 ? value : value.slice(0, suffixIndex);
  const hash = hashIndex === -1 ? '' : value.slice(hashIndex + 1, queryIndex > hashIndex ? queryIndex : undefined);
  return { pathText, line: parseLineFragment(hash) };
}

function maybeDecodeHrefPath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A `file:` URL's local path (`file://localhost/…` too), or null. */
export function fileUriToFilesystemPath(url: URL): string | null {
  if (url.protocol !== 'file:') return null;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (url.hostname && url.hostname !== 'localhost') return `//${url.hostname}${decodedPath}`;
  return /^\/[A-Za-z]:\//.test(decodedPath) ? decodedPath.slice(1) : decodedPath;
}

export function routeNativeChatHref(href: string | null | undefined): NativeChatHrefRoute {
  let trimmed = href?.trim();
  if (!trimmed) return { kind: 'none' };
  if (trimmed.startsWith(NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX)) {
    const pathText = decodeNativeChatFileHref(trimmed, NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX);
    return pathText ? { kind: 'file', pathText, line: null, pathKind: 'literal' } : { kind: 'none' };
  }
  let isLiteralFileLocation = false;
  for (let depth = 0; depth < MAX_NATIVE_CHAT_FILE_HREF_DECODES; depth += 1) {
    const encodedFileHref = decodeNativeChatFileHref(trimmed);
    if (!encodedFileHref) break;
    trimmed = encodedFileHref.trim();
    isLiteralFileLocation = true;
  }
  if (!trimmed || trimmed.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX)) return { kind: 'none' };
  // Why (Orca): `#`, `?` and `%XX` are legal filename characters, not URL syntax, in wrapped text.
  if (isLiteralFileLocation) return { kind: 'file', pathText: trimmed, line: null };
  if (trimmed.startsWith('#')) return { kind: 'none' };
  if (WEB_SCHEME_PATTERN.test(trimmed)) return { kind: 'web', url: trimmed };
  if (/^file:/i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return { kind: 'none' };
    }
    const pathText = fileUriToFilesystemPath(url);
    return pathText ? { kind: 'file', pathText, line: parseLineFragment(url.hash.slice(1)) } : { kind: 'none' };
  }
  if (!BARE_FILE_LOCATION_PATTERN.test(trimmed) && SCHEME_PATTERN.test(trimmed)) return { kind: 'none' };
  const { pathText, line } = stripQueryAndHash(trimmed);
  const decodedPathText = maybeDecodeHrefPath(pathText);
  return decodedPathText ? { kind: 'file', pathText: decodedPathText, line } : { kind: 'none' };
}

// ── a file link's place (orca:src/shared/file-links/file-link-location.ts, explicit-file-link-target.ts) ──
// Local links: `app.py:42` and `app.py:42:7` name a place in a file, not part of its name.

export type FileLinkLocation = { pathText: string; line: number | null; column: number | null };

export function parseFileLinkLocation(value: string): FileLinkLocation | null {
  const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(value);
  const pathText = match?.[1];
  if (!pathText) return null;
  const line = match[2] ? Number.parseInt(match[2], 10) : null;
  const column = match[3] ? Number.parseInt(match[3], 10) : null;
  if ((line !== null && line < 1) || (column !== null && column < 1)) return null;
  return { pathText, line, column };
}

/** Where a chat href points in a file: its path as written (absolute, `~/` or relative), and its line and column, or
 *  null for a web link or none. A `#L10` fragment's line counts when the path has none of its own. */
export function nativeChatFileLinkTarget(href: string | null | undefined): FileLinkLocation | null {
  const route = routeNativeChatHref(href);
  if (route.kind !== 'file') return null;
  if (route.pathKind === 'literal') return { pathText: route.pathText, line: null, column: null };
  const parsed = parseFileLinkLocation(route.pathText);
  if (!parsed || /^[\\/]\s/.test(parsed.pathText)) return null;
  return { ...parsed, line: parsed.line ?? route.line };
}
