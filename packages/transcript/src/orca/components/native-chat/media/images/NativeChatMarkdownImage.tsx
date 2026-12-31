// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/media/images/NativeChatMarkdownImage.tsx (the markdown image)
//   src/renderer/src/components/sidebar/MarkdownImageLightbox.tsx (ExpandableMarkdownImage: the trigger and its viewer)
//   src/renderer/src/components/native-chat/markdown/NativeChatMarkdown.tsx (createNativeChatImageExtension: the
//     chat's markdown draws its images this way, on every surface of the document variant)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The same image: inline in the words, at most 384 px tall and the text's width, its whole picture shown
//      (contain) with rounded corners and a hairline outline; a button labelled "View image: <title>" whose click
//      opens Orca's viewer (PanZoomImageDialog, @elmo/ui) with the title in its corner and "Preview unavailable"
//      when the image can't be drawn. Loaded only near the view (Orca's shared observer); once drawn, leaving the
//      view keeps its footprint, so scrolling never reflows the reply. A failed image shows its title as text.
//   2. Its bytes: a web, data or blob URL as it is; a local path (absolute, `file:`, relative to the chat's workspace
//      or under `~/`, as Orca's href routing reads it) through the engine's image route for this chat, which serves
//      only what the chat's words name and resolves a relative one against the chat's workspace, as Orca does
//      (`localImageSrc`), in place of Orca's local-image lease and blob cache.
//   3. Reaches Fire's MarkdownView through its host hook (MarkdownViewHostContext: an `img` component and a URL rule
//      that keeps `file:` image sources, which Orca's remarkNativeChatFileDestinations rewrites before its sanitizer
//      drops them). The hook's value is one constant, so an image never remounts when the host re-renders; the chat
//      it reads from comes from Orca's owner context (native-chat-markdown-image-owner.tsx, here a plain context
//      with the engine's source and the host's notice). Not carried: the viewer's "File actions" menu, ⌘/⇧-click
//      opening the file (a modified click still leaves the viewer closed, as in Orca), a middle-click on a linked
//      image, Orca's chat context menu ("Copy image"), GitHub and Jira attachment images.
//   4. Fire's tokens (fm-md-image-* in ../../../../native-chat-media.css); lucide and i18n out.
//   5. The same host also carries Orca's links (../../links/NativeChatMarkdownLink.tsx): a link to a
//      local file never navigates the page, and its click is Orca's. The URL rule keeps a `file:` link too.
//   6. (bot item links) The URL rule keeps an agent's `item:<n>` link target too, which Orca turns into its
//      item link before its sanitizer (native-chat-markdown-item-links.tsx): the link opens the item, see
//      NativeChatMarkdownLink.tsx. Any other scheme the default rule drops, as Orca's does.
//   7. A picture from the web is a link, never loaded (Orca loads it): ../../../../../web-pictures.ts. The web URLs
//      that still come here are this machine's own.
//   8. A file's address with a space in it, or a Windows path, is read as Orca reads it (../../../../../file-addresses.ts);
//      the URL rule keeps a Windows drive's path (`C:\…`), which the default rule takes for a scheme.
//   9. A picture's mark on a video (`![…](clip.mp4)`) is a video: Fire's player (@elmo/files' MediaViewer, the file
//      tab's), at the size a picture has, asked for only near the view; one that can't play is its name, a link to it.
'use client';

