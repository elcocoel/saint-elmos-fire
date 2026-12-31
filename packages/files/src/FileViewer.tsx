// fire host file: a file tab's body, Orca's way. Put
// together from Orca's editor surfaces (stablyai/orca @ ccd4592, MIT, © 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):
//   - the header: EditorPanelHeader / EditorPanelHeaderPath (the path, its folder dim and its name bright; a click copies
//     it with "Copied" beside it), EditorMarkdownFileSurface's view switch (Preview, Source), the actions
//     menu's Word Wrap, and the location items (Reveal in Finder, Open with default app; "Open in Orca" for a file in an
//     Orca workspace), as icon buttons on the right;
//   - the surface by kind (EditorEditFileSurface): text and code in Monaco (read-only), markdown rendered
//     (Fire's MarkdownView, the same remark/rehype family as Orca's preview) or as Source, images in Orca's viewer, PDF in
//     Orca's pdf.js viewer, video and sound in Orca's player (the browser's own, with its controls); anything else, and
//     what the window can't play, Orca's error view ("Can’t be shown"; notebooks and CSV tables included).
// An open file follows Orca’s workspace watch or the engine’s local file watch.
// Voice never follows a file: nothing here touches the mic, Voice ID or mute, and a click here never moves the voice.
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { systemWord } from '@elmo/ui/client-platform';
import { openEventStream } from '@elmo/ui/event-streams';
import { useReadingPreferences, type ReadingPreferences } from '@elmo/ui/reading-preferences';
import { chordFromEvent, defaultBindings, effectiveBindings, shortcutPlatform, shortcutsEnabled } from '@elmo/ui/shortcuts';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type JSX, type MouseEvent, type ReactNode } from 'react';
import { ArrowSquareOut, Code, Eye, FolderOpen, PencilSimple, NotePencil, TextAlignLeft } from '@phosphor-icons/react';
import type { Components } from 'react-markdown';
import { MarkdownView, MarkdownViewHostContext, type MarkdownViewHost } from '@/shared/transcript-widgets/MarkdownView';
import { fileUriToFilesystemPath } from '@elmo/transcript/orca/shared/native-chat-href-routing';
import { webPictureLinks } from '@elmo/transcript/web-pictures';
import { saveEditorSettings, useEditorSettings } from './editor-settings';
import { fileAction, fileRawUrl, fileWatchUrl, isFileProblem, readFileText, statFile, workspaceOfFileOwner, type FileFacts, type FileProblem } from './files-api';
import EditorFileLoadErrorView from './orca/components/editor/EditorFileLoadErrorView';
import ImageViewer from './orca/components/editor/ImageViewer';
import MediaViewer from './orca/components/editor/MediaViewer';
import './files.css';

const FileTextEditor = lazy(() => import('./FileTextEditor'));
const MarkdownReviewNotes = lazy(() => import('./MarkdownReviewNotes'));
const MonacoViewer = lazy(() => import('./orca/components/editor/MonacoViewer'));
const PdfViewer = lazy(() => import('./orca/components/editor/PdfViewer'));

/** Retry only while a file has no watch. */
const FILE_REPAIR_MS = 30_000;
/** How long "Copied" shows beside the path (Orca's header toast). */
const COPIED_MS = 1500;

export type FileViewerProps = {
  /** The chat whose words name the file; '' for none (the door-neutral read; no Finder or default-app buttons). */
  sessionId: string;
  path: string;
  line?: number | null;
  column?: number | null;
  /** The floor's one-line notice (the lifecycle toast). */
  onNotice?: (text: string) => void;
  /** Open another file beside the chat (a link inside a rendered markdown file). */
  onOpenFile?: (path: string) => void;
  fileTools?: boolean;
  workspaceId?: string;
  previewRequest?: number;
  requestedView?: { mode: 'source' | 'preview'; revision: number };
  onAdd?: (text: string) => void;
  openIn?: (file: FileFacts, anchor: HTMLElement) => void;
};

type Text = { version: string; text: string } | { version: string; error: string };

