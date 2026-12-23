// Shared by the window's layout and the standalone panel.
import type { CSSProperties, ReactNode } from 'react';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import type { usePanelSize } from './panel-width';

export function PanelSurface({ contextual, label, home, section, title, icon, onClose, children }: {
  contextual?: boolean;
  label: string;
  home?: string;
  section?: string;
  title?: string;
  icon?: ReactNode;
  onClose?: () => void;
  children: ReactNode;
}) {
  return (
    <aside className={contextual ? 'fm-context-panel fm-home-section' : 'fm-sidebar fm-home-section'} aria-label={label}
      data-home={home} data-home-section-view={section}>
      {title !== undefined && <SurfaceHead icon={icon} title={title} onClose={onClose} />}
      {children}
    </aside>
  );
}

export function PanelBody({ ownsHeader, children }: { ownsHeader?: boolean; children: ReactNode }) {
  return <div className="fm-home-section-body" data-owns-header={ownsHeader}>{children}</div>;
}

export function PanelSash({ axis, side, size, style, ...handlers }: ReturnType<ReturnType<typeof usePanelSize>['sash']> & {
  axis: 'row' | 'column';
  side: 'start' | 'end';
  size: 'panel-width' | 'panel-height' | 'tools-width';
  style?: CSSProperties;
}) {
  return (
    <span className="fm-sash" aria-hidden="true" title="Drag to resize"
      data-sash-axis={axis} data-sash-side={side} data-sash-size={size} style={style} {...handlers}>
      <span className="fm-sash-line" />
    </span>
  );
}
