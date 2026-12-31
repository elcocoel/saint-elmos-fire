import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { readChatVisual, type ChatVisualPage } from '@elmo/orca-client/attachments-api';
import { openLink } from '@elmo/ui/open-link';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import { visualBlocks } from './visual-blocks';
import { browserLink, pagePicture, MAX_HEIGHT, MIN_HEIGHT, visualDocument, visualTheme } from './visual-document';

function VisualFrame({ page, title }: { page: ChatVisualPage; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [picture, setPicture] = useState<{ src: string; title: string } | null>(null);
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const root = document.documentElement;
    const system = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => visualTheme(root, system.matches);
    let port: MessagePort | undefined;
    const refresh = () => port?.postMessage(theme());
    const observer = new MutationObserver(refresh);
    observer.observe(root, { attributes: true, attributeFilter: ['data-constellation-theme', 'data-constellation-mode'] });
    system.addEventListener('change', refresh);

    // Bound viewport-relative growth (e.g. 100vh plus padding) and coalesce animated heights.
    let last = MIN_HEIGHT, step = 0, streak = 0, pending = 0, timer = 0;
    function fit() {
      timer = 0;
      const delta = pending - last;
      if (!delta) return;
      streak = delta > 0 && delta <= 64 && Math.abs(delta - step) <= 1 ? streak + 1 : 0;
      step = delta;
      if (streak >= 10) return;
      frame!.height = String(last = pending);
    }
    const render = () => visualDocument(page.html, theme(), page.isolated);
    // Payload updates can run in a shell which cancels about:srcdoc without firing an error.
    // Only fall back if the sandbox never connected. Keep the title until a page measures itself.
    const fallback = window.setTimeout(() => {
      frame.src = '/api/visual-frame';
      frame.removeAttribute('srcdoc');
    }, 750);
    function connect(event: MessageEvent) {
      if (port || event.source !== frame!.contentWindow || event.origin !== 'null' || !event.ports[0]) return;
      if (event.data === 'fire-chat-visual-frame' && !frame!.hasAttribute('srcdoc')) {
        event.ports[0].postMessage(render());
        event.ports[0].close();
        return;
      }
      if (event.data !== 'fire-chat-visual') return;
      clearTimeout(fallback);
      port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (Number.isFinite(data?.height) && data.height > 0) {
          if (!pending) setReady(true);
          pending = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(data.height)));
          if (!timer) timer = window.setTimeout(fit, 50);
        } else {
          const src = pagePicture(data?.image);
          if (src) setPicture({ src, title: (typeof data.title === 'string' && data.title.trim()) || title });
          const href = browserLink(data?.href);
          if (href) openLink(href);
        }
      };
      refresh();
    }
    window.addEventListener('message', connect);
    frame.srcdoc = render();
    return () => {
      clearTimeout(fallback);
      clearTimeout(timer);
      port?.close();
      observer.disconnect();
      system.removeEventListener('change', refresh);
      window.removeEventListener('message', connect);
    };
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps -- the title only names a picture
  return <div className="relative pb-[var(--rhythm-group)] last:pb-0">
    {!ready && <p>{title}</p>}
    <iframe ref={ref} sandbox="allow-scripts" referrerPolicy="no-referrer" title={title}
      className={ready ? 'block w-full border-0' : 'absolute top-0 invisible w-full border-0'} height={MIN_HEIGHT} />
    <PanZoomImageDialog open={picture !== null} onOpenChange={() => setPicture(null)} src={picture?.src} title={picture?.title ?? title} showTitle />
  </div>;
}

const ChatVisual = memo(function ChatVisual({ chat, file, title }: { chat: string; file: string; title: string }) {
  const [page, setPage] = useState<ChatVisualPage | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readChatVisual(chat, file, controller.signal).then((page) => {
      if (!controller.signal.aborted) setPage(page);
    });
    return () => controller.abort();
  }, [chat, file]);
  return page === null ? <p>{title}</p> : <VisualFrame page={page} title={title} />;
});

/** One message. Its words keep the caller's usual markup and the file belongs to this chat alone. */
export const ChatVisuals = memo(function ChatVisuals({ chat, text, streaming = false, prose }: {
  chat: string | null; text: string; streaming?: boolean; prose: (text: string) => ReactNode;
}) {
  return visualBlocks(text, streaming).map((part, index) => {
    if (typeof part === 'string') return <Fragment key={index}>{prose(part)}</Fragment>;
    return chat && part.file
      ? <ChatVisual key={JSON.stringify([index, chat, part.file])} chat={chat} file={part.file} title={part.title} />
      : <p key={index}>{part.title}</p>;
  });
});