/** A local destination inside a markdown file, resolved against that file's folder, or null for a web link,
 *  an anchor, or anything that isn't a path. */
export function resolveFileRelative(fromFile: string, href: string): { path: string; line: number | null } | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || /^(?:https?|mailto|data|blob):/i.test(trimmed)) return null;
  let value = trimmed;
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      url.hostname = '';
      value = fileUriToFilesystemPath(url) ?? '';
    } catch {
      return null;
    }
  } else if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) && !/^[^\s:/\\?#]+\.[\w+-]+:\d+(?::\d+)?$/.test(value)) {
    return null;
  }
  const hash = value.indexOf('#');
  const fragment = hash >= 0 ? value.slice(hash + 1) : '';
  value = (hash >= 0 ? value.slice(0, hash) : value).split('?')[0] ?? '';
  try {
    value = decodeURIComponent(value);
  } catch {
    // a literal % stays
  }
  let line: number | null = null;
  const located = /^(.*?):(\d+)(?::\d+)?$/.exec(value);
  if (located?.[1]) {
    value = located[1];
    line = Number.parseInt(located[2]!, 10);
  } else {
    const fromHash = /^L(\d+)/i.exec(fragment);
    if (fromHash) line = Number.parseInt(fromHash[1]!, 10);
  }
  if (!value) return null;
  const base = fromFile.slice(0, fromFile.lastIndexOf('/') + 1);
  const drive = /^[A-Za-z]:\//;
  const joined = value.startsWith('/') || drive.test(value) ? value : value.startsWith('~/') ? null : `${base}${value}`;
  if (!joined) return null;
  const parts: string[] = [];
  for (const part of joined.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return { path: `${drive.test(joined) ? '' : '/'}${parts.join('/')}`, line };
}

function useFileFacts(sessionId: string, path: string) {
  const [facts, setFacts] = useState<FileFacts | FileProblem | null>(null);
  const [round, setRound] = useState(0);
  const latest = useRef<FileFacts | FileProblem | null>(null);
  latest.current = facts;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | undefined;
    let watching = false;
    let delay = 2_000;
    const stopRepair = () => { clearTimeout(timer); timer = undefined; };
    const repair = () => {
      if (timer !== undefined || watching || !live) return;
      timer = setTimeout(async () => {
        timer = undefined;
        if (!document.hidden) await read().catch(() => undefined);
        delay = Math.min(FILE_REPAIR_MS, delay * 2);
        repair();
      }, delay);
    };
    let request = 0;
    let revision = 0;
    const read = async () => {
      const sequence = ++request;
      const result = await statFile(sessionId, path);
      if (!live || sequence !== request) return;
      const next = revision && !isFileProblem(result) ? { ...result, version: `${result.version}-${revision}` } : result;
      if (!source && !isFileProblem(next) && next.watch && typeof EventSource !== 'undefined') {
        source = openEventStream(fileWatchUrl(sessionId, next.path, next.localWatch));
        source.onmessage = ({ data }) => {
          if (data === 'ready') {
            watching = true;
            delay = 2_000;
            stopRepair();
          }
          if (data === 'down') { watching = false; repair(); }
          // Re-read on ready too: the file may have changed between stat and subscribe or during a reconnect.
          if (data === 'ready' || data === 'changed') {
            // A save can preserve both size and mtime. Give the actual invalidation its own raw URL.
            revision = Math.max(Date.now(), revision + 1);
            void read().catch(() => undefined);
          }
        };
        source.onerror = () => { watching = false; repair(); };
      }
      const before = latest.current;
      // Only a change re-renders (a new version, a new problem); the same facts keep the surface as it is.
      const same = before && !isFileProblem(before) && !isFileProblem(next) ? before.path === next.path && before.version === next.version
        : before && isFileProblem(before) && isFileProblem(next) ? before.error === next.error : false;
      if (!same) setFacts(next);
    };
    void read().catch(() => undefined).finally(repair);
    const onFocus = () => { if (!watching && !document.hidden) void read().catch(() => undefined); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      live = false;
      source?.close();
      stopRepair();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [sessionId, path, round]);
  const retry = useCallback(() => {
    setFacts(null);
    setRound((n) => n + 1);
  }, []);
  return { facts, retry };
}

