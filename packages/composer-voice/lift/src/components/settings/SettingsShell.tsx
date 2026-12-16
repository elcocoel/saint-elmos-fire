// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Web emulation of `ConstellationSettingsShell`: a left navigation rail (app
 * family label + section items), a divider, and a scrolling detail pane with the
 * selected-section header, an optional feedback banner, and the content slot.
 * Shape mirrors the Swift shell; the item list is generated from the manifest.
 */
import type { ReactNode } from 'react';

import type { HealthTone, RenderedSection } from '@/lib/domain/settings';
import { SettingsIcon } from './icons';
import { FeedbackBanner } from './SettingsPrimitives';

export type ShellItem = { key: string; title: string; icon: string };

export function SettingsSectionHeader({
  section,
  action,
}: {
  section: RenderedSection;
  action?: ReactNode;
}) {
  return (
    <header className="settings-shell-header mb-6 flex items-start justify-between gap-4">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[var(--text-primary)]">{section.title}</h1>
        <p className="mt-1 max-w-reading text-sm leading-relaxed text-[var(--text-secondary)]">{section.headerCopy}</p>
      </div>
      {action}
    </header>
  );
}

export function SettingsShell({
  appFamilyLabel,
  items,
  selectedKey,
  onSelect,
  section,
  feedback,
  headerAction,
  presentation = 'page',
  children,
}: {
  appFamilyLabel: string;
  items: ShellItem[];
  selectedKey: string;
  onSelect: (key: string) => void;
  section: RenderedSection;
  feedback: { message: string; tone: HealthTone } | null;
  headerAction?: ReactNode;
  presentation?: 'page' | 'popup';
  children: ReactNode;
}) {
  return (
    <div
      className={[
        'settings-shell flex min-h-[600px] w-full overflow-hidden transition-colors',
        presentation === 'popup'
          ? 'settings-shell--popup'
          : 'rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)]',
        presentation === 'popup' ? 'se-floating-surface__fill' : '',
        presentation === 'popup' ? 'se-floating-surface__split' : '',
      ].join(' ')}
    >
      <nav
        className={[
          'settings-shell-nav w-[var(--composition-rail-min)] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--surface-muted)] p-4 transition-colors',
          presentation === 'popup' ? 'se-floating-surface__side-pane' : '',
        ].join(' ')}
      >
        <div className="settings-shell-family mb-3 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">{appFamilyLabel}</div>
        <ul className="settings-shell-items flex flex-col gap-0.5">
          {items.map((item) => {
            const active = item.key === selectedKey;
            return (
              <li key={item.key}>
                <button
                  type="button"
                  onClick={() => onSelect(item.key)}
                  className={`settings-shell-item flex w-full items-center gap-2 rounded-md px-3 py-2 text-left font-display text-heading-sm transition-colors ${
                    active
                      ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-control ring-1 ring-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <SettingsIcon name={item.icon} className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div
        className={[
          'settings-shell-content flex-1 overflow-y-auto',
          presentation === 'popup' ? 'se-floating-surface__main-pane' : '',
        ].join(' ')}
      >
        <div className="settings-shell-content-inner mx-auto max-w-[var(--composition-settings-content)] p-6">
          <SettingsSectionHeader section={section} action={headerAction} />
          {feedback && (
            <div className="mb-5">
              <FeedbackBanner message={feedback.message} tone={feedback.tone} />
            </div>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}
