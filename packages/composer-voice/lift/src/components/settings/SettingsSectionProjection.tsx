// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import type { ReactNode } from 'react';
import type { RenderedSection } from '@/lib/domain/settings';
import { FloatingSurface } from '@/shared/web-ui';
import { SettingsSectionHeader } from './SettingsShell';

const SECTION_PROJECTION_SIZE = {
  width: 760, // token-exempt -- persisted interactive surface geometry
  height: 720, // token-exempt -- persisted interactive surface geometry
};

/** One Settings section, projected without inventing a second navigation shell. */
export function SettingsSectionProjection({
  surfaceId,
  title,
  section,
  onDismiss,
  children,
  className,
}: {
  surfaceId: string;
  title: string;
  section: RenderedSection;
  onDismiss: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <FloatingSurface
      surfaceId={surfaceId}
      title={title}
      initialSize={SECTION_PROJECTION_SIZE}
      constraints={{ minWidth: 520, minHeight: 460, maxWidth: 960, maxHeight: 820 }}
      onDismiss={onDismiss}
      className={['settings-popup-surface se-settings-section-projection', className]
        .filter(Boolean)
        .join(' ')}
      bodyClassName="se-settings-section-projection-body"
    >
      <div className="se-settings-section-projection-content">
        <SettingsSectionHeader section={section} />
        {children}
      </div>
    </FloatingSurface>
  );
}
