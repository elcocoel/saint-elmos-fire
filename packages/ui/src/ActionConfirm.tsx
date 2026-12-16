'use client';

import { useId, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Tooltip } from '@elmo/ui/Tooltip';
import { CloseButton } from '@elmo/ui/CloseButton';
import { useDismiss } from '@elmo/ui/dismiss';

export function ActionConfirm({ pending, onClose, onConfirm, portal, destructive = true }: {
  pending: { action: { label: string }; trigger: HTMLElement; title?: string; question?: string; previewHint?: string; preview?: string; cancelLabel?: string };
  onClose: () => void;
  onConfirm: (event: MouseEvent<HTMLButtonElement>) => void;
  portal?: HTMLElement;
  destructive?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const questionId = useId();
  const { action, trigger, title, question, previewHint, preview } = pending;
  useDismiss(true, (how) => {
    onClose();
    if (how === 'escape') trigger.focus({ preventScroll: true });
  }, [root]);
  useLayoutEffect(() => {
    const dialog = root.current!;
    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const { width, height } = dialog.getBoundingClientRect();
      const gap = 8;
      const bounds = portal instanceof HTMLDialogElement ? portal.getBoundingClientRect() : null;
      const below = anchor.bottom + gap;
      const top = below + height + gap <= (bounds?.bottom ?? window.innerHeight) ? below : anchor.top - height - gap;
      dialog.style.top = `${Math.max(gap, top)}px`;
      dialog.style.left = `${Math.max((bounds?.left ?? 0) + gap, Math.min(anchor.left, (bounds?.right ?? window.innerWidth) - width - gap))}px`;
    };
    place();
    dialog.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [trigger, portal]);

  const detail = <span className="fm-status-confirm-preview" tabIndex={previewHint ? 0 : undefined}
    aria-description={previewHint}>{preview}</span>;
  return createPortal(
    <div ref={root} className="fm-close-confirm fm-world-confirm" tabIndex={-1}
      role="alertdialog" aria-label={action.label} aria-describedby={questionId}
      onClick={(event) => event.stopPropagation()}>
      <span id={questionId}>{question ?? (action.label + (title ? ` “${title}”` : '') + '?')}</span>
      {preview && (previewHint ? <Tooltip label={previewHint}>{detail}</Tooltip> : detail)}
      <button type="button" className={destructive ? "fm-overlay-control fm-overlay-control--danger" : "fm-overlay-control"} data-surface-human-only=""
        onClick={onConfirm}>{action.label}</button>
      <CloseButton small label={pending.cancelLabel} onClose={() => {
        onClose();
        trigger.focus({ preventScroll: true });
      }} />
    </div>,
    portal ?? document.body,
  );
}
