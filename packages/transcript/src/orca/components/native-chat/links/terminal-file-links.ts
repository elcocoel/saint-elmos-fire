// Ported from stablyai/orca @ ccd4592 (Orca's reading of paths in text, which its chat links; itself ported from VS Code's
// terminal link detectors, MIT):
//   src/shared/terminal/links/terminal-links.ts (extractTerminalFileLinkReadings, extractTerminalFileLinks)
//   src/shared/terminal/links/terminal-file-link-detection-ranges.ts
//   src/shared/terminal/links/terminal-bare-file-link-detection.ts
//   src/shared/terminal/links/terminal-spaced-path-candidates.ts
//   src/shared/terminal/links/terminal-file-uri-link.ts, terminal-file-url-target.ts
//   src/shared/terminal/links/terminal-markdown-file-links.ts
//   src/shared/file-links/explicit-file-link-target.ts (parseExplicitFileLinkTarget), file-link-location.ts
//     (formatFileLinkLocation)
//   src/shared/longest-non-overlapping-matches.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (a local path in a reply opens the file):
//   macOS paths only (Fire targets the current macOS), as ../../../shared/native-chat-href-routing.ts does: Orca's
//   Windows drive-letter starts (`C:\`) and its Windows-destination check are left out. Path resolution against a cwd
//   (resolveTerminalFileLink, isPathInsideWorktree) stays the engine's (file_links.py). Otherwise Orca's code as it is.
import { fileUriToFilesystemPath, parseFileLinkLocation, routeNativeChatHref, type FileLinkLocation } from '../../../shared/native-chat-href-routing';

export type ParsedTerminalFileLink = {
  pathText: string;
  line: number | null;
  column: number | null;
  startIndex: number;
  endIndex: number;
  displayText: string;
};

// ── file-link-location.ts ───────────────────────────────────────────────────────────────────────────────────────

/** Inverse of `parseFileLinkLocation`: `path`, `path:line`, or `path:line:column`. */
export function formatFileLinkLocation(location: { pathText: string; line: number | null; column?: number | null }): string {
  if (location.line === null) return location.pathText;
  const column = location.column == null ? '' : `:${location.column}`;
  return `${location.pathText}:${location.line}${column}`;
}

// ── explicit-file-link-target.ts ────────────────────────────────────────────────────────────────────────────────

function canKeepTrailingSeparator(pathText: string): boolean {
  // Bare roots are ambiguous link targets; absolute/tilde paths need a real segment to identify directories.
  if (/^[\\/]+$/.test(pathText) || /^~[\\/]$/.test(pathText)) return false;
  return /^(?:~[\\/]|[\\/])/.test(pathText);
}

export function parseExplicitFileLinkTarget(value: string, options: { allowRelativeDirectoryPath?: boolean } = {}): FileLinkLocation | null {
  const parsed = parseFileLinkLocation(value);
  if (!parsed) return null;
  const { pathText, line, column } = parsed;
  const hasLineOrColumn = line !== null || column !== null;
  if (/^[\\/]\s/.test(pathText)) return null;
  if (/[\\/]$/.test(pathText)) {
    const canKeepRelativeDirectory = options.allowRelativeDirectoryPath === true && !hasLineOrColumn;
    if (hasLineOrColumn || (!canKeepRelativeDirectory && !canKeepTrailingSeparator(pathText))) return null;
  }
  return { pathText, line, column };
}

// ── longest-non-overlapping-matches.ts ──────────────────────────────────────────────────────────────────────────

export function preferLongestNonOverlappingMatches<T>(
  matches: readonly T[],
  options: { length: (match: T) => number; overlaps: (left: T, right: T) => boolean; compareStart: (left: T, right: T) => number },
): T[] {
  const selected: T[] = [];
  const byLengthDescending = [...matches].sort((a, b) => options.length(b) - options.length(a) || options.compareStart(a, b));
  for (const match of byLengthDescending) {
    if (!selected.some((existing) => options.overlaps(existing, match))) selected.push(match);
  }
  return selected.sort(options.compareStart);
}

