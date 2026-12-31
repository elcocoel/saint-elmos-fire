// Fire's own: which files an answer hands over. An agent names what it made in its last words (`report.md`, a link to a
// picture); the words already link those paths (../../links), and this reads the same links. The agent's own link hands
// the file over. A document, a picture or a video it only names has a card when this turn made it (`madeIn`), else it
// stays a link. Code needs the agent's link, since a changed file has its row in the turn's changes. A place in a file
// (`report.md:12`) is a reference, and a picture drawn in the words is already seen.
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Nodes, Root } from 'mdast';
import { FILE_ADDRESSES } from '../../../../../file-addresses.ts';
import { nativeChatFileLinkTarget, routeNativeChatHref } from '../../../../shared/native-chat-href-routing.ts';
import { isPicturePath, isVideoPath } from '../../../../shared/native-chat-text-attachment-references.ts';
import type { TurnMade } from '../../../../shared/native-chat-transcript-layout.ts';
import { linkNativeChatFilePaths, type FileLinkExists } from '../../links/native-chat-file-link-tree.ts';
import { visualBlocks } from '../visuals/visual-blocks.ts';

/** More than these stay links in the words. */
export const RESULT_FILES_MAX = 6;

const DOCUMENT = /\.(?:md|mdx|markdown|txt|rtf|pdf|html?|csv|tsv|docx?|odt|pages|pptx?|odp|key|xlsx?|ods|numbers)$/i;
/** Nothing to look for: no link, and no word that ends as a file does. */
const MAY_NAME_A_FILE = /\]\(|\.[a-z0-9]{2,8}\b/i;

export type ResultFile = Readonly<{ path: string; code: boolean; /** The agent wrote the link itself. */ linked: boolean }>;

/** A file's time may be kept in whole seconds. */
const TIME_SLACK_MS = 1000;

/** Did this turn make or change the file: one of its edits names it, or the file was last written while the turn ran
 *  (a command made it; its own words never say what it wrote). */
export function madeIn(turn: TurnMade, edited: readonly string[], file: Readonly<{ path: string; mtimeMs: number | null }>): boolean {
  if (edited.some((path) => samePath(path, file.path))) return true;
  if (file.mtimeMs === null || turn.from === null || turn.to === null) return false;
  return file.mtimeMs >= turn.from - TIME_SLACK_MS && file.mtimeMs <= turn.to + TIME_SLACK_MS;
}

/** An edit may name a file from its folder, the engine always whole. */
export function samePath(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

const reader = unified().use(remarkParse).use(remarkGfm).use(FILE_ADDRESSES).freeze();

/** `exists`: the chat's own answer for a path in the words, as their links ask it; a link the agent wrote needs none. */
export function resultFiles(words: string, exists: FileLinkExists): ResultFile[] {
  if (!MAY_NAME_A_FILE.test(words)) return [];
  const found = new Map<string, ResultFile>();
  const drawn = new Set<string>();
  for (const block of visualBlocks(words, false)) {
    if (typeof block !== 'string') continue;
    const tree = reader.runSync(reader.parse(block)) as Root;
    const linked = new Set<Nodes>();
    const each = (node: Nodes, visit: (node: Nodes) => void) => {
      visit(node);
      if ('children' in node) for (const child of node.children) each(child, visit);
    };
    each(tree, (node) => {
      if (node.type === 'link') linked.add(node);
      if (node.type !== 'image') return;
      const route = routeNativeChatHref(node.url);
      if (route.kind === 'file') drawn.add(route.pathText);
    });
    linkNativeChatFilePaths(tree as never, exists);
    each(tree, (node) => {
      if (node.type !== 'link') return;
      const target = nativeChatFileLinkTarget(node.url);
      // A folder, and a file on another computer (never asked about without a click), have no card.
      if (!target || target.line !== null || /[\\/]$|^[\\/]{2}/.test(target.pathText)) return;
      const code = !DOCUMENT.test(target.pathText) && !isVideoPath(target.pathText) && !isPicturePath(target.pathText);
      const own = linked.has(node) || !!found.get(target.pathText)?.linked;
      if (code && !own) return;
      found.set(target.pathText, { path: target.pathText, code, linked: own });
    });
  }
  return [...found.values()].filter(({ path }) => !drawn.has(path));
}
