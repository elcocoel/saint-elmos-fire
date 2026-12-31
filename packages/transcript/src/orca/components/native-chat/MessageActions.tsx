// Ported from Orca 1.4.255: NativeChatCopyButton and NativeChatUserMessageFold.
// MIT License, Copyright (c) 2026 Lovecast Inc. See THIRD-PARTY-NOTICES.md.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import { readComposerItem } from '@elmo/orca-client/orca-composer';
import { homeOfId } from '@elmo/orca-client/offers';
import './message-actions.css';

export function MessageCopy({ text, chat, item, onNotice }: {
  text: string; chat: string; item: string; onNotice?: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const label = copied ? 'Copied' : 'Copy message';

  const copy = async () => {
    try {
      // Use the journal item even when its in-pane representation was capped during publication.
      // Keep the clipboard write in the gesture while the full item arrives. Another app's words are here whole.
      const full = homeOfId(chat) ? Promise.resolve(text) : readComposerItem(chat, item).then((detail) => detail.text || text, () => text);
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const blob = full.then((value) => new Blob([value], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      } else {
        await navigator.clipboard.writeText(await full);
      }
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      onNotice?.('Could not copy message.');
    }
  };

  return (
    <button type="button" className="fm-message-copy" aria-label={label} title={label} data-copied={copied || undefined} onClick={() => void copy()}>
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </button>
  );
}

export function UserMessageFold({ text, children }: { text: string; children: ReactNode }) {
  const clip = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(true);
  const long = text.length > 600 || text.split('\n', 10).length > 8;
  const folded = long && !open;

  useLayoutEffect(() => {
    const node = clip.current;
    if (!node || !folded) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [folded, text]);

  return (
    <>
      <div ref={clip} id={id} className="fm-message-fold" data-folded={folded && overflows ? '' : undefined}
        data-measure={folded ? '' : undefined} onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.scrollTop = 0;
        }}>
        {children}
      </div>
      {long && overflows ? (
        <div className="fm-message-fold-actions">
          <button type="button" className="fm-picker-trigger" aria-expanded={open} aria-controls={id}
            onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show full message'}</button>
        </div>
      ) : null}
    </>
  );
}

export function ToolOutputText({ text, partial, follow = false, words = false }: {
  text: string; partial: boolean; follow?: boolean; /** A sentence, not output. */ words?: boolean;
}) {
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  // Before paint: a reader at the end stays there while more is printed; one who scrolled back stays where they are.
  useLayoutEffect(() => {
    if (follow && atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [follow, text]);
  const onScroll = follow ? () => {
    const at = box.current;
    if (at) atEnd.current = at.scrollHeight - at.clientHeight - at.scrollTop <= 4;
  } : undefined;
  return <>
    <pre ref={box} onScroll={onScroll} className="fm-tool-line-command" data-words={words ? '' : undefined}>{text}</pre>
    {partial ? <span role="status">Partial output</span> : null}
  </>;
}

/** What a call printed. While it runs (`printed` changes with it) it is read as it comes, and once more when it is over. */
export function ToolOutput({ chat, item, printed }: { chat: string; item: string; printed?: number }) {
  const [value, setValue] = useState<{ text: string; partial: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [follows, setFollows] = useState(printed !== undefined);
  if (printed !== undefined && !follows) setFollows(true);
  const asked = useRef(0);
  const shown = useRef(0);
  useEffect(() => {
    if (!follows) return;
    const at = ++asked.current;
    readComposerItem(chat, item).then((detail) => {
      if (at <= shown.current) return;
      shown.current = at;
      setValue(detail);
    }, () => {}); // what is there stays; a call that is over has its button
  }, [chat, item, printed, follows]);
  const load = async () => {
    setBusy(true);
    setFailed(false);
    try {
      setValue(await readComposerItem(chat, item));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return value ? (
    <ToolOutputText {...value} follow={follows} />
  ) : printed !== undefined ? null : (
    <>
      <button className="fm-picker-trigger" type="button" disabled={busy} onClick={() => void load()}>Show full output</button>
      {failed ? <span role="status">Couldn’t load the full output.</span> : null}
    </>
  );
}
