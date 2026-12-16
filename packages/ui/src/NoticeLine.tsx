// fire host file: a line, the notice that informs in one place (overlay.css .fm-line): its words and a
// close ×; Escape and a press outside close it too (@elmo/ui/dismiss). No heading.
'use client';

import { useRef, type ReactNode } from 'react';
import { useDismiss } from './dismiss';
import { CloseButton } from './CloseButton';

export function NoticeLine({ children, onClose, tone, className = '', actions }: {
  children: ReactNode;
  onClose: () => void;
  tone?: 'error';
  className?: string;
  /** The line's own actions, before its ×. */
  actions?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useDismiss(true, onClose, [root]);
  return (
    <div ref={root} role={tone === 'error' ? 'alert' : 'status'} className={['fm-line', className].filter(Boolean).join(' ')} data-tone={tone}>
      <p className="fm-line-text">{children}</p>
      {actions}
      <CloseButton onClose={onClose} small />
    </div>
  );
}
