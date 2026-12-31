// fire host file: what Fire says in one place, in two shapes.
// NoticeBox: the box with its tone's icon, its words, then Copy and close, always in that order. It is the one look for
// "it went wrong": in the chat (OrcaNoticeRow), over the message box (NoticeLine with tone 'error') and under a message that
// was not sent. Its styles are the transcript's (@elmo/transcript/orca/native-chat-notices.css .fm-notice-line).
// NoticeLine: a line that informs (overlay.css .fm-line): its words and a close ×; Escape and a press outside close it too
// (@elmo/ui/dismiss). No heading.
'use client';

import { useRef, type ReactNode, type Ref } from 'react';
import { CopySimple, Info, Warning, WarningCircle, X, type Icon } from '@phosphor-icons/react';
import { useDismiss } from './dismiss';
import { CloseButton } from './CloseButton';

export type NoticeTone = 'warning' | 'error' | 'notice';

const TONE_ICONS: Record<NoticeTone, Icon> = {
  warning: Warning,
  error: WarningCircle,
  notice: Info,
};

/** Boxed with its icon when it has a tone; plain words when it has none. */
export function NoticeBox({ tone, children, actions, onCopy, onClose, below, className = '', role, boxRef }: {
  tone: NoticeTone | null;
  children: ReactNode;
  /** Its own actions, before Copy and close. */
  actions?: ReactNode;
  onCopy?: () => void;
  onClose?: () => void;
  /** Under its row: details, a refused action. */
  below?: ReactNode;
  className?: string;
  role?: 'alert' | 'status';
  boxRef?: Ref<HTMLDivElement>;
}) {
  const ToneIcon = tone ? TONE_ICONS[tone] : null;
  return (
    <div ref={boxRef} role={role} className={['fm-notice-line', className].filter(Boolean).join(' ')} data-tone={tone ?? undefined} data-boxed={ToneIcon ? '' : undefined}>
      <div className="fm-notice-line-row">
        {ToneIcon ? <ToneIcon aria-hidden="true" className="fm-notice-line-icon" /> : null}
        <p className="fm-notice-line-text">{children}</p>
        {actions}
        {onCopy && <button type="button" className="fm-transcript-action" title="Copy error" aria-label="Copy error" onClick={onCopy}><CopySimple aria-hidden /></button>}
        {onClose && <button type="button" className="fm-transcript-action" title="Close" aria-label="Close" onClick={onClose}><X aria-hidden /></button>}
      </div>
      {below}
    </div>
  );
}

export function NoticeLine({ children, onClose, tone, className = '', actions, onCopy }: {
  children: ReactNode;
  onClose: () => void;
  /** In the box above: 'error', it went wrong; 'notice', it asks or tells. Without one, the line. */
  tone?: 'error' | 'notice';
  className?: string;
  /** The line's own actions, before its ×. */
  actions?: ReactNode;
  onCopy?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useDismiss(true, onClose, [root]);
  if (tone) {
    return <NoticeBox boxRef={root} role={tone === 'error' ? 'alert' : 'status'} tone={tone} className={className} actions={actions} onCopy={onCopy} onClose={onClose}>{children}</NoticeBox>;
  }
  return (
    <div ref={root} role="status" className={['fm-line', className].filter(Boolean).join(' ')}>
      <p className="fm-line-text">{children}</p>
      {actions}
      <CloseButton onClose={onClose} small />
    </div>
  );
}
