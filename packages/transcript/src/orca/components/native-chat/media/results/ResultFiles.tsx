// Fire's own: the files an answer hands over, under its words, for every app. Each is one card: what the file looks like,
// its name, and one fact (a picture's pixels, a video's length, else the size). A press opens it as its link in the words
// does, and so does the right-click (../../links/NativeChatMarkdownLink.tsx).
//   - The preview's room is the card's own from the first, so nothing moves when it arrives. It is read once the card
//     nears the view, and only its beginning.
//   - What the page learned of a file stays with the page (KNOWN), so a chat that comes back stands at once as it was.
//   - No preview (an Office file, a broken one): the file's icon, on the same card.
'use client';

import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Play } from '@phosphor-icons/react';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { fileRawUrl, isFileProblem, statFile, type FileFacts } from '@elmo/files/files-api';
import { FileTypeIcon } from '@elmo/files/orca/components/FileTypeIcon';
import { formatByteSize } from '@elmo/files/orca/components/editor/ImageViewer';
import { stripAgentMarkers } from '@/shared/transcript-widgets/types';
import { MarkdownView, MarkdownViewHostContext, type MarkdownViewHost } from '@/shared/transcript-widgets/MarkdownView';
import { orcaTurnDiff } from '../../../../shared/native-chat-edit-diff';
import type { TurnMade } from '../../../../shared/native-chat-transcript-layout';
import { useNativeChatFileLink } from '../../links/NativeChatMarkdownLink';
import { NativeChatFileLinkExistenceContext, useNativeChatFileLinkExistsFrom } from '../../links/NativeChatFilePathLinks';
import { observeTranscriptVisibility } from '../images/native-chat-image-visibility';
import { NativeChatScopeContext } from '../text/NativeChatTextAttachments';
import { madeIn, RESULT_FILES_MAX, resultFiles, samePath, type ResultFile } from './result-files';
import { stillPage } from './result-page';
import '../../../../native-chat-media.css';
import './result-files.css';

type Known = { facts: FileFacts; /** The picture's pixels or the video's length, once seen, of this version. */ fact?: string };
const KNOWN = new Map<string, Known>();
const KNOWN_MAX = 400;
const keyOf = (chat: string, path: string) => `${chat}\n${path}`;

function know(key: string, value: Known): void {
  KNOWN.delete(key);
  KNOWN.set(key, value);
  if (KNOWN.size > KNOWN_MAX) KNOWN.delete(KNOWN.keys().next().value!);
}

/** The files that are there, in the order the words name them; asked again whenever the answer is drawn anew. */
function useFacts(chat: string, files: readonly ResultFile[]): ReadonlyMap<string, FileFacts> {
  const known = () => new Map(files.flatMap(({ path }) => {
    const one = KNOWN.get(keyOf(chat, path));
    return one ? [[path, one.facts] as const] : [];
  }));
  const [facts, setFacts] = useState<ReadonlyMap<string, FileFacts>>(known);
  useEffect(() => {
    if (!files.length) return;
    let live = true;
    // All at once: the row of cards comes in one piece.
    void Promise.all(files.map(async ({ path }) => {
      const key = keyOf(chat, path);
      const reply = await statFile(chat, path);
      if (!isFileProblem(reply)) {
        const before = KNOWN.get(key);
        know(key, before?.facts.version === reply.version ? { ...before, facts: reply } : { facts: reply });
      } else if (reply.status >= 400 && reply.status < 500) KNOWN.delete(key); // gone, or not this chat's; an outage keeps what was known
    })).then(() => { if (live) setFacts(known()); });
    return () => { live = false; };
  }, [chat, files]); // eslint-disable-line react-hooks/exhaustive-deps -- `known` reads the two
  return facts;
}

