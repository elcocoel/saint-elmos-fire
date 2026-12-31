// Files dropped on a terminal, as Orca 1.4.309's desktop does them (terminal-drop-path-writer.ts, image-path-paste.ts,
// shell-path-quoting.ts): each file's path is typed into the terminal, quoted for the shell; an image's path goes in
// as a bracketed paste, which agents' CLIs take as an attached image, as they take a pasted screenshot.
// The page gets no path for a dropped file; the app around it has them: the Mac app reads the drag's file URLs
// (files.droppedPaths), the Windows and Linux app reads each File's (fireShell.pathsForFiles, webUtils.getPathForFile).
// A page with neither (a browser, an older app) gets null, and the terminal says Orca's words why.

type DropShell = {
  capabilities: readonly string[];
  send(message: { type: string }): Promise<unknown>;
  pathsForFiles?: (files: readonly File[]) => string[];
};

/** The paths of the files just dropped, from the app around the page; null when it can't say. */
export async function shellDroppedPaths(files: readonly File[],
  shell = typeof window === 'undefined' ? undefined : (window as { fireShell?: DropShell }).fireShell): Promise<string[] | null> {
  if (!shell || !files.length) return null;
  try {
    if (shell.pathsForFiles) {
      const paths = shell.pathsForFiles(files).filter((path) => typeof path === 'string' && path.length > 0);
      return paths.length === files.length ? paths : null;
    }
    if (!shell.capabilities.includes('files.droppedPaths')) return null;
    const reply = await shell.send({ type: 'files.droppedPaths' }) as { paths?: unknown } | null;
    const paths = Array.isArray(reply?.paths) ? reply.paths.filter((path): path is string => typeof path === 'string' && path.length > 0) : [];
    return paths.length ? paths : null;
  } catch {
    return null;
  }
}

export type DropShellKind = 'posix' | 'windows';

// The extensions Orca's file preview reads as images (shared/file-preview/image-mime-types.ts IMAGE_FILE_EXTENSIONS).
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico']);
// A space is unsafe raw: Codex splits a raw spaced path into several words.
const POSIX_RAW_UNSAFE = /[ "'`$;&|<>(){}[\]*?!#\\]/;
const WINDOWS_RAW_UNSAFE = /[ "'`$;&|<>(){}[\]*?!#^%]/;
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

const isControl = (code: number) => code < 0x20 || code === 0x7f;
const hasControl = (path: string) => [...path].some((ch) => isControl(ch.charCodeAt(0)));

export function isImagePath(path: string): boolean {
  const dot = path.lastIndexOf('.');
  return dot > Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) && IMAGE.has(path.slice(dot).toLowerCase());
}

/** Orca's shellEscapePath: plain paths stay as they are; others are quoted for the shell receiving them. */
export function shellQuotePath(path: string, shell: DropShellKind): string {
  if (shell === 'windows') return /^[a-zA-Z0-9_./@:\\-]+$/.test(path) ? path : `"${path.replace(/"/g, '""')}"`;
  return /^[a-zA-Z0-9_./@:-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

// Never a raw control byte to a PTY: POSIX gets $'…' with escapes, Windows loses them.
function typedPath(path: string, shell: DropShellKind): string {
  if (!hasControl(path)) return shellQuotePath(path, shell);
  if (shell === 'windows') return shellQuotePath([...path].filter((ch) => !isControl(ch.charCodeAt(0))).join(''), 'windows');
  let out = "$'";
  for (const ch of path) {
    const code = ch.charCodeAt(0);
    if (ch === '\\' || ch === "'") out += `\\${ch}`;
    else if (code === 0x09) out += '\\t';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (isControl(code)) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return `${out}'`;
}

const rawImage = (path: string, shell: DropShellKind) => isImagePath(path) && !hasControl(path)
  && !(shell === 'windows' ? WINDOWS_RAW_UNSAFE : POSIX_RAW_UNSAFE).test(path);

// An image's pasted path: raw where safe, else backslash escapes (Claude strips one quote pair only; escapes round-trip
// in Claude, Codex and shells). Null when paste framing would alter it (a control byte): then it is typed, quoted.
function imagePaste(path: string, shell: DropShellKind): string | null {
  if (hasControl(path)) return null;
  if (rawImage(path, shell)) return path;
  return shell === 'windows' ? shellQuotePath(path, 'windows') : path.replace(/[^a-zA-Z0-9_./@:\-\u0080-\uffff]/g, '\\$&');
}

/** What a drop types into the terminal, path by path: each typed and quoted, then a space; an image's as a bracketed
 *  paste, with a space after it unless the next is a raw image too (CLIs tell those apart; shells need the space). */
export function dropText(paths: readonly string[], shell: DropShellKind): string {
  return paths.map((path, index) => {
    const image = isImagePath(path) ? imagePaste(path, shell) : null;
    if (image === null) return `${typedPath(path, shell)} `;
    const next = paths[index + 1];
    const apart = next !== undefined && !(image === path && rawImage(next, shell));
    return `${PASTE_START}${image}${PASTE_END}${apart ? ' ' : ''}`;
  }).join('');
}