import { createContext, useContext, useEffect, useRef, useState, type CSSProperties } from 'react';
import { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown';
import type { MarkdownViewHost } from '@/shared/transcript-widgets/MarkdownView';
import MediaViewer from '@elmo/files/orca/components/editor/MediaViewer';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import { isWindowsDrivePath, routeNativeChatHref } from '../../../../shared/native-chat-href-routing';
import { isVideoPath } from '../../../../shared/native-chat-text-attachment-references';
import { observeTranscriptVisibility } from './native-chat-image-visibility';
import { NativeChatMarkdownLink } from '../../links/NativeChatMarkdownLink';
import { botItemReferenceNumber } from '../../../../../item-link-context';
import { FILE_ADDRESSES } from '../../../../../file-addresses';
import { webPictureLinks } from '../../../../../web-pictures';
import '../../../../native-chat-media.css';

/** The engine's URL for a local image path this chat's words name (absolute, relative or `~/`), or null. */
export type LocalImageSrcOf = (path: string) => string | null;

/** The chat a transcript's markdown images belong to (Orca's NativeChatMarkdownImageOwnerContext). Without one, a
 *  local image shows only its title, as Orca's does without a runtime. */
export type NativeChatMarkdownImageOwner = Readonly<{ localImageSrc: LocalImageSrcOf | null; localVideoSrc?: LocalImageSrcOf | null; onNotice?: (text: string) => void }>;
export const NativeChatMarkdownImageOwnerContext = createContext<NativeChatMarkdownImageOwner | null>(null);

type MarkdownImageProps = {
  src?: string;
  alt?: string;
  localImageSrc: LocalImageSrcOf | null;
  onNotice?: (text: string) => void;
};

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
}

export function NativeChatMarkdownImage(props: MarkdownImageProps): React.JSX.Element | null {
  if (!props.src) {
    return props.alt ? <span>{props.alt}</span> : null;
  }
  const src =
    props.src.startsWith('//') && typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)
      ? `${window.location.protocol}${props.src}`
      : props.src;
  // A new source is a new image: its load, failure and footprint start over.
  return <NativeChatMarkdownImagePreview key={src} {...props} src={src} />;
}

function NativeChatMarkdownImagePreview({
  src,
  alt,
  localImageSrc,
  onNotice,
}: MarkdownImageProps & { src: string }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState(false);
  const [footprint, setFootprint] = useState<{ width: number; aspectRatio: string }>();
  const [loadedImageSrc, setLoadedImageSrc] = useState<string>();
  const [failedSrc, setFailedSrc] = useState<string>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const route = routeNativeChatHref(src);
  const external = /^(?:https?|data|blob):/i.test(src);
  const target = !external && route.kind === 'file' ? route.pathText : null;
  const leaseActive = near || open;
  const localSrc = target !== null && localImageSrc ? localImageSrc(target) ?? undefined : undefined;

  useEffect(() => {
    const element = triggerRef.current;
    if (!element) return;
    return observeTranscriptVisibility(element, (nextNear) => {
      if (nextNear) {
        setFailedSrc(undefined); // one that failed is asked for again when it comes back into view
      } else {
        const { width, height } = element.getBoundingClientRect();
        if (width > 0 && height > 0) setFootprint({ width, aspectRatio: `${width} / ${height}` });
      }
      setNear(nextNear);
    });
  }, []);

  const imageSrc = external ? src : leaseActive ? localSrc : undefined;
  const displaySrc = imageSrc === failedSrc ? undefined : imageSrc;
  const title = alt?.trim() || (target ? basename(target) : '') || 'Image';
  const triggerStyle: CSSProperties | undefined = displaySrc && displaySrc === loadedImageSrc ? undefined : footprint;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        style={triggerStyle}
        className="fm-md-image"
        aria-label={`View image: ${title}`}
        onClick={(event) => {
          event.stopPropagation();
          event.preventDefault();
          // Orca: a modified click is the file link's (Open, Open with the default app).
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          setOpen(true);
        }}
      >
        {displaySrc ? (
          <img
            src={displaySrc}
            alt={alt ?? ''}
            className="fm-md-image-img fm-shown"
            onError={() => setFailedSrc(imageSrc)}
            onLoad={() => {
              const bounds = triggerRef.current?.getBoundingClientRect();
              if (bounds && bounds.width > 0 && bounds.height > 0) {
                setFootprint({ width: bounds.width, aspectRatio: `${bounds.width} / ${bounds.height}` });
              }
              setLoadedImageSrc(displaySrc);
            }}
          />
        ) : (
          <span className="fm-md-image-label">{title}</span>
        )}
      </button>
      <PanZoomImageDialog
        open={open}
        onOpenChange={setOpen}
        src={displaySrc}
        title={title}
        showTitle
        fallback={
          <span role="status" className="fm-md-image-label">
            Preview unavailable
          </span>
        }
        onNotice={onNotice}
      />
    </>
  );
}