/** As a player counts: 0:42, 1:02:03. */
function lengthWords(seconds: number): string {
  const all = Math.max(1, Math.round(seconds));
  const two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(all / 3600);
  const minutes = Math.floor(all / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(all % 60)}` : `${minutes}:${two(all % 60)}`;
}

/** The first part of a text file; the whole of it is the viewer's. */
async function beginning(url: string, bytes: number, signal: AbortSignal): Promise<string> {
  const reply = await fetch(url, { headers: { Range: `bytes=0-${bytes - 1}` }, signal });
  if (!reply.ok) throw new Error(String(reply.status));
  return new TextDecoder().decode(await reply.arrayBuffer(), { stream: true });
}
const TEXT_BYTES = 8 * 1024;
const PAGE_BYTES = 256 * 1024;

/** Nothing in a preview takes the keyboard; React 18 has no `inert` of its own. */
const INERT = { inert: '' };

type PreviewProps = { chat: string; facts: FileFacts; url: string; onFact: (fact: string) => void; onNone: () => void };

/** Reads something once for this version of the file; a failure shows the icon. */
function useRead<T>(read: (signal: AbortSignal) => Promise<T | null>, onNone: () => void): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    read(stop.signal).then(
      (got) => { if (!stop.signal.aborted) (got === null ? onNone() : setValue(got)); },
      () => { if (!stop.signal.aborted) onNone(); },
    );
    return () => stop.abort();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- keyed by the file's version
  return value;
}

/** A page laid out at a page's width and drawn as small as the card is, before it is first painted. (In CSS alone,
 *  100cqw over a length, WebKit gets the number wrong.) */
function useFit<T extends HTMLElement>(there: boolean) {
  const page = useRef<T>(null);
  useLayoutEffect(() => {
    const sheet = page.current;
    if (!there || !sheet?.parentElement || typeof ResizeObserver === 'undefined') return;
    const full = sheet.offsetWidth;
    const watch = new ResizeObserver(([entry]) => { if (full && entry) sheet.style.scale = String(entry.contentRect.width / full); });
    watch.observe(sheet.parentElement);
    return () => watch.disconnect();
  }, [there]);
  return page;
}

function PicturePreview({ facts, url, onFact, onNone }: PreviewProps) {
  return <img className="fm-result-picture" src={url} alt="" decoding="async" draggable={false} onError={onNone}
    onLoad={({ currentTarget: { naturalWidth: w, naturalHeight: h } }) => { if (w && !/svg/i.test(facts.mimeType)) onFact(`${w} × ${h}`); }} />;
}

function VideoPreview({ url, onFact, onNone }: PreviewProps) {
  return (
    <>
      {/* A moment in, or WebKit draws nothing until it plays. */}
      <video className="fm-result-picture fm-result-film" src={`${url}#t=0.001`} muted playsInline preload="metadata" tabIndex={-1} onError={onNone}
        onLoadedMetadata={({ currentTarget: video }) => {
          if (!video.videoWidth) onNone();
          else if (Number.isFinite(video.duration)) onFact(lengthWords(video.duration));
        }} />
      <span className="fm-result-play"><Play aria-hidden /></span>
    </>
  );
}

function PdfPreview({ url, onNone }: PreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useRead(async (signal) => {
    const { drawPdfFirstPage } = await import('./pdf-first-page');
    if (canvas.current) await drawPdfFirstPage(url, canvas.current, signal);
    return true;
  }, onNone);
  return <canvas ref={canvas} className="fm-result-sheet" />;
}

function HtmlPreview({ url, onNone }: PreviewProps) {
  const page = useRead(async (signal) => stillPage(await beginning(url, PAGE_BYTES, signal)), onNone);
  const sheet = useFit<HTMLIFrameElement>(page !== null);
  return page === null ? null : <iframe ref={sheet} className="fm-result-web" sandbox="" referrerPolicy="no-referrer" srcDoc={page} tabIndex={-1} title="" />;
}

function MarkdownPreview({ chat, facts, url, onNone }: PreviewProps) {
  const read = useRead<{ text: string; host: MarkdownViewHost }>(async (signal) => {
    // The viewer's own reading of a Markdown file: its pictures from its folder, none from the web.
    const [text, viewer] = await Promise.all([beginning(url, TEXT_BYTES, signal), import('@elmo/files/FileViewer')]);
    return text.trim() ? { text, host: viewer.markdownFileHost(chat, facts.path) } : null;
  }, onNone);
  const sheet = useFit<HTMLDivElement>(read !== null);
  return read && (
    <div ref={sheet} className="fm-result-page">
      <MarkdownViewHostContext.Provider value={read.host}><MarkdownView>{read.text}</MarkdownView></MarkdownViewHostContext.Provider>
    </div>
  );
}

function TextPreview({ url, onNone }: PreviewProps) {
  const text = useRead(async (signal) => (await beginning(url, TEXT_BYTES, signal)).trimEnd() || null, onNone);
  const sheet = useFit<HTMLPreElement>(text !== null);
  return text === null ? null : <pre ref={sheet} className="fm-result-page fm-result-text">{text}</pre>;
}

