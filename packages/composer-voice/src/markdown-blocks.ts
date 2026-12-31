// Fire host file (performance fix 1): a growing message's Markdown in blocks, Orca's way. Ported from Orca
// 1.4.301's renderer (CommentMarkdown: the block split `xo` with its helpers `vo`, `bo` and the state kept by `Eo`).
//
// A growing message is split into its top-level blocks. When its text grows, only the last two blocks are parsed
// again (the last one can join the one before it: a list item, a table row); every block before them is kept as it
// was, so its drawing is reused. A message with a link reference or footnote definition stays whole: a definition can
// change any block before it. Each block's text runs from the start of its first line to the next block's, so the
// blocks together are the message, character for character.
//
// Left out, as Fire has no counterpart: Orca's chat math literals, word fades and line numbers, and handing the split's
// parsed tree to the block's renderer (Orca does that only when no host adds remark plugins; every reply in Fire's
// transcript has the path-link plugin). Raw HTML: Fire draws every HTML node as its text, so HTML does not keep a
// message whole (Orca's `rendersAsText`).
//
// The split is a plain value ({ source, blocks, whole }), so a later cache can keep it per message across chat
// switches and hand it back as `previous`.
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Nodes, Root } from 'mdast';
import type { Construct, State, Tokenizer } from 'micromark-util-types';

export type MarkdownBlock = Readonly<{ start: number; text: string }>;
export type MarkdownSplit = Readonly<{ source: string; blocks: readonly MarkdownBlock[]; whole: boolean }>;

const isBreak = (code: number | null) => code !== null && code < -2;
const isSpace = (code: number | null) => code !== null && (code < 0 || code === 32);

/** Reads ahead from a `$`: does it open a formula? By the usual rule (Pandoc's): no space after it, and the `$` that
 *  closes it has no space before it and no digit after it. */
const opensFormula: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    let markers = 0;
    let before: number | null = null;
    const open: State = (code) => {
      if (code === 36) {
        markers += 1;
        effects.consume(code);
        return open;
      }
      if (markers > 1) return done(code); // $$…$$ is always a formula
      if (code === null || isSpace(code)) return nok(code);
      return inside(code);
    };
    const inside: State = (code) => {
      if (code === null) return nok(code);
      if (code === 36) {
        markers = 0;
        return close(code);
      }
      before = code;
      if (isBreak(code)) {
        effects.exit('data');
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        effects.enter('data');
      } else {
        effects.consume(code);
      }
      return inside;
    };
    const close: State = (code) => {
      if (code === 36) {
        markers += 1;
        effects.consume(code);
        return close;
      }
      if (markers > 1) {
        before = 36;
        return inside(code);
      }
      return isSpace(before) || (code !== null && code >= 48 && code <= 57) ? nok(code) : done(code);
    };
    const done: State = (code) => {
      effects.exit('data');
      return ok(code);
    };
    return (code) => {
      effects.enter('data');
      return open(code);
    };
  },
};

/** After remark-math: a `$` that opens no formula stays a character, so `echo $a; echo $b` is what was written. */
export function dollarsAreText(this: { data(): unknown }): void {
  const { micromarkExtensions = [] } = this.data() as { micromarkExtensions?: { text?: Record<number, Construct> }[] };
  for (const { text } of micromarkExtensions) {
    const math = text?.[36];
    if (math?.name !== 'mathText') continue;
    const tokenize: Tokenizer = function (effects, ok, nok) {
      return effects.check(opensFormula, math.tokenize.call(this, effects, ok, nok), nok);
    };
    text![36] = { ...math, tokenize };
  }
}

/** The block syntax MarkdownView draws with (remark-parse, GFM, math); its other plugins only transform the tree. */
const blockParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(dollarsAreText).freeze();
export const parseBlocks = (text: string): Root => blockParser.parse(text);

/** How many blocks are parsed again when the text grows (Orca's `mo`). */
const REPARSED = 2;

/** One block: the whole message (Orca's `bo`). */
export function wholeMarkdown(source: string): MarkdownSplit {
  return { source, blocks: [{ start: 0, text: source }], whole: true };
}

/** Where a block's text starts: the start of its first line when only spaces or tabs come before it there, so an
 *  indented block keeps its indent (an indented fence's code, an indented list item's code) and is parsed alone as it
 *  is in the whole message. Orca cuts at the block's first character. */
function lineStart(text: string, offset: number): number {
  if (offset === 0) return 0;
  const from = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*$/.test(text.slice(from, offset)) ? from : offset;
}

/** A definition reaches the blocks before it, so its message is drawn whole (Orca's `vo`; Fire draws HTML as text). */
function keepsWhole(node: Nodes): boolean {
  if (node.type === 'definition' || node.type === 'footnoteDefinition') return true;
  return 'children' in node && (node.children as Nodes[]).some(keepsWhole);
}

/**
 * The blocks of `source`, reusing `previous` (the split of an earlier text) when `source` grew from it: the blocks
 * before the last two are kept as they were (the same objects), and the rest is parsed again (Orca's `xo`).
 */
export function splitMarkdown(source: string, previous: MarkdownSplit | null, parse: (text: string) => Root = parseBlocks): MarkdownSplit {
  const grown = previous !== null && source.startsWith(previous.source);
  if (grown && previous.whole) return wholeMarkdown(source);
  const kept = grown ? previous.blocks.slice(0, -REPARSED) : [];
  const base = grown ? previous.blocks.at(-REPARSED)?.start ?? 0 : 0;
  const tail = base > 0 ? source.slice(base) : source;
  const tree = parse(tail);
  if (keepsWhole(tree)) return wholeMarkdown(source);
  const offsets = tree.children.map((node) => lineStart(tail, node.position?.start.offset ?? 0));
  offsets[0] = 0;
  const fresh = offsets.map((offset, index): MarkdownBlock => {
    const block = { start: base + offset, text: tail.slice(offset, offsets[index + 1]) };
    const before = grown ? previous.blocks[kept.length + index] : undefined;
    return before && before.start === block.start && before.text === block.text ? before : block;
  });
  return { source, blocks: [...kept, ...fresh], whole: false };
}
