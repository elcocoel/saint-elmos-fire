// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/media/text/NativeChatTextAttachments.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The same buttons: each committed store file an `@path` in a user message names, once, after the words,
//      named by its file name ("Pasted text" for a long paste); a click opens the text preview. Paths as
//      text are ugly, so every stored file gets one, whatever its extension (Orca skips binary-looking
//      ones; their preview says they can't be shown as text and still saves them), and the host shows the words
//      without those `@path`s (Orca leaves them in; withoutStoreAttachmentRefs).
//   2. The words are drawn by Fire's row (SpeakerTurn), so this draws only the buttons (Orca: renderText, then
//      the buttons), in a wrapping row in SpeakerTurn's slot after the words.
//   3. The scope (one preview open at a time for the transcript) keys on the chat instead of Orca's runtime
//      owner; Fire's transcript is always the visible one, so Orca's visibility checks have nothing to hide.
//   4. Each file is a small card instead of Orca's outline button (text not meant to be read shouldn't look
//      like text that is; Orca does it, we do better), in the inter-agent
//      card's language and tokens (native-chat-notices.css .fm-agent-card): an icon, the file's name, and its type
//      in a quiet second line, no wider than they need: the structure of Orca's own card since v1.4.315
//      (native-chat/files/NativeChatFileCard.tsx, whose type line nativeChatFileType is). The same card for every
//      app's file. Its place is in its right-click menu (Fire's PopupMenu): Open, Copy location with the location
//      under it, and Save file, on the device the page is on. native-chat-text-attachments.css draws the card.
//   5. The scope also says which chat the pane is and how to tell the reader something
//      (NativeChatScopeContext), for a link to a local file in the pane's markdown (../../links/NativeChatMarkdownLink.tsx).
//   6. ⌘-click on a card opens the file as a tab beside the chat in Fire's viewer (the door's
//      FileOpenContext), as ⌘-click on a file link does; a plain click keeps Orca's preview.
//      Swapped: a plain click opens Fire's viewer where the door has one, and ⌘-click is
//      Orca's preview, the job the plain click had.
//   8. A picture's card opens the one large view (../NativeChatFilePreview.tsx), not a tab.
//   7. `files`: another app's message carries its files beside its words (`file-ref` blocks), not as `@path` in them.
'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { clickKey, keyHint } from '@elmo/ui/shortcuts';
import { FileOpenContext } from '../../../../../file-open-context';
import { saveChatFile } from '@elmo/orca-client/attachments-api';
import { ArrowSquareOut, Copy, DownloadSimple, File as FileIcon, FileImage, FileText } from '@phosphor-icons/react';
import { chatTextAttachmentName, isPicturePath, hasBinaryFileExtension, isCommittedChatAttachmentPath, nativeChatTextAttachmentPaths } from '../../../../shared/native-chat-text-attachment-references';
import { NativeChatFilePreview } from '../NativeChatFilePreview';
import './native-chat-text-attachments.css';

export const NativeChatTextAttachmentOpener = createContext<((path: string, text?: string) => void) | null>(null);

/** Local links: the pane's chat and its notice, for anything in its markdown that acts on this chat's files
 *  (a link to a local file: ../../links/NativeChatMarkdownLink.tsx). The scope below provides it. */
export type NativeChatScope = Readonly<{ sessionId: string | null; onNotice?: (text: string) => void }>;
export const NativeChatScopeContext = createContext<NativeChatScope | null>(null);

/** One preview for the transcript at a time, for its chat; it closes when the chat changes. */
export function NativeChatTextAttachmentScope({
  sessionId,
  onNotice,
  children,
}: {
  sessionId: string | null;
  onNotice?: (text: string) => void;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<{ owner: string | null; path: string; text?: string } | null>(null);
  // Only the preview retires when its chat changes.
  if (selection && selection.owner !== sessionId) {
    setSelection(null);
  }
  const selected = selection?.owner === sessionId ? selection : null;
  const open = useCallback((path: string, text?: string) => setSelection({ owner: sessionId, path, text }), [sessionId]);
  const scope = useMemo(() => ({ sessionId, onNotice }), [sessionId, onNotice]);
  return (
    <NativeChatScopeContext.Provider value={scope}>
    <NativeChatTextAttachmentOpener.Provider value={open}>
      {children}
      {selected ? (
        <NativeChatFilePreview
          key={JSON.stringify([selected.path, sessionId])}
          path={selected.path}
          text={selected.text}
          sessionId={sessionId}
          onNotice={onNotice}
          onClose={() => setSelection(null)}
        />
      ) : null}
    </NativeChatTextAttachmentOpener.Provider>
    </NativeChatScopeContext.Provider>
  );
}

const PHOTO_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic|heif|tiff?|avif|dng|raw|cr2|nef|arw)$/i;