/** Keep a `file:` or Windows drive's image source or link (react-markdown's default rule drops them: Orca rewrites them
 *  before its sanitizer, native-chat-markdown-file-destinations.ts), and an `item:<n>` link (Orca's item link); everything else as
 *  react-markdown's. */
export const nativeChatMarkdownUrlTransform: UrlTransform = (url, key, node) =>
  (((key === 'src' && node.tagName === 'img') || (key === 'href' && node.tagName === 'a'))
      && (/^file:/i.test(url.trim()) || isWindowsDrivePath(url.trim())))
    || (key === 'href' && node.tagName === 'a' && botItemReferenceNumber(url) !== null)
    ? url
    : defaultUrlTransform(url);

/** The engine's address for a video's bytes, or the video's own on this machine's web; null when it isn't a video. */
function videoSource(src: string, localVideoSrc: LocalImageSrcOf | null | undefined): string | null {
  if (/^https?:/i.test(src)) return isVideoPath(src.replace(/[?#].*$/, '')) ? src : null;
  const route = routeNativeChatHref(src);
  return route.kind === 'file' && isVideoPath(route.pathText) ? localVideoSrc?.(route.pathText) ?? null : null;
}

function NativeChatMarkdownVideo({ src, href, name }: { src: string; href: string; name: string }): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return; // once drawn it stays, so scrolling away never stops it
    return observeTranscriptVisibility(ref.current, setNear);
  }, [near]);
  const words = <NativeChatMarkdownLink href={href}>{name}</NativeChatMarkdownLink>;
  return (
    <span ref={ref} className="fm-md-video">
      {/* A moment in, or WebKit draws nothing until it plays (as VideoPreview in ResultFiles). */}
      {near ? <MediaViewer key={src} src={src.includes('#') ? src : `${src}#t=0.001`} audio={false} name={name} playbackKey={src} unplayable={words} /> : words}
    </span>
  );
}

function NativeChatOwnedMarkdownImage({ src, alt }: { src?: unknown; alt?: string }): React.JSX.Element | null {
  const owner = useContext(NativeChatMarkdownImageOwnerContext);
  const video = typeof src === 'string' ? videoSource(src, owner?.localVideoSrc) : null;
  if (video) return <NativeChatMarkdownVideo src={video} href={src as string} name={alt?.trim() || basename((src as string).replace(/[?#].*$/, ''))} />;
  return (
    <NativeChatMarkdownImage
      src={typeof src === 'string' ? src : undefined}
      alt={alt}
      localImageSrc={owner?.localImageSrc ?? null}
      onNotice={owner?.onNotice}
    />
  );
}

const MARKDOWN_IMAGE_COMPONENTS: Components = { img: NativeChatOwnedMarkdownImage, a: NativeChatMarkdownLink };

/** The transcript's markdown host, as Fire's MarkdownView takes it (its hook): Orca's images, a web picture as a link, and
 *  Orca's links. One constant, so nothing in the markdown remounts when the pane re-renders. */
export const NATIVE_CHAT_MARKDOWN_IMAGE_HOST: MarkdownViewHost = Object.freeze({
  components: MARKDOWN_IMAGE_COMPONENTS,
  remarkPlugins: FILE_ADDRESSES,
  rehypePlugins: [webPictureLinks],
  urlTransform: nativeChatMarkdownUrlTransform,
});