// ── terminal-file-link-detection-ranges.ts ──────────────────────────────────────────────────────────────────────

const LEADING_TRIM_CHARS = new Set(['(', '[', '{', '"', "'"]);
const TRAILING_TRIM_CHARS = new Set([')', ']', '}', '"', "'", ',', ';', '.']);

export const ROOTED_PATH_START_PATTERN = /^(?:~[\\/]|[\\/]|\.{1,2}[\\/])/;

type DetectedTerminalFileLinkRange = { startIndex: number; endIndex: number; text: string };

function hasPathSeparator(text: string): boolean {
  return text.includes('/') || text.includes('\\');
}

function trimTerminalPathBoundaryPunctuation(value: string, startIndex: number): DetectedTerminalFileLinkRange | null {
  let start = 0;
  let end = value.length;
  while (start < end && LEADING_TRIM_CHARS.has(value[start]!)) start += 1;
  while (end > start && TRAILING_TRIM_CHARS.has(value[end - 1]!)) end -= 1;
  if (start >= end) return null;
  return { text: value.slice(start, end), startIndex: startIndex + start, endIndex: startIndex + end };
}

function* detectTerminalFileLinkRanges(lineText: string, regex: RegExp): Generator<DetectedTerminalFileLinkRange> {
  for (const match of lineText.matchAll(regex)) {
    const trimmed = trimTerminalPathBoundaryPunctuation(match[0], match.index ?? 0);
    if (trimmed) yield trimmed;
  }
}

function mergeTerminalFileLinkRanges(ranges: [number, number][]): [number, number][] {
  if (ranges.length <= 1) return ranges;
  const sorted = ranges.slice().sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged: [number, number][] = [];
  for (const range of sorted) {
    const last: [number, number] | undefined = merged[merged.length - 1];
    if (!last || range[0] > last[1]) {
      merged.push([range[0], range[1]]);
      continue;
    }
    last[1] = Math.max(last[1], range[1]);
  }
  return merged;
}

function terminalFileLinkRangesOverlap(range: DetectedTerminalFileLinkRange, claimedRanges: readonly [number, number][]): boolean {
  // Generated lines can contain thousands of file-like tokens; keep overlap lookup logarithmic.
  let low = 0;
  let high = claimedRanges.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (claimedRanges[mid]![0] < range.endIndex) low = mid + 1;
    else high = mid;
  }
  const previous = claimedRanges[low - 1];
  return previous !== undefined && previous[1] > range.startIndex;
}

function toParsedTerminalFileLink(range: DetectedTerminalFileLinkRange): ParsedTerminalFileLink | null {
  const parsed = parseExplicitFileLinkTarget(range.text);
  if (!parsed) return null;
  return { pathText: parsed.pathText, line: parsed.line, column: parsed.column, startIndex: range.startIndex, endIndex: range.endIndex, displayText: range.text };
}

// ── terminal-bare-file-link-detection.ts ────────────────────────────────────────────────────────────────────────

// Match VS Code separators except colon, which belongs to the existing line/column suffix parser.
const WORD_TOKEN_REGEX = /[^\s()[\]{}'",;<>|`]+/g;
const EXTENSIONLESS_FILENAMES = new Set(['Makefile', 'Dockerfile', 'Rakefile', 'Gemfile', 'Procfile', 'LICENSE', 'README', 'CHANGELOG', 'AUTHORS', 'NOTICE', 'CONTRIBUTING']);
const BARE_FILENAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/;
const MAX_BARE_FILENAME_TOKEN_LENGTH = 120;

function looksLikeFilename(token: string): boolean {
  if (token.length < 2 || token.length > 100) return false;
  if (!BARE_FILENAME_PATTERN.test(token)) return false;
  if (/^\d+$/.test(token)) return false;
  if (token.includes('.')) return !/^\.+$/.test(token);
  return EXTENSIONLESS_FILENAMES.has(token);
}

// Reject obvious prose before filesystem probes while retaining common extensionless project filenames.
function detectBareFilenameLinks(lineText: string, claimedRanges: readonly [number, number][]): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = [];
  for (const range of detectTerminalFileLinkRanges(lineText, WORD_TOKEN_REGEX)) {
    if (terminalFileLinkRangesOverlap(range, claimedRanges)) continue;
    // Bound bare-file candidates before parsing; unbroken terminal blobs must not block hover interaction.
    if (range.text.length > MAX_BARE_FILENAME_TOKEN_LENGTH) continue;
    const link = toParsedTerminalFileLink(range);
    if (!link || !looksLikeFilename(link.pathText)) continue;
    links.push(link);
  }
  return links;
}

