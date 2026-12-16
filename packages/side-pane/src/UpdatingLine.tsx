// The window while Fire restarts or reloads into an update (update-link.ts, applyUpdate's `updating`): the page's own
// background over everything, and one plain line in the centre, until the new page takes its place. Nothing to press.
'use client';

import { createPortal } from 'react-dom';
import { UPDATING_LINE } from './update-link';

export function UpdatingLine() {
  return createPortal(
    <div className="fm-updating" role="status" aria-live="polite" data-updating="">
      <p className="fm-updating-line">{UPDATING_LINE}</p>
    </div>,
    document.body,
  );
}
