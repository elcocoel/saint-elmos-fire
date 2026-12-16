// Where each spoken sentence of a reply sits in the reply as drawn, so the playback
// line can light it. A phrase's words come from the engine as the chat's own text (markdown); the reply is drawn by
// MarkdownView. Both are compared by their letters and digits only, in order, so emphasis, list marks, code ticks
// and link targets don't matter; a phrase that can't be found has no range (its segment still plays).

import { webPicture } from '../web-pictures.ts';

const LETTER = /[\p{L}\p{N}]/u;

/**
 * A phrase's letters and digits, lower case; a link's or image's target is not words on the page, and neither is a
 * list item's number or a task's box: the page draws those as the list's own marker and a checkbox (every
 * numbered item's first sentence lit nothing, because its "1" was looked for in the text). A picture is not words either,
 * except one from the web, which the page draws as a link.
 */
export function spokenLetters(text: string): string {
  const visible = text
    .replace(/^\s*(?:[-*+]\s+)?(?:\d{1,9}[.)](?=\s|$)\s*)?(?:\[[ xX]\](?=\s))?/, ' ')
    .replace(/!\[([^\]]*)\]\(\s*<?([^\s)>]*)>?(?:\s+["']([^"']*)["'])?[^)]*\)/g, (_, alt: string, src: string, title?: string) => {
      const web = webPicture(src);
      return web ? alt.trim() || title?.trim() || web.site : ' ';
    })
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/<[^>]+>/g, ' ');
  let out = '';
  for (const char of visible) if (LETTER.test(char)) out += lower(char);
  return out;
}

function lower(char: string): string {
  const low = char.toLowerCase();
  return [...low].length === 1 ? low : char;
}

type Place = { node: Text; at: number; length: number };

/**
 * The drawn range of each phrase in `root`, in order (null where it isn't found). Text inside `skip` elements (the
 * eyebrow, the speech controls, buttons) is not the reply's words.
 */
export function sentenceRanges(root: Element, phrases: readonly string[], skip: (element: Element) => boolean): (Range | null)[] {
  const doc = root.ownerDocument;
  const places: Place[] = [];
  let letters = '';
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      for (let el = node.parentElement; el && el !== root; el = el.parentElement) if (skip(el)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    let at = 0;
    for (const char of node.data) {
      if (LETTER.test(char)) {
        places.push({ node, at, length: char.length });
        letters += lower(char);
      }
      at += char.length;
    }
  }
  let cursor = 0;
  return phrases.map((phrase) => {
    const wanted = spokenLetters(phrase);
    if (!wanted) return null;
    let start = letters.indexOf(wanted, cursor);
    let end = start + wanted.length;
    if (start === -1) {
      // The drawn words may differ a little (math, an entity): anchor on the phrase's opening letters.
      start = letters.indexOf(wanted.slice(0, 24), cursor);
      if (start === -1) return null;
      end = Math.min(letters.length, start + wanted.length);
    }
    cursor = end;
    const first = places[start]!;
    const last = places[end - 1]!;
    const range = doc.createRange();
    range.setStart(first.node, first.at);
    // The sentence's closing marks (". ! ? )") belong to it: carry on to the next space in the same text.
    let close = last.at + last.length;
    while (close < last.node.data.length && !/\s/.test(last.node.data[close]!)) close += 1;
    range.setEnd(last.node, close);
    return range;
  });
}
