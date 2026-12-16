// fire host file: the close × (overlay.css .fm-close). Rule 6: the big × only on windows and titled
// panels with a head; lines, notices and small untitled surfaces take the small one.
'use client';

import { X } from '@phosphor-icons/react';

export function CloseButton({ onClose, label = 'Close', small = false }: { onClose: () => void; label?: string; small?: boolean }) {
  return (
    <button type="button" className={small ? 'fm-close fm-close--small' : 'fm-close'} aria-label={label} title={label} onClick={onClose}>
      <X aria-hidden="true" focusable="false" />
    </button>
  );
}
