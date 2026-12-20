// Orca v1.4.316, native-chat-visual-markdown-syntax.ts (MIT, Lovecast Inc.).
// Use its flow grammar to locate top-level lines. Both Fire's markdown replies and its plain
// item comments keep their own prose renderer. Count once per message, even while streaming.
import { fromMarkdown, type Extension } from 'mdast-util-from-markdown';
import type { Construct, State } from 'micromark-util-types';
import {
  NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH, NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE,
  parseNativeChatVisualDirectiveLine, parseNativeChatWebhookDirectiveLine,
  withoutPendingNativeChatVisualDirectiveTail,
} from '@elmo/orca-chat/generated/chat';

type Page = { file: string | null; title: string };
type Block = string | Page;

function directive(line: string): Page | null {
  // A webhook normally holds only a hook id. Fire has no webhook controls or keys.
  if (parseNativeChatWebhookDirectiveLine(line)) {
    return { file: null, title: 'Copy the webhook URL in Orca under the bot’s Webhooks settings.' };
  }
  const visual = parseNativeChatVisualDirectiveLine(line.replace(/^::orca-webhook\{/, '::orca-visual{'));
  return visual && { file: visual.file, title: visual.title ?? visual.file };
}

declare module 'micromark-util-types' {
  interface TokenTypeMap { chatVisual: 'chatVisual' }
}
declare module 'mdast' {
  interface RootContentMap { chatVisual: { type: 'chatVisual'; position?: import('unist').Position } }
}

const flow: Construct = {
  tokenize(effects, ok, nok) {
    let line = '';
    const read: State = (code) => {
      if (code === null || code < -2) { // EOF or line ending
        effects.exit('chatVisual');
        return directive(line) ? ok(code) : nok(code);
      }
      if (line.length >= NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH) return nok(code);
      if (code !== -1) line += code === -2 ? '\t' : String.fromCharCode(code);
      effects.consume(code);
      return read;
    };
    return (code) => {
      effects.enter('chatVisual');
      return read(code);
    };
  },
};
const syntax: Extension = {
  enter: { chatVisual(token) { this.enter({ type: 'chatVisual' }, token); } },
  exit: { chatVisual(token) { this.exit(token); } },
};

export function visualBlocks(text: string, streaming: boolean): Block[] {
  const source = streaming ? withoutPendingNativeChatVisualDirectiveTail(text) : text;
  if (!source.includes('::orca-')) return [source];
  const tree = fromMarkdown(source, {
    extensions: [{ flow: { 58: flow } }], // colon
    mdastExtensions: [syntax],
  });
  const blocks: Block[] = [];
  let start = 0;
  let count = 0;
  for (const node of tree.children) {
    if (node.type !== 'chatVisual') continue;
    const at = node.position!.start.offset!;
    const end = node.position!.end.offset!;
    const page = directive(source.slice(at, end))!;
    const words = source.slice(start, source.lastIndexOf('\n', at) + 1).replace(/\r?\n$/, '');
    if (words.trim()) blocks.push(words);
    blocks.push(++count <= NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE ? page : { ...page, file: null });
    start = end + (source[end] === '\r' ? 2 : 1);
  }
  const rest = source.slice(start);
  if (rest.trim()) blocks.push(rest);
  return blocks;
}
