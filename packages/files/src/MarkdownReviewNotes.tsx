import { useEffect, useRef, useState } from 'react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { workspaceEditCall } from './workspace-edit';
import './file-edit.css';

type ReviewNote = {
  id: string; worktreeId: string; filePath: string; source?: 'markdown' | 'diff'; lineNumber: number;
  body: string; side: 'modified'; createdAt: number;
};

type Worktree = { worktree?: { diffComments?: ReviewNote[] } };
async function readNotes(workspace: string, signal?: AbortSignal) {
  const result = await workspaceEditCall<Worktree>(workspace, 'reviewNotes.list', {}, signal);
  if (!result?.worktree) throw new Error('Review notes are unavailable.');
  return result.worktree.diffComments ?? [];
}

export default function MarkdownReviewNotes({ workspace, path, line, spellcheck }: {
  workspace: string; path: string; line?: number | null; spellcheck: boolean;
}) {
  const [notes, setNotes] = useState<ReviewNote[]>();
  const [number, setNumber] = useState(line ?? 1);
  const [body, setBody] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ trigger: HTMLButtonElement; note: ReviewNote }>();
  const noteId = useRef<string>();
  const folder = workspace.startsWith('folder:');
  useEffect(() => {
    const controller = new AbortController();
    void readNotes(workspace, controller.signal).then(value => {
      if (!controller.signal.aborted) setNotes(value);
    }, error => { if (!controller.signal.aborted) setFeedback(error.message); });
    return () => controller.abort();
  }, [workspace]);

  async function save(note: ReviewNote) {
    setBusy(true);
    setFeedback('');
    try {
      const existing = await readNotes(workspace);
      if (!existing.some(row => row.id === note.id)) await workspaceEditCall(workspace, 'reviewNotes.save', {
        diffCommentsBase: existing, diffComments: [...existing, note],
      });
      const readback = await readNotes(workspace);
      if (!readback.some(row => row.id === note.id && row.body === note.body)) throw new Error('Orca could not confirm the review note.');
      setNotes(readback);
      setBody('');
      noteId.current = undefined;
    } catch (error) { setFeedback(error instanceof Error ? error.message : 'Could not save the review note.'); }
    finally { setBusy(false); }
  }

  const visible = notes?.filter(note => note.filePath === path && note.source === 'markdown');
  return <section className="fm-markdown-review-notes" aria-label="Review notes">
    <h3>Review notes</h3>
    {!notes && !feedback && <p role="status">Reading review notes…</p>}
    {visible?.length === 0 && <p>No review notes.</p>}
    {visible?.map(note => <p key={note.id}><strong>Line {note.lineNumber}</strong> {note.body}</p>)}
    {notes && !folder && <div className="fm-markdown-review-form" data-surface-human-only="">
      <label>Line <input type="number" min={1} step={1} aria-label="Review line" disabled={busy}
        value={number || ''} onChange={event => { setNumber(event.target.valueAsNumber || 0); noteId.current = undefined; }} /></label>
      <textarea aria-label="Review note" value={body} rows={2} maxLength={5000} spellCheck={spellcheck} disabled={busy}
        onChange={event => { setBody(event.target.value); noteId.current = undefined; }} />
      <button type="button" className="fm-overlay-control" disabled={busy || !body.trim() || !Number.isSafeInteger(number) || number < 1}
        onClick={event => {
          if (!event.nativeEvent.isTrusted) return;
          noteId.current ??= crypto.randomUUID();
          setPending({ trigger: event.currentTarget, note: { id: noteId.current, worktreeId: workspace, filePath: path,
            source: 'markdown', lineNumber: number, body: body.trim(), side: 'modified', createdAt: Date.now() } });
        }}>Add note</button>
    </div>}
    {folder && <p>Adding notes requires a Git worktree.</p>}
    {feedback && <p role="alert">{feedback}</p>}
    {pending && <ActionConfirm pending={{ action: { label: 'Add note' }, trigger: pending.trigger,
      title: `Line ${pending.note.lineNumber}`, preview: pending.note.body, cancelLabel: 'Cancel' }} destructive={false}
      onClose={() => setPending(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setPending(undefined);
        void save(pending.note);
      }} />}
  </section>;
}