/** The card's glyph: a photo, a text file, or any other file. */
function FileGlyph({ path }: { path: string }) {
  if (PHOTO_EXTENSIONS.test(path)) return <FileImage aria-hidden />;
  return hasBinaryFileExtension(path) ? <FileIcon aria-hidden /> : <FileText aria-hidden />;
}

/** The card's second line: the extension in capitals (`MD`, `PDF`), or `FILE` when there is none (Orca's rule). */
export function nativeChatFileType(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : 'FILE';
}

/** The location as the card's menu shows it: the home folder as ~ (the copy is the whole path). */
export function shownAttachmentPath(path: string): string {
  return path.replace(/^\/Users\/[^/]+(?=\/)/, '~');
}

function AttachmentButton({ path, sessionId, onNotice }: { path: string; sessionId: string | null; onNotice?: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const opener = useContext(NativeChatTextAttachmentOpener);
  const viewer = useContext(FileOpenContext);
  const name = chatTextAttachmentName(path);
  const card = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const openFile = (preview = false) => {
    // A plain click opens Fire's viewer beside the chat; ⌘-click takes the job the plain click had.
    // A picture opens large, as every picture of the chat does.
    if (!preview && viewer && sessionId && !isPicturePath(path)) return viewer({ sessionId, path });
    return opener ? opener(path) : setOpen(true);
  };
  const copyLocation = () => {
    void navigator.clipboard.writeText(path).then(
      () => onNotice?.('Copied location'),
      () => onNotice?.('Could not copy location'),
    );
  };
  const save = async () => {
    if (!sessionId) return;
    const refused = await saveChatFile(sessionId, path, path.split(/[\\/]/).at(-1) || name);
    if (refused) onNotice?.(refused);
  };
  const openMenu = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    // From the keyboard there is no pointer: under the card.
    const at = 'clientX' in event && (event.clientX || event.clientY) ? event : null;
    const box = event.currentTarget.getBoundingClientRect();
    setMenu({ x: at?.clientX ?? box.left, y: at?.clientY ?? box.bottom });
  };
  return (
    <>
      <div
        className="fm-file-card"
        data-text-attachment=""
        {...FINGER_HOLD}
        onContextMenu={openMenu}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) openMenu(event);
        }}
      >
        {/* The whole card opens the file, as the inter-agent card's head is its toggle. */}
        <button
          ref={card}
          type="button"
          className="fm-file-card-open"
          aria-label={`Open ${name}`}
          title={viewer && !isPicturePath(path) ? 'Open beside the chat' + keyHint(` (${clickKey()}-click: preview)`) : undefined}
          onClick={(event) => openFile(event.metaKey || event.ctrlKey)}
        />
        <span className="fm-file-card-icon" aria-hidden="true">
          <FileGlyph path={path} />
        </span>
        <span className="fm-file-card-words">
          <span className="fm-file-card-name">{name}</span>
          <span className="fm-file-card-type">{nativeChatFileType(path)}</span>
        </span>
      </div>
      {menu && card.current ? (
        <PopupMenu anchor={card.current} point={menu} label={name} close={() => setMenu(null)} items={[
          { label: 'Open', icon: <ArrowSquareOut aria-hidden />, action: () => openFile() },
          { label: 'Copy location', icon: <Copy aria-hidden />, detail: shownAttachmentPath(path), action: copyLocation },
          ...(sessionId ? [{ label: 'Save file', icon: <DownloadSimple aria-hidden />, action: () => void save() }] : []),
        ]} />
      ) : null}
      {open ? <NativeChatFilePreview path={path} sessionId={sessionId} onNotice={onNotice} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** The buttons for a user message's words; nothing when they name no stored file. */
export function NativeChatTextAttachments({
  content,
  files,
  sessionId,
  onNotice,
}: {
  content: string;
  files?: readonly string[];
  sessionId: string | null;
  onNotice?: (text: string) => void;
}) {
  const paths = useMemo(
    () => [...new Set([...nativeChatTextAttachmentPaths(content, isCommittedChatAttachmentPath), ...(files ?? [])])],
    [content, files],
  );
  if (paths.length === 0) return null;
  return (
    <div className="fm-text-attachments" data-text-attachments>
      {paths.map((path) => (
        <AttachmentButton key={JSON.stringify([path, sessionId])} path={path} sessionId={sessionId} onNotice={onNotice} />
      ))}
    </div>
  );
}

/** Whether these words name a stored file (the host passes the slot only then). */
export function hasNativeChatTextAttachments(content: string): boolean {
  return nativeChatTextAttachmentPaths(content, isCommittedChatAttachmentPath).length > 0;
}
