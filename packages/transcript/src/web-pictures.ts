// Fire's own: Fire never loads a picture from the web in a chat. An agent that was tricked by something it read can
// write a picture whose address carries words of the chat; loading it would send them. So a web picture is an ordinary
// link: its words are the picture's own title, or its site's name when it has none; inside a link, that link's words.
// Pictures on this machine (attachments, file paths, data and blob addresses, this machine's own web addresses) draw as
// before. A file on another computer (`//host/…`, `\\host\…`) is on the network, so it is a link too.
import type { MarkdownViewHost } from '@/shared/transcript-widgets/MarkdownView';
import { FILE_ADDRESSES } from './file-addresses.ts';
import { routeNativeChatHref } from './orca/shared/native-chat-href-routing.ts';

const LOOPBACK = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
const WEB_ADDRESS = /^(?:https?:|[\\/]{2})/i;

/** A picture another computer would be asked for: that computer's name, and the picture's address as a link. */
export type WebPicture = Readonly<{ site: string; href: string; share: boolean }>;

/** What a picture's source is when it isn't on this machine; null when it is. */
export function webPicture(source: string | null | undefined, page: string | undefined = globalThis.location?.href): WebPicture | null {
  const src = source?.trim();
  if (!src) return null;
  if (WEB_ADDRESS.test(src)) {
    try {
      const at = new URL(page ?? 'http://localhost/');
      // As the browser reads it: `http:x` and `//host` take what they leave out from the page.
      const { hostname, href } = new URL(src, /^https?:$/.test(at.protocol) ? at : 'http://localhost/');
      return LOOPBACK.test(hostname) || hostname === at.hostname ? null : { site: hostname, href, share: false };
    } catch {
      return { site: src, href: src, share: false }; // an address nobody can read is never asked for
    }
  }
  const route = routeNativeChatHref(src);
  const share = route.kind === 'file' ? /^[\\/]{2}([^\\/]*)/.exec(route.pathText) : null;
  return share ? { site: share[1] || share[0], href: src, share: true } : null;
}

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/** The rehype step: each web picture becomes a link, drawn by whatever draws the message's other links. `shares`: files
 *  on another computer too, where the message's links can carry one. */
export function webPictureLinks({ shares = true }: { shares?: boolean } = {}) {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const walk = (node: HastNode, inLink: boolean) => node.children?.forEach((child, index) => {
    const picture = child.tagName === 'img' ? webPicture(text(child.properties?.src)) : null;
    if (!picture || (picture.share && !shares)) {
      walk(child, inLink || child.tagName === 'a');
      return;
    }
    const words: HastNode = { type: 'text', value: text(child.properties?.alt) || text(child.properties?.title) || picture.site };
    node.children![index] = inLink ? words : { type: 'element', tagName: 'a', properties: { href: picture.href }, children: [words] };
  });
  return (tree: HastNode) => walk(tree, false);
}

/** For a message drawn outside the transcript (a closed chat's preview): Fire's plain markdown, its web pictures links.
 *  Its links and pictures drop a `file:` address, so a file on another computer is never asked for there. */
export const WEB_PICTURE_HOST: MarkdownViewHost = Object.freeze({ remarkPlugins: FILE_ADDRESSES, rehypePlugins: [[webPictureLinks, { shares: false }]] });
