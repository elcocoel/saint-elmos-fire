import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { type ReadingPreferences } from '@elmo/ui/reading-preferences';
import { useEditorSettings } from './editor-settings';
import { applySourceChanges, readEditableFile, saveEditableFile, sourceEditorText, SourceHistory } from './workspace-edit';
import './file-edit.css';

const MonacoViewer = lazy(() => import('./orca/components/editor/MonacoViewer'));
const markdownExtensions = [StarterKit.configure({ link: { openOnClick: false }, underline: false, trailingNode: false }), Markdown];

type Confirm = { trigger: HTMLButtonElement; action: 'Save' | 'Discard edits' };
type WorkspaceFile = { workspace: string; path: string; relativePath: string; name: string; markdown: boolean };

function RichEditor({ content, spellcheck, change, ready }: {
  content: string; spellcheck: boolean; change: (text: string) => void; ready: (reversible: boolean) => void;
}) {
  const finalNewline = useRef(content.endsWith('\n'));
  const serialize = (text: string) => finalNewline.current && !text.endsWith('\n') ? text + '\n' : text;
  const editor = useEditor({
    extensions: markdownExtensions, immediatelyRender: false, editable: false, content, contentType: 'markdown',
    editorProps: { attributes: { spellcheck: String(spellcheck), class: 'fm-rich-file', role: 'textbox', 'aria-label': 'Markdown text', 'aria-multiline': 'true' } },
    onCreate: ({ editor }) => {
      const reversible = serialize(editor.getMarkdown()) === content;
      if (reversible) editor.setEditable(true, false);
      ready(reversible);
    },
    onUpdate: ({ editor }) => change(serialize(editor.getMarkdown())),
  });
  return <EditorContent editor={editor} />;
}

