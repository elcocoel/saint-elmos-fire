'use client';

import { useRef, type CSSProperties, type ReactNode } from 'react';
import { SidebarSimple } from '@phosphor-icons/react';
import { Tooltip } from '@elmo/ui/Tooltip';
import { PanelBody, PanelSash, PanelSurface } from './panel-parts';
import { usePanelSize } from './panel-width';
import { usePhone } from './phone';
import { usePhoneSheet } from './phone-sheet';

/** Fire mirrors the icon in CSS for WebKit (bot-page.css). */
export function SidePanelToggle({ label, open, onPress, ...marker }: {
  label: string;
  open: boolean;
  onPress: () => void;
  'data-bot-page-toggle'?: string;
}) {
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className="fm-bot-page-button" aria-label={label} aria-pressed={open} {...marker}
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onPress(); }}>
        <SidebarSimple aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

type FrameProps = {
  open: boolean;
  children: ReactNode;
  /** A window with its own layout sizes both edges together and supplies its own surface. */
  sash: ReturnType<typeof usePanelSize>['sash'];
  'data-bot-page'?: string;
};

type StandaloneProps = {
  open: boolean;
  title: string;
  icon?: ReactNode;
  onClose: () => void;
  sheetSide?: 'left' | 'right';
  children: ReactNode;
};

/** The right edge of a flex row. On a phone the standalone panel becomes Fire's sheet.
 * Keep it mounted and set open so the sheet can slide back out. Styles come from shell.css and @elmo/ui/overlay.css. */
export function SidePanel(props: StandaloneProps | FrameProps) {
  return 'sash' in props ? <PanelFrame {...props} /> : <StandalonePanel {...props} />;
}

function PanelFrame({ open, children, sash, ...marker }: FrameProps) {
  if (!open) return null;
  return (
    <div className="fm-context-frame" {...marker}>
      {children}
      <PanelSash axis="row" side="end" size="tools-width" {...sash('tools-width', 'row', 'end')} />
    </div>
  );
}

function StandalonePanel({ open, title, icon, onClose, sheetSide, children }: StandaloneProps) {
  const shell = useRef<HTMLDivElement>(null);
  const size = usePanelSize(shell);
  const phone = usePhone();
  const sheet = usePhoneSheet(phone && open, onClose, sheetSide);
  const surface = (
    <PanelSurface contextual={!phone} label={title} title={title} icon={icon} onClose={onClose}>
      <PanelBody>{children}</PanelBody>
    </PanelSurface>
  );
  return (
    <div ref={shell} className="fm-shell" data-standalone-panel="" style={size.style as CSSProperties}
      {...(phone ? sheet.root : {})}>
      {phone ? <>{surface}{sheet.scrim}</> : <PanelFrame open={open} sash={size.sash}>{surface}</PanelFrame>}
    </div>
  );
}
