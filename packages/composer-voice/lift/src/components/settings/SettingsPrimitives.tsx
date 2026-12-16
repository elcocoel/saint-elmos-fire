// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Web emulation of the Ricasso settings containers (Control Boundary: Ricasso
 * owns containers, the platform owns leaf controls). These mirror, 1:1, the
 * Swift `ConstellationSettingsCard` / `…Row` / `…StatusPill` / `…ReadinessPill`
 * / `ProfileCard` shapes — light PitchColorway register: neutral surfaces,
 * status = emerald/amber/red/neutral, Syne uppercase-tracked pills.
 */
import type { ReactNode } from 'react';

import type { HealthTone, RenderedControl, RenderedRow } from '@/lib/domain/settings';
import { ConnectorToggle, TactilePanel } from '@/shared/web-ui';
import { SettingsIcon } from './icons';

const TONE: Record<HealthTone, { text: string; border: string; dot: string; bg: string }> = {
  ok: { text: 'text-[var(--health-ok-text)]', border: 'border-[var(--health-ok-border)]', dot: 'bg-[var(--health-ok-solid)]', bg: 'bg-[var(--health-ok-surface)]' },
  warn: { text: 'text-[var(--health-warn-text)]', border: 'border-[var(--health-warn-border)]', dot: 'bg-[var(--health-warn-solid)]', bg: 'bg-[var(--health-warn-surface)]' },
  error: { text: 'text-[var(--health-error-text)]', border: 'border-[var(--health-error-border)]', dot: 'bg-[var(--health-error-solid)]', bg: 'bg-[var(--health-error-surface)]' },
  unknown: { text: 'text-[var(--text-secondary)]', border: 'border-[var(--border)]', dot: 'bg-[var(--text-tertiary)]', bg: 'bg-[var(--background)]' },
};