export default function FileTextEditor({ file, options, close }: {
  file: WorkspaceFile; options: ReadingPreferences; close: () => void;
}) {
  const [base, setBase] = useState<string>();
  const [draft, setDraft] = useState('');
  const draftText = useRef('');
  const pendingSource = useRef<{ content?: string; model: string; revision: number }>();
  const history = useRef<SourceHistory>();
  const sourceValid = useRef(true);
  const [sourceBroken, setSourceBroken] = useState(false);
  const [problem, setProblem] = useState('');
  const [formatNote, setFormatNote] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rich, setRich] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  const dialog = useRef<HTMLDialogElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const settings = useEditorSettings();
  const dirty = base !== undefined && draft !== base;

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void readEditableFile(file.workspace, file.relativePath, controller.signal).then(content => {
      if (!controller.signal.aborted) {
        setBase(content);
        draftText.current = content;
        setDraft(content);
      }
    }, error => { if (!controller.signal.aborted) setProblem(String(error.message || error)); });
    return () => controller.abort();
  }, [file.workspace, file.relativePath]);

  useEffect(() => {
    if (!dirty && !busy && !sourceBroken) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy, sourceBroken]);

  const save = useCallback(async () => {
    if (base === undefined || base === draft || inFlight.current || !sourceValid.current || pendingSource.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem('');
    try {
      await saveEditableFile(file.workspace, file.relativePath, base, draft);
      setBase(draft);
      setSaved(true);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The file could not be saved.');
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }, [base, draft, file.workspace, file.relativePath]);

  useEffect(() => {
    if (!options.autoSave || !dirty || busy || problem || sourceBroken || confirm) return;
    const timer = window.setTimeout(() => void save(), options.autoSaveDelayMs);
    return () => window.clearTimeout(timer);
  }, [options.autoSave, options.autoSaveDelayMs, dirty, busy, problem, sourceBroken, confirm, save]);

  // Save File's key runs this (the window as data): it asks, and the user answers. The edit is the user's own.
  useScopedCommands('file editor', dialog, {
    'editor.save': { description: 'Ask the user to save the edited file (Save File). The user’s own.', userOnly: 'Only the user saves an edited file.',
      run: () => {
        if (!(dirty && !busy && sourceValid.current && saveButton.current)) return fail('unavailable', 'There is nothing to save.');
        setConfirm({ trigger: saveButton.current, action: 'Save' });
        return ok({ said: 'Fire asks whether to save.' });
      } },
  });

  function change(text: string) {
    draftText.current = text;
    setDraft(text);
    setSaved(false);
  }

  function tryClose() {
    if (inFlight.current) return;
    if ((dirty || sourceBroken) && doneButton.current) setConfirm({ trigger: doneButton.current, action: 'Discard edits' });
    else close();
  }

  return <dialog className="fm-file-edit-dialog" ref={dialog} aria-label={`Edit ${file.name}`} data-surface-human-only=""
    onCancel={event => { event.preventDefault(); if (!confirm) tryClose(); }}>
    <header>
      <h2>{file.name}</h2>
      {file.markdown && base !== undefined && <button className="fm-overlay-control" type="button" aria-pressed={rich} disabled={sourceBroken}
        onClick={() => { setFormatNote(''); setRich(value => !value); }}>{rich ? 'Source' : 'Rich text'}</button>}
      <button className="fm-overlay-control" type="button" ref={saveButton} disabled={!dirty || busy || sourceBroken}
        onClick={event => { if (event.nativeEvent.isTrusted) setConfirm({ trigger: event.currentTarget, action: 'Save' }); }}>Save</button>
      <button className="fm-overlay-control" type="button" ref={doneButton} disabled={busy} onClick={tryClose}>Done</button>
    </header>
    {sourceBroken ? <p role="alert">Undo to restore the draft’s original line endings.</p> : problem ? <p role="alert">{problem}</p> : <p role="status">{base === undefined ? 'Reading file…' : busy ? 'Saving…' : dirty ? 'Unsaved' : saved ? 'Saved' : formatNote}</p>}
    {base !== undefined && <div className="fm-file-edit-body">
      {rich ? <RichEditor content={draft} change={change} spellcheck={options.markdownSpellcheck} ready={reversible => {
        if (!reversible) { setRich(false); setFormatNote('Use Source to edit this Markdown file.'); }
      }} /> : <Suspense fallback={<p>Opening editor…</p>}>
        <MonacoViewer filePath={file.path} modelPath={`fire-edit:${encodeURIComponent(file.workspace)}:${encodeURIComponent(file.path)}`}
          content={sourceEditorText(draft)} relativePath={file.relativePath} settings={settings} wordWrap={settings.wordWrap}
          onEditStart={revision => {
            history.current = new SourceHistory();
            history.current.remember(revision, draftText.current);
          }}
          onEdit={(text, event, revision) => {
            const previous = pendingSource.current;
            const restoring = event.isUndoing || event.isRedoing;
            const original = previous ? previous.content : sourceValid.current ? draftText.current : undefined;
            const content = restoring ? history.current?.restore(revision, text)
              : original === undefined ? undefined : applySourceChanges(original, event.changes);
            pendingSource.current = { content, model: text, revision };
            if (previous) return;
            // Monaco may emit several ranges for one input. Its value already includes the full input.
            queueMicrotask(() => {
              const next = pendingSource.current!;
              pendingSource.current = undefined;
              const valid = next.content !== undefined && sourceEditorText(next.content) === next.model;
              sourceValid.current = valid;
              setSourceBroken(!valid);
              if (!valid || next.content === undefined) return;
              history.current?.remember(next.revision, next.content);
              change(next.content);
            });
          }} />
      </Suspense>}
    </div>}
    {confirm && <ActionConfirm pending={{ action: { label: confirm.action }, trigger: confirm.trigger, title: file.name, cancelLabel: 'Cancel' }}
      portal={dialog.current ?? undefined} destructive={confirm.action === 'Discard edits'} onClose={() => setConfirm(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setConfirm(undefined);
        if (confirm.action === 'Save') void save();
        else close();
      }} />}
  </dialog>;
}