// ── terminal-spaced-path-candidates.ts ──────────────────────────────────────────────────────────────────────────

// Spaced readings are guesses the host's existence check settles, so no rule predicts where a path ends.
const MAX_SPACED_PATH_WORDS = 10;
// Why: the path regex stops at `#&=!`, which spaced folder names (`C# Projects`) may contain.
const PATH_WORD_CONTINUATION_REGEX = /[^\s()[\]{}'",;<>|`]*/y;
// One single-spaced word; quotes and brackets end a spaced path.
const SPACED_PATH_WORD_REGEX = / ([^\s()[\]{}'",;<>|`]+)/y;
const FILENAME_PATTERN = /\.[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]*(?::\d+)?(?::\d+)?[.,;:!?]*$/u;

/** Rooted: one reading per following word, up to ten; relative: its first filename. `wordEndIndex` ends the path's own word. */
function growSpacedPathRanges(lineText: string, path: DetectedTerminalFileLinkRange, rawEndIndex: number): { ranges: DetectedTerminalFileLinkRange[]; wordEndIndex: number } {
  PATH_WORD_CONTINUATION_REGEX.lastIndex = rawEndIndex;
  const continuation = PATH_WORD_CONTINUATION_REGEX.exec(lineText)?.[0] ?? '';
  const wordEndIndex = rawEndIndex + continuation.length;
  const ranges: DetectedTerminalFileLinkRange[] = [];
  // Why: a trimmed closer (`(src/a.ts) now`) ends the path, a URL is a different link, and
  // a word that continues the path past unsupported punctuation (`/tmp/$draft/a.md`) is never one link.
  if (/[^.]/.test(lineText.slice(path.endIndex, rawEndIndex)) || continuation.includes('://') || hasPathSeparator(continuation)) {
    return { ranges, wordEndIndex };
  }
  // Why: relative paths come in dense lists (`src/a.ts src/b.ts`), so they grow only to their first filename.
  const relative = !ROOTED_PATH_START_PATTERN.test(path.text);
  if (relative && FILENAME_PATTERN.test(path.text + continuation)) return { ranges, wordEndIndex };
  SPACED_PATH_WORD_REGEX.lastIndex = wordEndIndex;
  let match: RegExpExecArray | null;
  for (
    let words = 0;
    words < MAX_SPACED_PATH_WORDS &&
    (match = SPACED_PATH_WORD_REGEX.exec(lineText)) !== null &&
    // Why: `./a.ts ./b.ts` names two paths, and a `scheme://` word starts a URL.
    !ROOTED_PATH_START_PATTERN.test(match[1]!) &&
    !match[1]!.includes('://');
    words += 1
  ) {
    const filename = FILENAME_PATTERN.test(match[1]!);
    if (relative && !filename) continue;
    const range = trimTerminalPathBoundaryPunctuation(lineText.slice(path.startIndex, SPACED_PATH_WORD_REGEX.lastIndex), path.startIndex);
    if (range) ranges.push(range);
    if (relative) break;
  }
  return { ranges, wordEndIndex };
}

// ── terminal-file-url-target.ts, terminal-file-uri-link.ts ──────────────────────────────────────────────────────

function parseFileUrlLineHash(hash: string): { line: number; column: number | null } | null {
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  const match = /^L(\d+)(?:C(\d+))?$/i.exec(trimmed);
  if (!match) return null;
  return { line: Number(match[1]), column: match[2] ? Number(match[2]) : null };
}

function parseFilePathTrailingLineTarget(filePath: string): { filePath: string; line: number | null; column: number | null } | null {
  const match = /^(.*?)(?::(\d+))(?::(\d+))?$/.exec(filePath);
  if (!match || !match[1] || match[1].endsWith('/') || match[1].endsWith('\\')) return null;
  return { filePath: match[1], line: Number(match[2]), column: match[3] ? Number(match[3]) : null };
}

function resolveTerminalFileUrlTarget(parsed: URL): { filePath: string; line: number | null; column: number | null } | null {
  if (parsed.hostname && parsed.hostname !== 'localhost') return null;
  const filePath = fileUriToFilesystemPath(parsed);
  if (!filePath) return null;
  const hashTarget = parseFileUrlLineHash(parsed.hash);
  if (hashTarget) return { filePath, line: hashTarget.line, column: hashTarget.column };
  return parseFilePathTrailingLineTarget(filePath) ?? { filePath, line: null, column: null };
}

const MAX_FILE_URI_LENGTH = 2048;
// Bound file URI candidates before URL parsing/filesystem probes so dumped tokens cannot stall hover.
const FILE_URI_REGEX = /\bfile:\/\/[^\s"`<>|]{1,2049}/gi;
const TRAILING_PROSE_CHARS = new Set(['.', ',', ';', ':', '!', '?', '>', '"', "'", '`']);

function trimTrailingProse(uriText: string): string {
  let parentheses = 0;
  let brackets = 0;
  let braces = 0;
  for (const char of uriText) {
    parentheses += char === ')' ? 1 : char === '(' ? -1 : 0;
    brackets += char === ']' ? 1 : char === '[' ? -1 : 0;
    braces += char === '}' ? 1 : char === '{' ? -1 : 0;
  }
  let end = uriText.length;
  while (end > 0) {
    const char = uriText[end - 1]!;
    if (TRAILING_PROSE_CHARS.has(char)) {
      end -= 1;
      continue;
    }
    // Preserve balanced filename parentheses; trim only unmatched prose closers from standard unescaped file URIs.
    if (char === ')' && parentheses > 0) {
      parentheses -= 1;
      end -= 1;
      continue;
    }
    if (char === ']' && brackets > 0) {
      brackets -= 1;
      end -= 1;
      continue;
    }
    if (char === '}' && braces > 0) {
      braces -= 1;
      end -= 1;
      continue;
    }
    break;
  }
  return uriText.slice(0, end);
}

function toFileUriLink(uriText: string, startIndex: number): ParsedTerminalFileLink | null {
  let url: URL;
  try {
    url = new URL(uriText);
  } catch {
    return null;
  }
  const target = resolveTerminalFileUrlTarget(url);
  if (!target) return null;
  return { pathText: target.filePath, line: target.line, column: target.column, startIndex, endIndex: startIndex + uriText.length, displayText: uriText };
}

function detectTerminalFileUriLinks(lineText: string): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = [];
  for (const match of lineText.matchAll(FILE_URI_REGEX)) {
    const startIndex = match.index ?? 0;
    if (match[0].length > MAX_FILE_URI_LENGTH) continue;
    const trimmed = trimTrailingProse(match[0]);
    if (!trimmed) continue;
    const link = toFileUriLink(trimmed, startIndex);
    if (link) links.push(link);
  }
  return links;
}

// ── terminal-markdown-file-links.ts ─────────────────────────────────────────────────────────────────────────────

const MAX_DESTINATION_LENGTH = 2048;
const ESCAPABLE_PUNCTUATION = /^[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]$/;
const MARKDOWN_ESCAPE = /\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g;
const NON_ESCAPE_BACKSLASH = /\\(?![!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/;

type MarkdownDestination = { start: number; end: number; closingIndex: number };

function skipWhitespace(text: string, index: number, limit: number): number {
  while (index < limit && /\s/.test(text[index]!)) index += 1;
  return index;
}

function findClosingIndex(text: string, index: number, limit: number): number | null {
  const afterWhitespace = skipWhitespace(text, index, limit);
  if (text[afterWhitespace] === ')') return afterWhitespace;
  const quote = text[afterWhitespace];
  if (afterWhitespace === index || (quote !== '"' && quote !== "'" && quote !== '(')) return null;
  const closeQuote = quote === '(' ? ')' : quote;
  let cursor = afterWhitespace + 1;
  while (cursor < limit) {
    if (text[cursor] === '\\' && ESCAPABLE_PUNCTUATION.test(text[cursor + 1] ?? '')) {
      cursor += 2;
      continue;
    }
    if (text[cursor] === closeQuote) {
      const closing = skipWhitespace(text, cursor + 1, limit);
      return text[closing] === ')' ? closing : null;
    }
    cursor += 1;
  }
  return null;
}

function readDestination(text: string, openingIndex: number): MarkdownDestination | null {
  const limit = Math.min(text.length, openingIndex + MAX_DESTINATION_LENGTH + 1);
  let start = skipWhitespace(text, openingIndex + 1, limit);
  const angle = text[start] === '<';
  if (angle) start += 1;
  let depth = 0;
  for (let cursor = start; cursor < limit; cursor += 1) {
    const char = text[cursor]!;
    if (char === '\\' && ESCAPABLE_PUNCTUATION.test(text[cursor + 1] ?? '')) {
      cursor += 1;
      continue;
    }
    if (char === '\n' || char === '\r' || char === '<') return null;
    if (angle ? char === '>' : depth === 0 && (char === ')' || /\s/.test(char))) {
      const closingIndex = findClosingIndex(text, angle ? cursor + 1 : cursor, limit);
      return closingIndex !== null && cursor > start ? { start, end: cursor, closingIndex } : null;
    }
    if (!angle) {
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
    }
  }
  return null;
}

function unescapeMarkdownDestination(destination: string): string {
  if (!destination.includes('/') || NON_ESCAPE_BACKSLASH.test(destination)) return destination;
  return destination.replace(MARKDOWN_ESCAPE, '$1');
}

function toMarkdownFileLink(text: string, destination: MarkdownDestination): ParsedTerminalFileLink | null {
  const displayText = text.slice(destination.start, destination.end);
  const href = unescapeMarkdownDestination(displayText);
  if (/^file:/i.test(href)) {
    const link = detectTerminalFileUriLinks(href).find((candidate) => candidate.startIndex === 0 && candidate.endIndex === href.length);
    return link ? { ...link, startIndex: destination.start, endIndex: destination.end, displayText } : null;
  }
  const route = routeNativeChatHref(href);
  if (route.kind !== 'file') return null;
  const target = parseExplicitFileLinkTarget(route.pathText, { allowRelativeDirectoryPath: true });
  if (!target) return null;
  return { ...target, line: target.line ?? route.line, startIndex: destination.start, endIndex: destination.end, displayText };
}

function detectTerminalMarkdownFileLinks(text: string): { links: ParsedTerminalFileLink[]; remainingText: string } {
  const links: ParsedTerminalFileLink[] = [];
  if (!text.includes('](')) return { links, remainingText: text };
  const openings: number[] = [];
  const parts: string[] = [];
  let unclaimedStart = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\' && ESCAPABLE_PUNCTUATION.test(text[index + 1] ?? '')) {
      index += 1;
      continue;
    }
    if (char === '[') openings.push(index);
    if (char !== ']') continue;
    const opening = openings.pop();
    if (opening === undefined || text[index + 1] !== '(' || /[\\/]/.test(text[opening - 1] ?? '')) continue;
    const destination = readDestination(text, index + 1);
    if (!destination) continue;
    const link = toMarkdownFileLink(text, destination);
    if (link) links.push(link);
    // Keep offsets while preventing path-like labels and syntax from becoming other file targets.
    parts.push(text.slice(unclaimedStart, opening), ' '.repeat(destination.closingIndex + 1 - opening));
    unclaimedStart = destination.closingIndex + 1;
    index = destination.closingIndex;
    openings.length = 0;
  }
  parts.push(text.slice(unclaimedStart));
  return { links, remainingText: parts.join('') };
}

// ── terminal-links.ts ───────────────────────────────────────────────────────────────────────────────────────────

// Match separator paths with optional :line:col; preserve route punctuation (app/(shop)/[id]), Japanese middle dots and
// tildes without swallowing prose.
const LOCAL_PATH_REGEX =
  /(?:~[\\/]|[\\/]|\.{1,2}[\\/]|[\p{L}\p{N}\p{M}._-]+[\\/])[\p{L}\p{N}\p{M}._~\-/%+@\\()[\]\u30FB\uFF65\u301C\uFF5E]*(?::\d+)?(?::\d+)?/gu;
const URI_PREFIX_CHAR_PATTERN = /^[A-Za-z0-9+./:-]$/;

function getImmediateUriPrefix(lineText: string, endIndex: number): string {
  let start = endIndex;
  while (start > 0 && URI_PREFIX_CHAR_PATTERN.test(lineText[start - 1]!)) start -= 1;
  return lineText.slice(start, endIndex);
}

function isInsideUriScheme(lineText: string, range: DetectedTerminalFileLinkRange): boolean {
  const prefix = getImmediateUriPrefix(lineText, range.startIndex);
  // Why: local-path matching can start at the `//host/path` portion of a URL.
  return range.text.includes('://') || (/[A-Za-z][A-Za-z0-9+.-]*:(?:\/\/)?$/.test(prefix) && (prefix.endsWith('://') || range.text.startsWith('//')));
}

/** Separator paths plus their spaced extensions, ported from VS Code TerminalLocalLinkDetector. */
function detectLocalPathLinks(lineText: string): { paths: ParsedTerminalFileLink[]; spacedPaths: ParsedTerminalFileLink[] } {
  const paths: ParsedTerminalFileLink[] = [];
  const spacedPaths: ParsedTerminalFileLink[] = [];
  if (!hasPathSeparator(lineText)) return { paths, spacedPaths };
  let grownWordEndIndex = 0;
  for (const match of lineText.matchAll(LOCAL_PATH_REGEX)) {
    const rawStart = match.index ?? 0;
    const range = trimTerminalPathBoundaryPunctuation(match[0], rawStart);
    if (!range || !hasPathSeparator(range.text) || isInsideUriScheme(lineText, range)) continue;
    const link = toParsedTerminalFileLink(range);
    if (link) paths.push(link);
    // Why: a path inside an earlier path's word (`a!b/c`) shares its growth; regrowing would rescan the word.
    if (rawStart < grownWordEndIndex) continue;
    const grown = growSpacedPathRanges(lineText, range, rawStart + match[0].length);
    grownWordEndIndex = grown.wordEndIndex;
    for (const spacedRange of grown.ranges) {
      const spacedLink = toParsedTerminalFileLink(spacedRange);
      if (spacedLink) spacedPaths.push(spacedLink);
    }
  }
  return { paths, spacedPaths };
}

export type TerminalFileLinkReadings = {
  /** Paths as written: markdown destinations, file URIs, unspaced paths, bare filenames. */
  links: ParsedTerminalFileLink[];
  /** A path continued across the following words; act on one only after the host finds it exists. */
  guesses: ParsedTerminalFileLink[];
};

function byStart(a: ParsedTerminalFileLink, b: ParsedTerminalFileLink): number {
  return a.startIndex - b.startIndex || b.endIndex - a.endIndex;
}

export function extractTerminalFileLinkReadings(lineText: string): TerminalFileLinkReadings {
  const markdown = detectTerminalMarkdownFileLinks(lineText);
  const uriLinks = detectTerminalFileUriLinks(markdown.remainingText);
  const { paths, spacedPaths } = detectLocalPathLinks(markdown.remainingText);
  const claimingLinks = [...markdown.links, ...uriLinks, ...paths];
  const claimed = mergeTerminalFileLinkRanges(claimingLinks.map(({ startIndex, endIndex }): [number, number] => [startIndex, endIndex]));
  return {
    links: [...claimingLinks, ...detectBareFilenameLinks(markdown.remainingText, claimed)].sort(byStart),
    guesses: spacedPaths,
  };
}

export function extractTerminalFileLinks(lineText: string): ParsedTerminalFileLink[] {
  return extractTerminalFileLinkReadings(lineText).links;
}