export function StatusPill({ title, tone }: { title: string; tone: HealthTone }) {
  const t = TONE[tone];
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 font-display text-label uppercase tracking-wider ${t.text} ${t.border}`}
    >
      {title}
    </span>
  );
}

export function SettingsCard({
  title,
  icon,
  headingId,
  className,
  children,
}: {
  title: string;
  icon?: string;
  headingId?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <TactilePanel
      aria-labelledby={headingId}
      className={['settings-card overflow-hidden rounded-xl border', className].filter(Boolean).join(' ')}
    >
      <div className="settings-card__header border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="settings-card__title flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
            {icon ? <SettingsIcon name={icon} className="h-4 w-4 text-[var(--text-secondary)]" /> : null}
            <span id={headingId}>{title}</span>
          </div>
        </div>
      </div>
      <div className="settings-card__body px-4">
        {children}
      </div>
    </TactilePanel>
  );
}

/**
 * The original Settings row, extracted without changing its visual grammar so
 * auxiliary surfaces can use the same label / explanation / control rhythm.
 */
export function SettingsField({
  label,
  description,
  leading,
  children,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  leading?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={['settings-field flex items-start gap-3 py-3', className].filter(Boolean).join(' ')}>
      {leading}
      <div className="settings-field__copy min-w-0 flex-1">
        <div className="settings-field__label font-display text-sm font-medium text-[var(--text-primary)]">{label}</div>
        {description ? (
          <div className="settings-field__description mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            {description}
          </div>
        ) : null}
      </div>
      <div className="settings-field__control flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

export function ProfileCard({
  displayName,
  email,
  role,
  initials,
  avatarUrl,
}: {
  displayName: string;
  email?: string;
  role?: string;
  initials: string;
  avatarUrl?: string;
}) {
  return (
    <div className="flex items-center gap-3">
      {avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={avatarUrl} alt="" className="h-10 w-10 rounded-full object-cover" />
      ) : (
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface-muted)] font-display text-xs font-semibold text-[var(--text-secondary)]">
          {initials}
        </div>
      )}
      <div className="min-w-0">
        <div className="truncate font-display text-sm font-semibold text-[var(--text-primary)]">{displayName}</div>
        {email && <div className="truncate text-xs text-[var(--text-secondary)]">{email}</div>}
      </div>
      {role && <span className="ml-auto font-display text-label uppercase tracking-wider text-[var(--text-tertiary)]">{role}</span>}
    </div>
  );
}

function ControlView({
  control,
  onAction,
}: {
  control: RenderedControl;
  onAction: (actionId: string, providerId?: string, next?: boolean) => void;
}) {
  switch (control.kind) {
    case 'pill':
      return <StatusPill title={control.title} tone={control.tone} />;
    case 'text':
      return <span className="font-display text-xs text-[var(--text-secondary)]">{control.value}</span>;
    case 'link':
      return (
        <a
          href={control.href}
          target="_blank"
          rel="noreferrer"
          className="rounded-md border border-[var(--border)] bg-[var(--surface-card)] px-2.5 py-1 font-display text-heading-sm uppercase tracking-wider text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
        >
          {control.title}
        </a>
      );
    case 'button': {
      const styles =
        control.style === 'primary'
          ? 'border-[var(--border)] bg-[var(--action-primary)] text-[var(--action-primary-foreground)] hover:bg-[var(--action-primary-hover)]'
          : control.style === 'danger'
            ? 'border-[var(--health-error-border)] text-[var(--status-error)] hover:bg-[var(--health-error-surface)]'
            : 'border-[var(--border)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]';
      return (
        <button
          type="button"
          onClick={() => onAction(control.actionId, control.providerId)}
          className={`rounded-md border px-2.5 py-1 font-display text-heading-sm uppercase tracking-wider transition-colors ${styles}`}
        >
          {control.title}
        </button>
      );
    }
    case 'toggle':
      return (
        <ConnectorToggle
          on={control.checked}
          disabled={control.disabled}
          ariaLabel={control.checked ? 'Turn off' : 'Turn on'}
          onToggle={(next) => onAction(control.actionId, undefined, next)}
        />
      );
    case 'select':
      return (
        <select
          value={control.selectedValue}
          onChange={(event) => {
            const option = control.options.find((candidate) => candidate.value === event.target.value);
            if (option) onAction(option.actionId);
          }}
          className="min-w-[160px] rounded-md border border-[var(--border)] bg-[var(--surface-card)] px-3 py-2 font-display text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent)]"
        >
          {control.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case 'themeSelector':
      return <ThemeSelector control={control} onAction={onAction} />;
    case 'profile':
      return (
        <ProfileCard
          displayName={control.displayName}
          email={control.email}
          role={control.role}
          initials={control.initials}
          avatarUrl={control.avatarUrl}
        />
      );
  }
}

function ThemeSelector({
  control,
  onAction,
}: {
  control: Extract<RenderedControl, { kind: 'themeSelector' }>;
  onAction: (actionId: string, providerId?: string, next?: boolean) => void;
}) {
  return (
    <div className="w-full space-y-3">
      <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-0.5">
        {control.modes.map((mode) => {
          const active = mode.id === control.selectedMode;
          return (
            <button
              key={mode.id}
              type="button"
              data-testid={`settings-appearance-mode-${mode.id}`}
              onClick={() => onAction(mode.actionId)}
              className={[
                'rounded px-2.5 py-1 font-display text-heading-sm uppercase tracking-wider transition-colors',
                active ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-control' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              ].join(' ')}
            >
              {mode.label}
            </button>
          );
        })}
      </div>

      <div className="grid gap-2 md:grid-cols-3">
        {control.themes.map((theme) => {
          const active = theme.id === control.selectedThemeId;
          return (
            <button
              key={theme.id}
              type="button"
              data-testid={`settings-theme-${theme.id}`}
              onClick={() => onAction(theme.actionId)}
              className={[
                'rounded-lg border p-3 text-left transition-colors',
                active ? 'border-[var(--accent)] bg-[var(--surface-card)]' : 'border-[var(--border-subtle)] bg-[var(--surface-card)] hover:border-[var(--accent)]',
              ].join(' ')}
            >
              <div className="mb-2 flex gap-1">
                {theme.swatches.map((swatch) => (
                  <span
                    key={swatch}
                    className="h-5 w-5 rounded border border-[var(--border-subtle)]"
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </div>
              <div className="font-display text-sm font-medium text-[var(--text-primary)]">{theme.name}</div>
              <div className="mt-1 min-h-[42px] text-body-sm leading-relaxed text-[var(--text-secondary)]">{theme.description}</div>
              <div className="mt-2 font-display text-label uppercase tracking-wider text-[var(--text-secondary)]">
                {active ? control.selectedLabel : control.selectLabel}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsRow({
  row,
  onAction,
  children,
}: {
  row: RenderedRow;
  onAction: (actionId: string, providerId?: string, next?: boolean) => void;
  /** Inline extra content rendered under the row (e.g. the connect form). */
  children?: ReactNode;
}) {
  const profileControl = row.controls.find((c) => c.kind === 'profile');
  const themeControl = row.controls.find((c): c is Extract<RenderedControl, { kind: 'themeSelector' }> => c.kind === 'themeSelector');
  return (
    <div className={row.showDivider ? 'border-b border-[var(--border-subtle)]' : ''}>
      {profileControl ? (
        <div className="py-3">
          <ControlView control={profileControl} onAction={onAction} />
        </div>
      ) : themeControl ? (
        <div className="py-3">
          <div className="mb-3 flex items-start gap-3">
            <SettingsIcon name={row.icon} className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-medium text-[var(--text-primary)]">{row.label}</div>
              {row.description && <div className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">{row.description}</div>}
            </div>
          </div>
          <div className="pl-7">
            <ThemeSelector control={themeControl} onAction={onAction} />
          </div>
        </div>
      ) : (
        <SettingsField
          label={row.label}
          description={row.description}
          leading={<SettingsIcon name={row.icon} className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />}
        >
          {row.controls.map((control, idx) => (
            <ControlView key={idx} control={control} onAction={onAction} />
          ))}
        </SettingsField>
      )}
      {children}
    </div>
  );
}

export function ReadinessRow({
  title,
  description,
  tone,
  pillTitle,
  onOpen,
}: {
  title: string;
  description: string;
  tone: HealthTone;
  pillTitle: string;
  onOpen?: () => void;
}) {
  const t = TONE[tone];
  return (
    <div className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4">
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${t.dot}`} />
      <div className="min-w-0 flex-1">
        <div className="font-display text-sm font-semibold text-[var(--text-primary)]">{title}</div>
        {description && <div className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">{description}</div>}
      </div>
      <StatusPill title={pillTitle} tone={tone} />
      {onOpen && (
        <button
          type="button"
          onClick={onOpen}
          className="rounded-md border border-[var(--border)] bg-[var(--surface-card)] px-2.5 py-1 font-display text-heading-sm uppercase tracking-wider text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
        >
          Open
        </button>
      )}
    </div>
  );
}

export function FeedbackBanner({ message, tone }: { message: string; tone: HealthTone }) {
  const t = TONE[tone];
  return (
    <div className={`flex items-center gap-2 rounded-md px-3 py-2 ${t.bg}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${t.dot}`} />
      <span className={`font-display text-xs ${t.text}`}>{message}</span>
    </div>
  );
}
