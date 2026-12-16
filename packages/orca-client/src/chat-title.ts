import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';

type TitleNode = { type: string; value?: string; alt?: string | null; children?: readonly TitleNode[] };

function words(node: TitleNode): string {
  if (node.type === 'html') return node.value?.replace(/<[^>]*>/g, '') ?? '';
  if (node.type === 'break') return ' ';
  if (node.value !== undefined) return node.value;
  if (node.alt) return node.alt;
  const block = ['root', 'blockquote', 'list', 'listItem'].includes(node.type);
  return node.children?.map(words).join(block ? ' ' : '') ?? '';
}

function parsedTitle(value: string): string {
  const tree = fromMarkdown(value, {
    extensions: [gfmStrikethrough()],
    mdastExtensions: [gfmStrikethroughFromMarkdown()],
  });
  return words(tree).replace(/\s+/g, ' ').trim() || value;
}

// Every title is parsed once per text: the panel asks again for every chat whenever its tree
// changes. The oldest go first past the limit.
const TITLE_LIMIT = 2000;
const titles = new Map<string, string>();

/** The title label is plain text. Keep the saved source for the rename field. */
export function chatTitleText(value: string): string {
  const kept = titles.get(value);
  if (kept !== undefined) return kept;
  const text = parsedTitle(value);
  if (titles.size >= TITLE_LIMIT) titles.delete(titles.keys().next().value!);
  titles.set(value, text);
  return text;
}