function useFileText(sessionId: string, facts: FileFacts | null): Text | null {
  const [text, setText] = useState<Text | null>(null);
  const wanted = facts && (facts.kind === 'text' || facts.kind === 'markdown') && !facts.tooLarge ? facts : null;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    readFileText(sessionId, wanted.path, wanted.version).then(
      (body) => live && setText({ version: wanted.version, text: body }),
      (error: unknown) => live && setText({ version: wanted.version, error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
  }, [sessionId, wanted?.path, wanted?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  return wanted ? text : null;
}

function HeaderButton({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="fm-file-tool" title={label} aria-label={label} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}

export function FileViewer({ sessionId, path, line, column, onNotice, onOpenFile, fileTools, workspaceId, previewRequest, requestedView, onAdd, openIn }: FileViewerProps): JSX.Element {
  const { facts, retry } = useFileFacts(sessionId, path);
  const ready = facts && !isFileProblem(facts) ? facts : null;
  const text = useFileText(sessionId, ready);
  const settings = useEditorSettings();
  const reading = useReadingPreferences();
  const workspace = workspaceOfFileOwner(sessionId) ?? workspaceId;
  const editable = fileTools && workspace && ready?.inWorkspace && !ready.store && !ready.tooLarge
    && ready.relativePath && (ready.kind === 'text' || ready.kind === 'markdown')
    ? { workspace, path: ready.path, relativePath: ready.relativePath, name: ready.name, markdown: ready.kind === 'markdown' } : undefined;
  const [confirmEdit, setConfirmEdit] = useState<HTMLButtonElement>();
  const [editor, setEditor] = useState<{ file: NonNullable<typeof editable>; options: ReadingPreferences; trigger: HTMLButtonElement }>();
  const [reviewNotes, showReviewNotes] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const [choice, setView] = useState<'preview' | 'source' | null>(null);
  const view = choice ?? (line || fileTools && settings.markdown === 'source' ? 'source' : 'preview');
  const [localWrap, setLocalWrap] = useState(false);
  const wordWrap = fileTools ? settings.wordWrap : localWrap;
  const toggleWrap = () => fileTools ? saveEditorSettings({wordWrap: !wordWrap}) : setLocalWrap(on => !on);
  useEffect(() => { if (previewRequest) setView('preview'); }, [previewRequest]);
  useEffect(() => { if (requestedView) setView(requestedView.mode); }, [requestedView?.mode, requestedView?.revision]);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  // The file's keys run these (the window as data): this viewer answers them while it holds the key (or,
  // for an agent, the keyboard). With no file tools (a chat's file, read only) it has none.
  const fileRoot = useRef<HTMLDivElement>(null);
  const hasText = (kind: string | undefined) => kind === 'text' || kind === 'markdown';
  useScopedCommands('file', fileRoot, {
    'editor.find': { description: 'Open the file’s find bar (Find in File); a Markdown file shows its source first.', run: () => {
      if (!hasText(ready?.kind)) return fail('unavailable', 'This file has no text to find in.');
      setView('source'); setFindRequest(n => n + 1);
      return ok({ said: 'The find bar is open.' });
    } },
    'editor.preview': { description: 'Show a Markdown file as it reads (Switch Markdown Preview).', run: () => {
      if (ready?.kind !== 'markdown') return fail('unavailable', 'This is not a Markdown file.');
      setView('preview');
      return ok({ said: 'The file shows as it reads.' });
    } },
    'editor.toggleWordWrap': { description: 'Wrap the file’s long lines, or not (Toggle Word Wrap).', run: () => {
      if (!(ready?.kind === 'text' || ready?.kind === 'markdown' && view === 'source')) return fail('unavailable', 'This file shows no source lines.');
      toggleWrap();
      return ok({ said: wordWrap ? 'Long lines run on.' : 'Long lines wrap.' });
    } },
    'editor.copyContext': { description: 'Copy the selection with its file and lines (Copy Selection with Context).', run: (_args, context) => {
      const at = context.key ? context.key.target : document.activeElement;
      if (!at?.closest('[data-file-monaco]')) return fail('unavailable', 'Nothing is selected in the file.');
      at.dispatchEvent(new Event('fire-copy-editor-context', { bubbles: true }));
      return ok({ said: 'The selection is copied with its place.' });
    } },
    'editor.addReviewNote': { description: 'Open a Markdown file’s review notes and put the keyboard in a new note (Add Review Note).', run: () => {
      if (!(editable?.markdown && reading.markdownReviewNotes)) return fail('unavailable', 'This file takes no review notes.');
      showReviewNotes(true);
      const viewer = fileRoot.current;
      window.requestAnimationFrame(() => viewer?.querySelector<HTMLTextAreaElement>('[aria-label="Review note"]')?.focus());
      return ok({ said: 'A review note is open to type.' });
    } },
  }, { enabled: !!fileTools });
  // A link at a line asks for that line: markdown shows its Source there (Orca opens a located link in the editor).
  useEffect(() => {
    if (line) setView('source');
  }, [line]);

  const act = useCallback(async (how: 'reveal' | 'default' | 'orca') => {
    const failed = await fileAction(sessionId, path, how, how === 'orca' ? line : null);
    if (failed) onNotice?.(failed);
  }, [sessionId, path, line, onNotice]);

  const copyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(ready?.path ?? path);
      setCopied(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      onNotice?.('Couldn’t copy');
    }
  }, [ready?.path, path, onNotice]);

  const shown = ready?.relativePath ?? ready?.name ?? path.split('/').pop() ?? path;
  const slash = shown.lastIndexOf('/');
  const markdownHost = useMemo(() => markdownFileHost(sessionId, ready?.path ?? path, onOpenFile), [sessionId, ready?.path, path, onOpenFile]);

  const notShown = (name: string, title = 'Can’t be shown yet') => (
    <EditorFileLoadErrorView title={title} reason={name} action={<DefaultAppButton onClick={() => void act('default')} />} />
  );
  let body: ReactNode;
  if (!facts) {
    body = <div className="fm-file-empty fm-file-empty--quiet">Loading…</div>;
  } else if (isFileProblem(facts)) {
    body = (
      <EditorFileLoadErrorView
        title={facts.missing ? 'File not found' : 'Didn’t load'}
        reason={facts.error}
        onRetry={retry}
      />
    );
  } else if (facts.tooLarge) {
    body = <EditorFileLoadErrorView title="Too large to open" reason={facts.path} action={<DefaultAppButton onClick={() => void act('default')} />} />;
  } else if (facts.kind === 'image') {
    body = <ImageViewer src={fileRawUrl(sessionId, facts.path, facts.version)} byteSize={facts.size} filePath={facts.path} mimeType={facts.mimeType} />;
  } else if (facts.kind === 'pdf') {
    body = <PdfViewer src={fileRawUrl(sessionId, facts.path, facts.version)} filePath={facts.path} />;
  } else if (facts.kind === 'video' || facts.kind === 'audio') {
    // Named by its size and time alone: the watch's own count (useFileFacts) would start a playing file again each time
    // the watch connects.
    body = <MediaViewer key={facts.path} src={fileRawUrl(sessionId, facts.path, `${facts.size}-${facts.mtimeMs ?? ''}`)} audio={facts.kind === 'audio'}
      name={facts.name} playbackKey={`${sessionId}\n${facts.path}`} unplayable={notShown(facts.name)} />;
  } else if (facts.kind === 'text' || facts.kind === 'markdown') {
    if (!text || text.version !== facts.version && !('text' in text)) {
      body = <div className="fm-file-empty fm-file-empty--quiet">Loading…</div>;
    } else if ('error' in text) {
      body = <EditorFileLoadErrorView reason={text.error} onRetry={retry} />;
    } else if (facts.kind === 'markdown' && view === 'preview') {
      body = (
        <div className="fm-file-markdown" data-file-markdown="">
          <div className="fm-file-markdown-page">
            <MarkdownViewHostContext.Provider value={markdownHost}>
              <MarkdownView anchorPrefix="file-">{text.text}</MarkdownView>
            </MarkdownViewHostContext.Provider>
          </div>
        </div>
      );
    } else {
      body = (
        <MonacoViewer
          key={fileTools ? 'workspace' : 'file'}
          filePath={facts.path}
          content={text.text}
          revealLine={line}
          revealColumn={column}
          settings={fileTools ? settings : undefined}
          relativePath={facts.relativePath ?? facts.name}
          findRequest={findRequest}
          onAdd={onAdd}
          onNotice={onNotice}
          wordWrap={wordWrap || !fileTools && facts.kind === 'markdown'}
          language={facts.kind === 'markdown' ? 'markdown' : undefined}
        />
      );
    }
  } else {
    body = notShown(facts.name, facts.kind === 'binary' ? 'Can’t be shown' : undefined);
  }

  return (
    <div className="fm-file" data-file-viewer={path} tabIndex={fileTools ? -1 : undefined} ref={fileRoot} onKeyDownCapture={e => {
      // Monaco also answers the stock find key: when Find in File is on another key, the stock one does nothing here,
      // so Fire's list owns the command, its key and its removal. (Fire's own key reaches editor.find through the page.)
      if (!fileTools || e.nativeEvent.isComposing || e.defaultPrevented || !shortcutsEnabled) return;
      const chord = chordFromEvent(e.nativeEvent);
      const platform = shortcutPlatform();
      if (!chord || !(e.target as Element).closest('[data-file-monaco]') || !defaultBindings('editor.find', platform).includes(chord)
        || effectiveBindings('editor.find', platform).includes(chord)) return;
      e.preventDefault(); e.stopPropagation();
    }}>
      <div className="fm-file-header">
        <button
          type="button"
          className="fm-file-header-path"
          title={ready?.path ?? path}
          onClick={() => void copyPath()}
          data-file-path=""
        >
          {/* The folder ellipsises from its start (rtl); <bdi> keeps its own characters, slashes too, in order. */}
          {slash >= 0 ? <span className="fm-file-header-folder"><bdi>{shown.slice(0, slash + 1)}</bdi></span> : null}
          <span className="fm-file-header-name">{shown.slice(slash + 1)}</span>
        </button>
        <span className={`fm-file-header-copied${copied ? ' is-visible' : ''}`} aria-live="polite">
          {copied ? 'Copied' : ''}
        </span>
        <div className="fm-file-header-actions">
          {editable && <button type="button" className="fm-file-tool" aria-label="Edit file" title="Edit file" data-surface-human-only=""
            onClick={event => { if (event.nativeEvent.isTrusted) setConfirmEdit(event.currentTarget); }}><PencilSimple aria-hidden /></button>}
          {editable?.markdown && reading.markdownReviewNotes && <button type="button" className="fm-file-tool" aria-label="Review notes"
            title="Review notes" aria-pressed={reviewNotes} onClick={() => showReviewNotes(value => !value)}><NotePencil aria-hidden /></button>}
          {ready?.kind === 'markdown' ? (
            <div className="fm-file-switch" role="group" aria-label="View">
              <button type="button" className="fm-file-switch-option" aria-pressed={view === 'preview'} onClick={() => setView('preview')}>
                <Eye aria-hidden />
                Preview
              </button>
              <button type="button" className="fm-file-switch-option" aria-pressed={view === 'source'} onClick={() => setView('source')}>
                <Code aria-hidden />
                Source
              </button>
            </div>
          ) : null}
          {ready?.kind === 'text' ? (
            <HeaderButton label="Word Wrap" pressed={wordWrap} onClick={toggleWrap}>
              <TextAlignLeft aria-hidden />
            </HeaderButton>
          ) : null}
          {sessionId ? (
            <>
              <HeaderButton label={systemWord('reveal')} onClick={() => void act('reveal')}>
                <FolderOpen aria-hidden />
              </HeaderButton>
              <HeaderButton label="Open with default app" onClick={() => void act('default')}>
                <ArrowSquareOut aria-hidden />
              </HeaderButton>
            </>
          ) : null}
          {openIn && ready && !ready.store && <button type="button" className="fm-file-button fm-file-button--quiet"
            aria-haspopup="menu" onClick={event => openIn(ready, event.currentTarget)}>Open in…</button>}
          {sessionId && !workspaceOfFileOwner(sessionId) && ready && !ready.store && ready.inWorkspace ? (
            <button type="button" className="fm-file-button fm-file-button--quiet" onClick={() => void act('orca')} title="Open in Orca">
              Open in Orca
            </button>
          ) : null}
        </div>
      </div>
      <div className="fm-file-body">
        <Suspense fallback={<div className="fm-file-empty fm-file-empty--quiet">Loading…</div>}>{body}</Suspense>
        {editable?.markdown && reading.markdownReviewNotes && reviewNotes && <Suspense fallback={null}>
          <MarkdownReviewNotes workspace={editable.workspace} path={editable.relativePath} line={line} spellcheck={reading.markdownSpellcheck} />
        </Suspense>}
      </div>
      {confirmEdit && editable && <ActionConfirm pending={{ action: { label: 'Edit file' }, trigger: confirmEdit,
        question: reading.autoSave ? `Auto-save edits to “${editable.name}”?` : `Edit “${editable.name}”?`, cancelLabel: 'Cancel' }}
        destructive={false} onClose={() => setConfirmEdit(undefined)} onConfirm={event => {
          if (!event.nativeEvent.isTrusted) return;
          setEditor({ file: editable, options: reading, trigger: confirmEdit });
          setConfirmEdit(undefined);
        }} />}
      {editor && <Suspense fallback={null}><FileTextEditor file={editor.file} options={editor.options} close={() => {
        const trigger = editor.trigger;
        setEditor(undefined);
        requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
      }} /></Suspense>}
    </div>
  );
}

function DefaultAppButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="fm-file-button" onClick={onClick}>
      <ArrowSquareOut aria-hidden />
      Open with default app
    </button>
  );
}