function previewOf({ kind, mimeType, path, size, tooLarge }: FileFacts): ((props: PreviewProps) => ReactNode) | null {
  if (!size) return null;
  if (kind === 'image') return PicturePreview;
  if (kind === 'video') return VideoPreview;
  if (tooLarge) return null;
  if (kind === 'pdf') return PdfPreview;
  if (kind === 'markdown') return MarkdownPreview;
  if (kind !== 'text') return null;
  return /html/i.test(mimeType) || /\.html?$/i.test(path) ? HtmlPreview : TextPreview;
}

const ResultCard = memo(function ResultCard({ chat, named, facts }: { chat: string; named: string; facts: FileFacts }) {
  const key = keyOf(chat, named);
  const card = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [none, setNone] = useState(false);
  const [fact, setFact] = useState(() => KNOWN.get(key)?.fact);
  const link = useNativeChatFileLink(useMemo(() => ({ pathText: named, line: null, column: null }), [named]));
  useEffect(() => {
    if (near || !card.current) return;
    return observeTranscriptVisibility(card.current, (visible) => { if (visible) setNear(true); });
  }, [near]);
  const Preview = none ? null : previewOf(facts);
  // A picture's and a video's own fact comes with the preview; until then its place stands empty, never another fact.
  const waits = Preview === VideoPreview || (Preview === PicturePreview && !/svg/i.test(facts.mimeType));
  return (
    <div ref={card} className="fm-result-card" data-result-file={facts.path}>
      <button type="button" className="fm-result-open" aria-label={facts.name} onClick={link.onClick} onContextMenu={link.onContextMenu} {...FINGER_HOLD} />
      <div className="fm-result-preview fm-shown" aria-hidden {...INERT}>
        {!Preview ? <FileTypeIcon filePath={facts.path} className="fm-result-icon" />
          : near ? <Preview chat={chat} facts={facts} url={fileRawUrl(chat, facts.path, facts.version)} onNone={() => setNone(true)}
            onFact={(next) => { setFact(next); know(key, { facts, fact: next }); }} /> : null}
      </div>
      <div className="fm-result-words">
        <span className="fm-result-name">{facts.name}</span>
        <span className="fm-result-fact">{fact ?? (waits ? '' : formatByteSize(facts.size))}</span>
      </div>
      {link.menu}
    </div>
  );
});

/** No more than this many of an answer's files are asked about. */
const ASKED_MAX = 24;

/** The transcript lays its rows out anew as other turns move; a settled turn's facts stay the same ones. */
const sameTurn = (a: TurnMade, b: TurnMade) => a === b || (a.from === b.from && a.to === b.to
  && a.edits.length === b.edits.length && a.edits.every((item, index) => item === b.edits[index]));

/** Under a settled turn's answer; `made`: what Fire knows the turn did. */
export const ResultFiles = memo(function ResultFiles({ words, made }: { words: string; made: TurnMade }) {
  const chat = useContext(NativeChatScopeContext)?.sessionId ?? '';
  const exists = useNativeChatFileLinkExistsFrom(useContext(NativeChatFileLinkExistenceContext), true, false);
  const edited = useMemo(() => orcaTurnDiff(made.edits)?.files.map((file) => file.path) ?? [], [made.edits]);
  // Asked in both cases: the checker keeps what it was asked. What the page knows already stands meanwhile.
  const named = useMemo(() => resultFiles(stripAgentMarkers(words), (link) => !!exists?.(link) || KNOWN.has(keyOf(chat, link.pathText)))
    .slice(0, ASKED_MAX), [words, chat, exists]);
  const facts = useFacts(chat, named);
  const seen = new Set<string>();
  const there = named.flatMap(({ path, code, linked }) => {
    const one = facts.get(path);
    if (!one || seen.has(one.path)) return [];
    // Changed code has its own row; a file the words only name is a card when this turn made it.
    if (code ? edited.some((other) => samePath(other, one.path)) : !linked && !madeIn(made, edited, one)) return [];
    seen.add(one.path);
    return [<ResultCard key={`${path}\n${one.version}`} chat={chat} named={path} facts={one} />];
  });
  return there.length ? <div className="fm-result-files">{there.slice(0, RESULT_FILES_MAX)}</div> : null;
}, (a, b) => a.words === b.words && sameTurn(a.made, b.made));
