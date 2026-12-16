import { createContext, useContext, useId, useLayoutEffect, useRef, type MouseEvent, type ReactNode, type Ref } from 'react';
import { CaretDown } from '@phosphor-icons/react';

const Sections = createContext(false);

/** Existing settings pages can also be sections of a category, without nested navigation or scrolling. */
export function SettingsSections({ children }: { children: ReactNode }) {
  return <Sections.Provider value>{children}</Sections.Provider>;
}

/** A settings page, or, inside SettingsSections, one section of a page: its heading, then (with `card`) its rows in one
 *  bordered card. */
export function SettingsPage({ title, titleId, navigation, children, actions, description, contentClass = '', pageClass = '', headingClass = '', scrollRef, footer, humanOnly, card }: {
  title: ReactNode; titleId?: string; navigation?: ReactNode; children: ReactNode; actions?: ReactNode; description?: ReactNode;
  contentClass?: string; pageClass?: string; headingClass?: string; scrollRef?: Ref<HTMLElement>; footer?: ReactNode; humanOnly?: boolean;
  /** The section's rows sit in one card (a section of a page only). */
  card?: boolean;
}) {
  const embedded = useContext(Sections);
  const generatedId = useId();
  const id = titleId ? titleId + (embedded ? generatedId : '') : generatedId;
  // `data-copy`: the head says something (a section title or a paragraph). Read from what it drew, before paint; the
  // stylesheet asks this, not `:not(:has(h2, p))`: in WebKit that rule made every paragraph added anywhere in the window
  // restyle it (focusing the other pane of a split: about 25 ms of a 55 ms frame).
  const head = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = head.current;
    if (node) node.toggleAttribute('data-copy', !!node.querySelector('h2, p'));
  });
  const heading = <header ref={head} className={`fm-settings-page-head ${headingClass}`}>
    {title && (embedded ? <h2 id={id}>{title}</h2> : <h1 id={id}>{title}</h1>)}
    {description}{actions}
  </header>;
  if (embedded) return <section ref={scrollRef} className={`fm-settings-page-group ${contentClass}`} aria-labelledby={title ? id : undefined} data-surface-human-only={humanOnly ? '' : undefined}>
    {heading}{card ? <div className="fm-settings-page-card fm-settings-section-card">{children}</div> : children}{footer}
  </section>;
  return <div className={`fm-settings-page-layout ${pageClass}`} data-surface-human-only={humanOnly ? '' : undefined}>
    <aside className="fm-settings-page-sidebar">{navigation}</aside>
    <section className="fm-settings-page-scroll" ref={scrollRef} aria-labelledby={id}>
      <div className={`fm-settings-page-content ${contentClass}`}>{heading}{children}</div>
    </section>
    {footer}
  </div>;
}

type RowIds = { labelId: string; helpId?: string };

/** One row of a settings card: its name, a short line on what it does (when the name alone doesn't say), and its
 *  control at the right. A control names itself (aria-label) and points at the line with `helpId`. */
export function SettingsRow({ label, description, htmlFor, labelId, className = '', humanOnly, children }: {
  label: ReactNode; description?: ReactNode; htmlFor?: string; labelId?: string; className?: string;
  /** Only the user changes it: agents reading the window see it but don't drive it. */
  humanOnly?: boolean;
  children?: ReactNode | ((ids: RowIds) => ReactNode);
}) {
  const generated = useId();
  const ids: RowIds = { labelId: labelId ?? generated + '-label', helpId: description ? generated + '-help' : undefined };
  return <div className={`fm-setting-row fr-row ${className}`} data-surface-human-only={humanOnly ? '' : undefined}>
    <span className="fr-row-text">
      {htmlFor ? <label id={ids.labelId} className="fr-row-name" htmlFor={htmlFor}>{label}</label>
        : <span id={ids.labelId} className="fr-row-name">{label}</span>}
      {description && <span id={ids.helpId} className="fr-row-detail">{description}</span>}
    </span>
    {typeof children === 'function' ? children(ids) : children}
  </div>;
}

/** A row whose control is an on/off switch. */
export function SettingsSwitchRow({ label, description, checked, disabled, busy, humanOnly, onToggle }: {
  label: string; description?: ReactNode; checked: boolean; disabled?: boolean; humanOnly?: boolean;
  /** Read-only while a change is being saved (aria-disabled keeps it focusable). */
  busy?: boolean;
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return <SettingsRow label={label} description={description} humanOnly={humanOnly}>{({ helpId }) =>
    <button type="button" role="switch" className="fm-view-switch" aria-label={label} aria-describedby={helpId}
      aria-checked={checked} aria-disabled={busy || undefined} disabled={disabled}
      onClick={event => { if (!busy) onToggle(event); }}><span aria-hidden /></button>}
  </SettingsRow>;
}

/** What a fold's summary shows when the fold is a row of its card: its name, a short line, and its current value, drawn
 *  as the pickers are (the value and its chevron). */
export function SettingsFoldLabel({ label, description, value }: { label: ReactNode; description?: ReactNode; value?: ReactNode }) {
  return <>
    <span className="fr-row-text"><span className="fr-row-name">{label}</span>{description && <span className="fr-row-detail">{description}</span>}</span>
    {value !== undefined && <span className="fm-settings-fold-value"><span className="fm-picker-trigger-label">{value}</span>
      <CaretDown className="fm-picker-chevron" aria-hidden="true" /></span>}
  </>;
}
