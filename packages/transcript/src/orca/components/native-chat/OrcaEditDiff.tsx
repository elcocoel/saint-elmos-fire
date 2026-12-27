// Fire host file: an agent's edits in Fire's chat, Orca's structure in Fire's look.
//
// Structure from stablyai/orca @ ccd4592 (MIT License, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):
//   src/renderer/src/components/native-chat/tools/diffs/NativeChatTurnDiffRollup.tsx (the "N changed files +a −d" card
//   under the reply, one row per file, each opening to its edits' diffs, "Show N more" past 20 files, "Partial diff");
//   tools/diffs/NativeChatDiffCard.tsx (an edit line opening to its diff).
// The look is Fire's: every diff is the lifted DiffView (shared/transcript-widgets/DiffView.tsx, read-only, as Source
// Control draws it), the card is Fire's panel with Source Control's row and counts. A diff the page holds only in part
// offers "Show full diff", read through the engine as command output's "Show full output" is.
'use client';

import './edit-diff.css';

import { useMemo, useState } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import { DiffView } from '@/shared/transcript-widgets/DiffView';
import { TactilePanel } from '@/shared/web-ui';
import { readComposerItem } from '@elmo/orca-client/orca-composer';
import type { OrcaToolCall } from '../../shared/native-chat-tool-run';
import {
  completedEditDiff,
  editDiffFromPatch,
  ORCA_TURN_DIFF_FILE_LIMIT,
  type OrcaEditDiff,
  type OrcaTurnDiff,
  type OrcaTurnDiffFile,
  type PlannedChange,
} from '../../shared/native-chat-edit-diff';
import { RequestFact } from './prompts/RequestCard';

/** "+2 −2": Source Control's counts. */
export function OrcaDiffCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="fm-edit-counts" aria-label={`${added} added, ${removed} removed`}>
      {added > 0 || removed === 0 ? <span data-tone="add">+{added}</span> : null}
      {removed > 0 ? <span data-tone="remove">−{removed}</span> : null}
    </span>
  );
}

/** One edit's diff, read-only, with the way to its full patch or input when the page holds only part of it. */
export function OrcaEditDiffView({ call, edit, chat }: { call: OrcaToolCall; edit: OrcaEditDiff; chat?: string | null }) {
  const [full, setFull] = useState<OrcaEditDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const shown = full ?? edit;
  const load = async () => {
    if (!chat || !edit.full) return;
    setBusy(true);
    setFailed(false);
    try {
      const detail = await readComposerItem(chat, call.itemId, edit.full === 'input' ? 'input' : undefined);
      const next = completedEditDiff(call, edit, detail.text, detail.partial);
      if (!next) throw new Error();
      setFull(next);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fm-edit-diff">
      {shown.diff.files.length ? <DiffView path={shown.path} diff={shown.diff} /> : null}
      {shown.partial && !full && chat && edit.full ? (
        <button className="fm-picker-trigger" type="button" disabled={busy} onClick={() => void load()}>Show full diff</button>
      ) : shown.partial ? <span className="fm-edit-partial" role="status">Partial diff</span> : null}
      {failed ? <span role="status">Couldn’t load the full diff.</span> : null}
    </div>
  );
}

/** The files a request would change, before the user answers: each as the chat draws it once it is written. */
export function OrcaPlannedChanges({ changes }: { changes: readonly PlannedChange[] }) {
  const edits = useMemo(() => changes.flatMap((change) => {
    const edit = editDiffFromPatch(change.path, change.patch.head, change.patch.truncated);
    return edit ? [edit] : [];
  }), [changes]);
  return edits.map((edit) => (
    <div key={edit.path} className="fm-edit-diff">
      <RequestFact><code>{edit.path}</code></RequestFact>
      <DiffView path={edit.path} diff={edit.diff} />
      {edit.partial ? <span className="fm-edit-partial" role="status">Partial diff</span> : null}
    </div>
  ));
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function TurnDiffFileRow({ file, chat }: { file: OrcaTurnDiffFile; chat?: string | null }) {
  const [open, setOpen] = useState(false);
  const name = baseName(file.display);
  const directory = file.display.slice(0, file.display.length - name.length);
  return (
    <li className="fm-turn-diffs-file">
      <button type="button" className="fm-turn-diffs-row" aria-expanded={open} title={file.path}
        aria-label={`${file.display} +${file.added} −${file.removed}`} onClick={() => setOpen(!open)}>
        <CaretRight aria-hidden className="fm-turn-diffs-chevron" data-open={open || undefined} />
        <span className="fm-turn-diffs-name">{name}</span>
        <span className="fm-turn-diffs-directory"><span dir="ltr">{directory}</span></span>
        <OrcaDiffCounts added={file.added} removed={file.removed} />
      </button>
      {open ? (
        <div className="fm-turn-diffs-patches">
          {file.edits.map(({ call, edit }) => <OrcaEditDiffView key={call.itemId} call={call} edit={edit} chat={chat} />)}
        </div>
      ) : null}
    </li>
  );
}

/** Under a turn's reply: the files it changed, with line counts; each row opens to the same diffs as its edit lines. */
export function OrcaTurnDiffCard({ diff, chat }: { diff: OrcaTurnDiff; chat?: string | null }) {
  const [showAll, setShowAll] = useState(false);
  const files = useMemo(
    () => (showAll ? diff.files : diff.files.slice(0, ORCA_TURN_DIFF_FILE_LIMIT)),
    [diff.files, showAll],
  );
  const remaining = diff.files.length - files.length;
  const count = diff.files.length;
  return (
    <TactilePanel as="section" className="fm-turn-diffs overflow-hidden rounded-sm border" aria-label="Changed files">
      <div className="fm-turn-diffs-head">
        <span className="fm-turn-diffs-title">{count === 1 ? '1 changed file' : `${count} changed files`}</span>
        <OrcaDiffCounts added={diff.added} removed={diff.removed} />
        {diff.truncated ? <span className="fm-edit-partial">Partial diff</span> : null}
      </div>
      <ul className="fm-turn-diffs-files">
        {files.map((file) => <TurnDiffFileRow key={file.path} file={file} chat={chat} />)}
      </ul>
      {remaining > 0 ? (
        <button type="button" className="fm-turn-diffs-more" onClick={() => setShowAll(true)}>Show {remaining} more</button>
      ) : null}
    </TactilePanel>
  );
}
