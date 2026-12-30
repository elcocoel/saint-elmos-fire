// fire host file: a surface with a title has
// New chat's head: its icon and title, the faint line under it, the × in the corner. A surface without a title has
// only the ×, in its corner (CornerClose).
'use client';

import { useRef, type ReactNode } from 'react';
import { CloseButton } from './CloseButton';
import { useClearOfSigns } from './signs-edge';

export function SurfaceHead({ icon, title, onClose, id, children }: {
  icon: ReactNode;
  title: ReactNode;
  onClose?: () => void;
  id?: string;
  /** Tools beside the title (Refresh, a count), before the ×. */
  children?: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useClearOfSigns(bar);
  return (
    <div ref={bar} className="fm-window-head fm-surface-head">
      <h2 id={id} className="fm-window-title fm-surface-title">{icon}{title}</h2>
      {children}
      {onClose ? <CloseButton onClose={onClose} /> : null}
    </div>
  );
}

/** The × of a surface without a title, in its top corner. */
export function CornerClose({ onClose }: { onClose: () => void }) {
  return <span className="fm-corner-close"><CloseButton onClose={onClose} small /></span>;
}
