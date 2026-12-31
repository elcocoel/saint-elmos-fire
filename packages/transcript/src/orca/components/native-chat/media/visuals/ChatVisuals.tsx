import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { askChatAppPage, readChatAppPage, readChatVisual, type ChatAppPage as AppPage, type ChatVisualPage } from '@elmo/orca-client/attachments-api';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { openLink } from '@elmo/ui/open-link';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import type { OrcaCallPage } from '../../../../shared/native-chat-tool-run';
import '../../../../native-chat-media.css';
import { appPageVariables, createAppPageHost } from './app-page-host';
import { visualBlocks } from './visual-blocks';
import { browserLink, pagePicture, MAX_HEIGHT, MIN_HEIGHT, visualDocument, visualTheme, type PageReaches } from './visual-document';

/** How long a press in a page counts as the user asking for what the page does next. */
const PRESS_MS = 5_000;
/** Messages of a page that wait for word that its document is still there. */
const MAX_WAITING = 256;

type Question = Readonly<{ question: string; preview: string; label: string; settle: (yes: boolean) => void }>;
type AppFrame = Readonly<{ chat: string; id: string; page: AppPage; ask: (question: Omit<Question, 'settle'>, signal: AbortSignal) => Promise<boolean> }>;

/** What an app's own page may do from its frame: its server's tools and resources, a link, a message. Each of the last two
 *  only on the user's own press in it, and a message or a tool nobody else asks about only once they said yes. */
function appHost(frame: HTMLIFrameElement, { chat, id, page, ask }: AppFrame, port: MessagePort, theme: () => ReturnType<typeof visualTheme>,
  onHeight: (height: number) => void) {
  const server = page.server ?? '';
  const gone = new AbortController();
  const declined = new Map<string, number>();
  const waiting = new Map<number, unknown>();
  let next = 0, pressed = -Infinity;
  const byPress = () => { if (performance.now() - pressed > PRESS_MS) throw new Error('Only from a press in the page.'); };
  const host = createAppPageHost({
    post: (message) => port.postMessage({ message, origin: location.origin, scheme: theme().scheme }),
    context: () => { const { scheme, values } = theme(); return { theme: scheme, styles: { variables: appPageVariables(values) } }; },
    csp: page.csp,
    call: { input: page.input, result: page.result },
    callTool: async (name, args, signal) => {
      const call = (confirmed: boolean) => askChatAppPage(chat, { id, server, call: { name, arguments: args, confirmed } });
      const first = await call(false);
      if (!first.confirm) return first.value;
      // After a no, the page asks again only when the user presses something in it.
      if ((declined.get(name) ?? -Infinity) >= pressed) throw new Error('Declined by the user.');
      const { question, detail, label } = first.confirm;
      if (!await ask({ question, preview: detail, label }, AbortSignal.any([signal, gone.signal]))) {
        declined.set(name, performance.now());
        throw new Error('Declined by the user.');
      }
      return (await call(true)).value;
    },
    readResource: async (uri) => (await askChatAppPage(chat, { id, server, read: uri })).value,
    openLink: (url) => {
      const href = browserLink(url);
      if (!href) throw new Error('Only http(s) links can be opened.');
      byPress();
      openLink(href);
    },
    sendMessage: async (text) => {
      byPress();
      if (!await ask({ question: 'Send?', preview: text, label: 'Send' }, gone.signal)) throw new Error('Declined by the user.');
      await askChatAppPage(chat, { id, server, say: text });
    },
    onHeight,
  });
  // The page posts to this window; its document answers for each message on the port only it was given.
  const receive = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.ports.length || waiting.size >= MAX_WAITING) return;
    waiting.set(next, event.data);
    port.postMessage({ alive: next++ });
  };
  window.addEventListener('message', receive);
  return {
    refresh: () => { frame.style.colorScheme = theme().scheme; host.refresh(); port.postMessage({ scheme: theme().scheme }); },
    heard: (data: { alive?: unknown; pressed?: unknown }) => {
      if (data.pressed === true) pressed = performance.now();
      if (typeof data.alive !== 'number' || !waiting.has(data.alive)) return;
      const message = waiting.get(data.alive);
      waiting.delete(data.alive);
      host.receive(message);
    },
    dispose: () => {
      gone.abort();
      host.dispose();
      window.removeEventListener('message', receive);
    },
  };
}

function VisualFrame({ page, title, app }: { page: ChatVisualPage; title: string; app?: AppFrame }) {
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
    let host: ReturnType<typeof appHost> | undefined;
    const refresh = () => host ? host.refresh() : port?.postMessage(theme());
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
    function resize(height: number) {
      if (!pending) setReady(true);
      pending = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(height)));
      if (!timer) timer = window.setTimeout(fit, 50);
    }
    let itself = false; // the page says its own height: that one counts
    const render = () => visualDocument(page.html, theme(), page.isolated, app && ((app.page.csp ?? {}) as PageReaches));
    if (app) frame.style.colorScheme = theme().scheme;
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
      if (app) host = appHost(frame!, app, port, theme, (height) => {
        if (!Number.isFinite(height) || height <= 0) return;
        itself = true;
        resize(height);
      });
      port.onmessage = ({ data }) => {
        host?.heard(data ?? {});
        if (Number.isFinite(data?.height) && data.height > 0) {
          if (!itself) resize(data.height);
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
      host?.dispose();
      port?.close();
      observer.disconnect();
      system.removeEventListener('change', refresh);
      window.removeEventListener('message', connect);
    };
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps -- the title only names a picture
  return <div className="relative pb-[var(--rhythm-group)] last:pb-0">
    {!ready && !app && <p>{title}</p>}
    <iframe ref={ref} sandbox={app ? 'allow-scripts allow-forms' : 'allow-scripts'} referrerPolicy="no-referrer" {...(app ? { 'aria-label': title } : { title })}
      className={ready ? 'fm-shown block w-full border-0' : 'absolute top-0 invisible w-full border-0'} height={MIN_HEIGHT} />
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

/** The chart or small page a call brought. Nothing more is drawn when its app can't give it any more. */
export const ChatAppPage = memo(function ChatAppPage({ chat, page: { id, server } }: { chat: string; page: OrcaCallPage }) {
  const [page, setPage] = useState<AppPage | null>(null);
  const [asked, setAsked] = useState<readonly Question[]>([]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readChatAppPage(chat, id, controller.signal).then((found) => {
      if (!controller.signal.aborted) setPage(found && { server, ...found });
    });
    return () => controller.abort();
  }, [chat, id, server]);
  const app = useMemo<AppFrame | null>(() => page && {
    chat, id, page,
    ask: (question, signal) => new Promise<boolean>((resolve) => {
      const settle = (yes: boolean) => {
        signal.removeEventListener('abort', withdraw);
        setAsked((before) => before.filter((one) => one !== mine));
        resolve(yes);
      };
      const withdraw = () => settle(false);
      const mine: Question = { ...question, settle };
      if (signal.aborted) return resolve(false);
      signal.addEventListener('abort', withdraw);
      setAsked((before) => [...before, mine]);
    }),
  }, [chat, id, page]);
  if (!app) return null;
  const [question] = asked;
  return <div ref={box} tabIndex={-1}>
    <VisualFrame page={app.page} title={app.page.server ?? ''} app={app} />
    {question && box.current && <ActionConfirm key={question.question + question.preview} destructive={false} onClose={() => question.settle(false)}
      onConfirm={() => question.settle(true)}
      pending={{ action: { label: question.label }, trigger: box.current, question: question.question, preview: question.preview }} />}
  </div>;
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