/** A rendered markdown file's links and images: relative ones from the file's own folder, through the same
 *  read rule; a link to a file opens it beside the chat, a web link in a new tab; nothing navigates the page. An image
 *  is read `via` this file, which names it (frames in a hidden folder). A picture from the web is a link, never loaded,
 *  as in a chat (web-pictures.ts); a file on another computer isn't reached from here, as a link or as a picture. */
export function markdownFileHost(sessionId: string, filePath: string, onOpenFile?: (path: string) => void): MarkdownViewHost {
  const components: Components = {
    a: ({ href, children }) => {
      const local = href ? resolveFileRelative(filePath, href) : null;
      const web = typeof href === 'string' && /^https?:\/\//i.test(href);
      const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
        if (web || (href ?? '').startsWith('#')) return;
        event.preventDefault();
        if (local && onOpenFile) onOpenFile(local.path);
      };
      return (
        <a
          href={web || (href ?? '').startsWith('#') ? href : undefined}
          target={web ? '_blank' : undefined}
          rel={web ? 'noopener noreferrer' : undefined}
          onClick={onClick}
          role={!web && local ? 'link' : undefined}
          tabIndex={!web && local ? 0 : undefined}
          className="text-[var(--text-primary)] underline decoration-[var(--text-tertiary)] underline-offset-2 transition-colors hover:decoration-[var(--text-primary)]"
          data-file-link={local?.path}
        >
          {children}
        </a>
      );
    },
    img: ({ src, alt }) => {
      const local = typeof src === 'string' ? resolveFileRelative(filePath, src) : null;
      const url = local ? fileRawUrl(sessionId, local.path, undefined, filePath) : typeof src === 'string' && /^(?:https?|data):/i.test(src) ? src : undefined;
      return url ? <img src={url} alt={alt ?? ''} className="fm-file-markdown-image" /> : <span>{alt}</span>;
    },
  };
  // Keep file: and relative destinations for the components above (react-markdown's default drops unknown schemes).
  return { components, urlTransform: (url) => url, rehypePlugins: [[webPictureLinks, { shares: false }]] };
}
