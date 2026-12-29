// The parts of every settings and options screen: Fire's own pages, each connected app's, Orca's and the bots'.
// A screen is made of these and nothing else (tools/check-settings.mjs holds it).
// A page that is only settings is data: described.tsx draws it from its rows, the side pane's SettingsFormView from an
// app's description.
import {
  createContext, Fragment, forwardRef, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type FormEvent, type InputHTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref,
} from 'react';
import { ArrowClockwise, ArrowLeft, CaretDown, CaretRight, Check, X } from '@phosphor-icons/react';
import { createPortal } from 'react-dom';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { useDismiss } from '@elmo/ui/dismiss';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { RangeSlider } from '@elmo/ui/RangeSlider';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { Tooltip } from '@elmo/ui/Tooltip';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import './settings.css';

/** `data-*` hooks a part carries to its element. */
type Data = { [key: `data-${string}`]: string | undefined };
const human = (only?: boolean) => only ? '' : undefined;

// ── Page ────────────────────────────────────────────────────────────────────────────────────────────────────────

const Sections = createContext(false);

/** Existing settings pages can also be sections of a category, without nested navigation or scrolling. */
export function SettingsSections({ children }: { children: ReactNode }) {
  return <Sections.Provider value>{children}</Sections.Provider>;
}

/** Where the list of pages stood when its page went, and which list it was. */
let leftAt = { list: '', top: 0 };

/** The pages at the left. Every page draws them anew: the list stays where the user had it, with the page in view on it. */
function PageList({ children }: { children: ReactNode }) {
  const aside = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = aside.current;
    if (!node) return;
    const list = node.textContent ?? '';
    if (leftAt.list === list) node.scrollTop = leftAt.top;
    node.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    return () => { leftAt = { list, top: node.scrollTop }; };
  }, []);
  return <aside ref={aside} className="fm-settings-page-sidebar">{children}</aside>;
}

/** A settings page, or, inside SettingsSections, one section of a page: its heading, then (with `card`) its rows in one
 *  bordered card. */
export function SettingsPage({ title, titleId, navigation, children, actions, description, scrollRef, footer, humanOnly, card, fill, ...data }: {
  title: ReactNode; titleId?: string; navigation?: ReactNode; children: ReactNode; actions?: ReactNode; description?: ReactNode;
  scrollRef?: Ref<HTMLElement>; footer?: ReactNode; humanOnly?: boolean;
  /** The section's rows sit in one card (a section of a page only). */
  card?: boolean;
  /** What stands in the page draws its own head and scrolls itself (an app's list with its details). */
  fill?: boolean;
} & Data) {
  const embedded = useContext(Sections);
  const generatedId = useId();
  const id = titleId ? titleId + (embedded ? generatedId : '') : generatedId;
  // `data-copy`: what the head says, a section title or only a line. Read from what it drew, before paint; the
  // stylesheet asks this, not `:not(:has(h2, p))`: in WebKit that rule made every paragraph added anywhere in the window
  // restyle it (focusing the other pane of a split: about 25 ms of a 55 ms frame).
  const head = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = head.current;
    if (!node) return;
    const copy = node.querySelector('h2') ? 'title' : node.querySelector('p') ? 'line' : null;
    if (copy) node.setAttribute('data-copy', copy); else node.removeAttribute('data-copy');
  });
  const heading = <header ref={head} className="fm-settings-page-head">
    {title && (embedded ? <h2 id={id}>{title}</h2> : <h1 id={id}>{title}</h1>)}
    {typeof description === 'string' ? <p>{description}</p> : description}
    {actions && <div className="fm-settings-page-actions">{actions}</div>}
  </header>;
  if (embedded) return <section {...data} ref={scrollRef} className="fm-settings-page-group" aria-labelledby={title ? id : undefined}
    data-surface-human-only={human(humanOnly)}>
    {heading}{card ? <SettingsCard>{children}</SettingsCard> : children}{footer}
  </section>;
  return <div {...data} className="fm-settings-page-layout" data-surface-human-only={human(humanOnly)}>
    <PageList>{navigation}</PageList>
    {fill ? <div className="fm-settings-page-fill">{children}</div>
      : <section className="fm-settings-page-scroll" ref={scrollRef} aria-labelledby={id}>
        <div className="fm-settings-page-content">{heading}{children}</div>
      </section>}
    {footer}
  </div>;
}

/** The same page in a panel of its own (a bot's settings, an app's settings beside its list): a head with the way back,
 *  then the page. */
export function SettingsPanel({ title, icon, back, close, children, scrollRef, notice, actions, footer, busy, ...data }: {
  title?: ReactNode; icon?: ReactNode; children: ReactNode; scrollRef?: Ref<HTMLElement>;
  /** The way out: back to the page above, or close. */
  back?: () => void; close?: () => void;
  /** What stopped the last change, under the head. */
  notice?: ReactNode;
  /** At the head's right: what the last change came to, the refresh. */
  actions?: ReactNode;
  /** What waits to be applied, at the panel's foot. */
  footer?: ReactNode;
  busy?: boolean;
} & Data) {
  const id = useId();
  const leave = back ?? close;
  const leaveLabel = back ? 'Back' : 'Close settings';
  return <div {...data} className="fm-settings-root fm-settings-panel" aria-busy={busy || undefined}>
    <header className="fm-settings-panel-head">
      {leave && <Tooltip label={leaveLabel} side="bottom">
        <button type="button" className="fm-ws-action" aria-label={leaveLabel} data-settings-leave="" onClick={leave}>
          {back ? <ArrowLeft aria-hidden="true" /> : <X aria-hidden="true" />}</button>
      </Tooltip>}
      {icon}
      <h2 id={id}>{title}</h2>
      {actions}
    </header>
    {notice}
    <section className="fm-settings-page-scroll" ref={scrollRef} aria-labelledby={id}>
      <div className="fm-settings-page-content">{children}</div>
    </section>
    {footer}
  </div>;
}

/** A setting that needs a window of its own (a host's fields, a report to read before it is sent): over the page, with its
 *  own title and way out. `confirm` asks inside it, with the rest out of reach until it is answered. */
export function SettingsDialog({ title, icon, onClose, hold, confirm, footer, children, ...data }: {
  title: string; icon?: ReactNode; onClose: () => void; children: ReactNode;
  /** Something typed would be lost: a press outside doesn't close it. */
  hold?: boolean;
  /** Its answers, when what is over them can be long: they stay in view at its foot. */
  footer?: ReactNode;
  confirm?: Omit<Parameters<typeof ActionConfirm>[0], 'portal'>;
} & Data) {
  const frame = useRef<HTMLDialogElement>(null);
  const contents = useRef<HTMLDivElement>(null);
  const asked = useRef<HTMLElement>();
  const id = useId();
  const field = () => frame.current?.querySelector<HTMLElement>('input:not([readonly], [disabled], [hidden]), textarea:not([readonly], [disabled])');
  useLayoutEffect(() => {
    const dialog = frame.current!, opener = document.activeElement;
    dialog.showModal();
    field()?.focus({ preventScroll: true });
    return () => { dialog.close(); if (opener instanceof HTMLElement) opener.focus({ preventScroll: true }); };
  }, []);
  useLayoutEffect(() => {
    if (contents.current) contents.current.inert = !!confirm;
    if (confirm) { asked.current = confirm.pending.trigger; return; }
    if (!asked.current) return;
    asked.current.focus({ preventScroll: true });
    if (document.activeElement !== asked.current) field()?.focus({ preventScroll: true });
    asked.current = undefined;
  }, [!!confirm]);
  useDismiss(true, onClose, [frame], { outside: !hold });
  return createPortal(<dialog {...data} ref={frame} className="fm-window fm-settings-window" aria-labelledby={id} data-surface-human-only=""
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!confirm) onClose(); }}
    onClick={event => { if (!hold && event.target === event.currentTarget) onClose(); }}
    onKeyDown={event => {
      if (event.key !== 'Tab') return;
      const reach = [...event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled:not([hidden]), textarea:enabled, summary, a[href]')]
        .filter(control => !control.closest('[inert]') && control.getClientRects().length);
      const edge = event.shiftKey ? reach[0] : reach.at(-1);
      const active = document.activeElement as HTMLElement;
      if (reach.includes(active) && active !== edge) return;
      event.preventDefault();
      (event.shiftKey ? reach.at(-1) : reach[0])?.focus();
    }}>
    <div ref={contents} className="fm-settings-root">
      <SurfaceHead id={id} title={title} icon={icon} onClose={onClose} />
      <div className="fm-settings-page-content">{children}</div>
      {footer && <footer className="fm-settings-pending">{footer}</footer>}
    </div>
    {confirm && frame.current && <ActionConfirm {...confirm} portal={frame.current} />}
  </dialog>, document.body);
}

/** The pages or parts of a settings screen, at its left: one is open. */
export function SettingsNavigation({ label, items, code }: {
  label: string; code?: boolean;
  items: readonly { value: string; label: ReactNode; current: boolean; disabled?: boolean; open: (trigger: HTMLButtonElement) => void }[];
}) {
  return <nav className="fm-settings-page-links" aria-label={label}>
    {items.map(item => <button type="button" key={item.value} className="fm-overlay-item" aria-current={item.current ? 'page' : undefined}
      disabled={item.disabled} onClick={event => item.open(event.currentTarget)}>{code ? <code>{item.label}</code> : item.label}</button>)}
  </nav>;
}

/** The way back from a setting's own page: each page above it, then its name. */
export function SettingsCrumbs({ above, children }: { above: readonly { label: ReactNode; go: () => void }[]; children: ReactNode }) {
  return <span className="fm-settings-crumbs">
    {above.map((page, index) => <Fragment key={index}><SettingsTextButton onClick={page.go}>{page.label}</SettingsTextButton>{' › '}</Fragment>)}
    <span>{children}</span>
  </span>;
}

/** A group's rows in one bordered card, a hairline between them. */
export function SettingsCard({ children, label, ...data }: { children: ReactNode; label?: string } & Data) {
  return <div {...data} className="fm-settings-page-card" role={label ? 'group' : undefined} aria-label={label}>{children}</div>;
}

/** One group of a page: its name, a line on it, then its card. */
export function SettingsGroup({ title, icon, description, humanOnly, children, ...data }: {
  title?: ReactNode; icon?: ReactNode; description?: ReactNode; humanOnly?: boolean; children: ReactNode;
} & Data) {
  const id = useId();
  return <section {...data} className="fm-settings-page-group" aria-labelledby={title ? id : undefined} data-surface-human-only={human(humanOnly)}>
    {title && <h2 id={id} className="fm-surface-title fm-section-label">{icon}{title}</h2>}
    {description && <p>{description}</p>}
    <SettingsCard>{children}</SettingsCard>
  </section>;
}

// ── Row ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type RowIds = { labelId: string; helpId?: string };

/** One row of a card: its name, a short line on what it does (when the name alone doesn't say), and its control at the
 *  right. A control names itself (aria-label) and points at the line with `helpId`. */
export function SettingsRow({ label, description, mark, lead, htmlFor, labelId, stack, state, humanOnly, onSubmit, children, ...data }: {
  label: ReactNode; description?: ReactNode; htmlFor?: string; labelId?: string;
  /** Beside the name: a badge, a restart mark, where the value comes from. */
  mark?: ReactNode;
  /** Before the name: the app's icon, a picture. */
  lead?: ReactNode;
  /** The control needs the row's whole width and sits under the name (a list, a long text, the themes). */
  stack?: boolean;
  /** Why the value can't change here: managed, read-only, unavailable. */
  state?: string;
  /** Only the user changes it: agents reading the window see it but don't drive it. */
  humanOnly?: boolean;
  /** The row's control is a field with its own button (Add): Enter sends it. */
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  children?: ReactNode | ((ids: RowIds) => ReactNode);
} & Data) {
  const generated = useId();
  const ids: RowIds = { labelId: labelId ?? generated + '-label', helpId: description ? generated + '-help' : undefined };
  const name = htmlFor ? <label id={ids.labelId} className="fr-row-name" htmlFor={htmlFor}>{label}</label>
    : <span id={ids.labelId} className="fr-row-name">{label}</span>;
  const props = { ...data, className: `fm-settings-row fr-row${stack ? ' fr-row--stack' : ''}`, 'data-state': state,
    'data-surface-human-only': human(humanOnly) };
  const content = <>
    {lead && <span className="fm-settings-lead">{lead}</span>}
    <span className="fr-row-text">
      {mark ? <span className="fm-settings-name">{name}{mark}</span> : name}
      {description && <span id={ids.helpId} className="fr-row-detail">{description}</span>}
    </span>
    {typeof children === 'function' ? children(ids) : children}
  </>;
  return onSubmit ? <form {...props} noValidate onSubmit={onSubmit}>{content}</form> : <div {...props}>{content}</div>;
}

/** A small badge after a row's name: Recommended, Default, a size. */
export function SettingsBadge({ children, muted, tip }: { children: ReactNode; muted?: boolean; tip?: string }) {
  const badge = <span className="fm-settings-badge" data-tone={muted ? 'muted' : undefined} tabIndex={tip ? 0 : undefined}>{children}</span>;
  return tip ? <Tooltip label={tip} side="bottom">{badge}</Tooltip> : badge;
}

/** A small mark after a row's name that says what it means when asked: the app must restart, it can't change here. */
export function SettingsMark({ label, tip, children }: { label: string; tip: string; children: ReactNode }) {
  return <span className="fm-settings-mark" role="img" aria-label={label} title={tip}>{children}</span>;
}

/** Where a row's value comes from, after its name. */
export function SettingsSource({ children }: { children: ReactNode }) {
  return <span className="fm-settings-source">{children}</span>;
}

/** Several controls of one row, side by side. */
export function SettingsControls({ children, label }: { children: ReactNode; label?: string }) {
  return <span className="fm-settings-controls" role={label ? 'group' : undefined} aria-label={label}>{children}</span>;
}

/** One control with something under it: where the value stands, its reset, an error. */
export function SettingsControl({ children, meta, error, errorId, ...data }: {
  children: ReactNode; meta?: ReactNode; error?: ReactNode; errorId?: string;
} & Data) {
  return <div {...data} className="fm-settings-control">
    {children}
    {meta && <div className="fm-settings-meta">{meta}</div>}
    {error && <p id={errorId} role="alert" className="fm-settings-error">{error}</p>}
  </div>;
}

/** A value Fire shows but doesn't change here: text, never a control. A list shows a line per item. */
export function SettingsValue({ children, labelledBy, describedBy, code }: {
  children: ReactNode; labelledBy?: string; describedBy?: string; code?: boolean;
}) {
  const shown = (value: ReactNode) => code ? <code>{value}</code> : value;
  return <span className="fm-settings-value" aria-labelledby={labelledBy} aria-describedby={describedBy}>
    {Array.isArray(children) ? children.map((item, index) => <span className="fm-settings-line" key={index}>{shown(item)}</span>) : shown(children)}
  </span>;
}

// ── Controls ────────────────────────────────────────────────────────────────────────────────────────────────────

/** On or off. `busy` keeps it focusable while a change is being saved. */
export const SettingsSwitch = forwardRef<HTMLButtonElement, {
  label: string; checked: boolean; id?: string; labelledBy?: string; describedBy?: string; disabled?: boolean; busy?: boolean; humanOnly?: boolean;
  /** A value that can't change here is out of the keyboard's way. */
  skip?: boolean;
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
}>(function SettingsSwitch({ label, checked, id, labelledBy, describedBy, disabled, busy, humanOnly, skip, onToggle }, ref) {
  return <button ref={ref} id={id} type="button" role="switch" className="fm-view-switch" aria-label={labelledBy ? undefined : label}
    aria-labelledby={labelledBy} aria-describedby={describedBy} aria-checked={checked} aria-disabled={busy || undefined} disabled={disabled}
    tabIndex={skip ? -1 : undefined} data-setting-switch={label} data-surface-human-only={human(humanOnly)}
    onClick={event => { if (!busy) onToggle(event); }}><span aria-hidden /></button>;
});

/** A row whose control is an on/off switch. */
export function SettingsSwitchRow({ label, name, description, mark, checked, disabled, busy, humanOnly, onToggle, focus, ...data }: {
  label: string; description?: ReactNode; mark?: ReactNode; checked: boolean; disabled?: boolean; busy?: boolean; humanOnly?: boolean;
  /** What the switch is called when the row's name alone doesn't say it. */
  name?: string;
  /** Search landed here: the switch takes the focus. */
  focus?: boolean;
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
} & Data) {
  const control = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => {
      const details = control.current?.closest('details');
      if (details) details.open = true;
      control.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  return <SettingsRow {...data} label={label} description={description} mark={mark} humanOnly={humanOnly}>{({ helpId }) =>
    <SettingsSwitch ref={control} label={name ?? label} describedBy={helpId} checked={checked} disabled={disabled} busy={busy} humanOnly={humanOnly} onToggle={onToggle} />}
  </SettingsRow>;
}

export type SettingsOption = { value: string; label: string };

/** One of a few short choices, all in view. */
export function SettingsChoice({ labelledBy, value, options, disabled, unavailable, onChange }: {
  labelledBy: string; value: string | null | undefined; options: readonly SettingsOption[]; disabled?: boolean;
  /** Choices shown but not open now. */
  unavailable?: readonly string[];
  onChange: (value: string, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return <EffortSegments labelledBy={labelledBy} efforts={options} current={value} disabled={disabled} unavailable={unavailable}
    onChoose={onChange} />;
}

export type SettingsPickerOption = { label: string; checked: boolean; disabled?: boolean; title?: string; action: () => void };

/** One of many choices, or of choices too long to stand side by side: the value, and a menu. */
export function SettingsPicker({ label, display, options, id, describedBy, searchLabel, mark, editable = true }: {
  label: string; display: string; id?: string; describedBy?: string; editable?: boolean;
  searchLabel?: string; mark?: boolean; options: readonly SettingsPickerOption[];
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <div className="fm-settings-picker">
    <button type="button" id={id} className="fm-picker-trigger" aria-label={label} aria-describedby={describedBy}
      aria-haspopup="menu" aria-expanded={!!anchor} aria-disabled={!editable}
      onClick={event => { if (editable) setAnchor(anchor ? null : event.currentTarget); }}>
      <span className="fm-picker-trigger-label">{mark ? <code>{display}</code> : display}</span><CaretDown className="fm-picker-chevron" aria-hidden />
    </button>
    {anchor && <PopupMenu anchor={anchor} label={label} searchLabel={searchLabel} singleChoice close={() => setAnchor(null)}
      items={options.map((option, index) => ({ ...option, mark, key: String(index), action: () => {
        anchor.focus({ preventScroll: true });
        option.action();
      } }))} />}
  </div>;
}

/** Choices that each need a line of their own (what an agent may do without asking): a row per choice, a check on the
 *  chosen one. The whole card is the control. */
export function SettingsChoiceRows({ label, value, options, disabled, humanOnly, onChange }: {
  label: string; value: string | null | undefined; disabled?: boolean; humanOnly?: boolean;
  options: readonly (SettingsOption & { description?: string; mark?: string })[]; onChange: (value: string) => void;
}) {
  return <div className="fm-settings-page-card" role="radiogroup" aria-label={label} data-surface-human-only={human(humanOnly)}>
    {options.map(option => <button key={option.value} type="button" role="radio" className="fm-settings-row fr-row fm-settings-choice-row"
      aria-checked={option.value === value} disabled={disabled} data-choice={option.value}
      onClick={() => { if (option.value !== value) onChange(option.value); }}>
      <span className="fr-row-text">
        <span className="fm-settings-name"><span className="fr-row-name">{option.label}</span>{option.mark && <SettingsBadge muted>{option.mark}</SettingsBadge>}</span>
        {option.description && <span className="fr-row-detail">{option.description}</span>}
      </span>
      <Check aria-hidden="true" />
    </button>)}
  </div>;
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'size' | 'style'> & Data & {
  label?: string; labelledBy?: string; describedBy?: string; unit?: ReactNode;
  /** `short`: a number or a code. `wide`: the row's whole width. */
  width?: 'short' | 'wide';
};

/** A field: one line of text or a number, its unit after it. */
export const SettingsField = forwardRef<HTMLInputElement, FieldProps>(function SettingsField(
  { label, labelledBy, describedBy, unit, width, type = 'text', ...input }, ref) {
  const field = <input {...input} ref={ref} type={type} className="fm-settings-field" data-width={width ?? (type === 'number' ? 'short' : undefined)}
    aria-label={label} aria-labelledby={labelledBy} aria-describedby={describedBy} />;
  return unit ? <span className="fm-settings-field-line">{field}<span className="fm-settings-unit">{unit}</span></span> : field;
});

type TextProps = Omit<FieldProps, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'type'> & {
  value: string;
  /** What the text means, or nothing when it can't be kept: the field goes back to its value. Trimmed by default. */
  parse?: (text: string) => string | undefined;
  /** Runs once, on Enter or on leaving the field, when the value changed. False puts the old value back. */
  save: (value: string) => void | boolean | Promise<boolean | void>;
  /** Runs as the user types, for a value the window shows at once. */
  live?: (text: string) => void;
  /** The user left the field, whether or not the value changed. */
  leave?: () => void;
};

/** A text that saves itself: on Enter, or on leaving the field. Escape puts the old text back. */
export const SettingsText = forwardRef<HTMLInputElement, TextProps>(function SettingsText(
  { value, parse = text => text.trim(), save, live, leave, onFocus, onKeyDown, ...input }, ref) {
  const [draft, setDraft] = useState<string>();
  // A value the user sees change under the text they are typing would move the caret: the text wins until they leave.
  return <SettingsField {...input} ref={ref} value={draft ?? value}
    onChange={event => { setDraft(event.target.value); if (!(event.nativeEvent as InputEvent).isComposing) live?.(event.target.value); }}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (event.key === 'Escape' && draft !== undefined) { event.stopPropagation(); setDraft(undefined); live?.(value); }
      commitOnEnter(event);
    }}
    onBlur={() => {
      const next = draft === undefined ? undefined : parse(draft);
      leave?.();
      if (next === undefined || next === value) { setDraft(undefined); return; }
      setDraft(next);
      void Promise.resolve(save(next)).then(() => setDraft(undefined), () => setDraft(undefined));
    }} />;
});

function commitOnEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur(); }
}

/** A number that saves itself: on Enter, or on leaving the field; kept inside its range. Empty means the default when
 *  `save` takes null (`empty` says what that shows). */
export function SettingsNumber({ value, min, max, step, unit, empty, resave, save, ...input }: Omit<FieldProps, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'type' | 'min' | 'max' | 'step'> & {
  value: number | null | undefined; min?: number; max?: number; step?: number; save: (value: number | null) => void;
  empty?: string;
  /** The stored value couldn't be read: the same number is saved too. */
  resave?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  return <SettingsField {...input} type="number" inputMode={step && step % 1 ? 'decimal' : 'numeric'} unit={unit} min={min} max={max} step={step}
    placeholder={input.placeholder ?? empty} value={draft ?? value ?? ''} onChange={event => setDraft(event.target.value)}
    onKeyDown={event => {
      if (event.key === 'Escape' && draft !== undefined) { event.stopPropagation(); setDraft(undefined); }
      commitOnEnter(event);
    }}
    onBlur={() => {
      const text = draft?.trim();
      setDraft(undefined);
      if (text === undefined) return;
      if (!text) { if (empty !== undefined && value !== null) save(null); return; }
      if (!Number.isFinite(Number(text))) return;
      const whole = step && step % 1 ? Number(text) : Math.round(Number(text));
      const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, whole));
      if (next !== value || resave) save(next);
    }} />;
}

/** A number the user slides, its value beside it. `onCommit` runs when they let go. */
export function SettingsSlider({ label, value, text, min, max, step, disabled, describedBy, onChange, onCommit }: {
  label: string; value: number; text?: string; min: number; max: number; step?: number; disabled?: boolean; describedBy?: string;
  onChange: (value: number) => void; onCommit?: (control: HTMLElement) => void;
}) {
  const root = useRef<HTMLSpanElement>(null);
  return <span ref={root} className="fm-settings-slider" aria-describedby={describedBy}>
    <RangeSlider label={label} min={min} max={max} step={step} value={value} valueText={text} disabled={disabled} change={onChange}
      commit={onCommit && (() => { const control = root.current?.querySelector('button'); if (control) onCommit(control); })} />
    <output>{text ?? value}</output></span>;
}

/** A longer text. */
export const SettingsTextArea = forwardRef<HTMLTextAreaElement, Omit<React.ComponentPropsWithoutRef<'textarea'>, 'className'> & Data>(
  function SettingsTextArea(props, ref) { return <textarea {...props} ref={ref} className="fm-settings-field fm-settings-textarea" data-width="wide" />; });

/** A list the user adds to and removes from, a line per item, never one text box holding them all. */
export function SettingsList({ label, items, enabled, describedBy, empty, limit = 100, choices, searchLabel, edit }: {
  label: string; items: readonly string[]; enabled: boolean; describedBy?: string;
  /** What the app offers for the list: a new item is picked from these, not typed. */
  choices?: readonly { label: string; value: string | number | boolean }[]; searchLabel?: string;
  /** What an empty list says in its Add field: the app's default, or that it isn't set. */
  empty?: string; limit?: number;
  edit: (items: string[], trigger: HTMLElement) => void;
}) {
  const [input, setInput] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const entry = input.trim();
  const refused = !entry || items.includes(entry) || items.length >= limit;
  const id = useId();
  const offered = (choices ?? []).filter(choice => !items.includes(String(choice.value)));
  // Not a form: a list can sit inside one (a named list), and a form can't hold another.
  const add = (trigger: HTMLElement) => { if (!refused) { edit([...items, entry], trigger); setInput(''); } };
  return <div className="fm-settings-list" role="group" aria-label={label} aria-describedby={describedBy}>
    {items.map((item, index) => <div className="fm-settings-list-item" key={`${item}-${index}`}>
      <code title={item}>{item}</code>
      {enabled && <SettingsButton label={`Remove ${item}`} onClick={event => {
        edit(items.filter((_, other) => other !== index), event.currentTarget);
        field.current?.focus({ preventScroll: true });
      }}>Remove</SettingsButton>}
    </div>)}
    {enabled && choices && <div className="fm-settings-list-item">
      <SettingsPicker id={id} label={`Add to ${label}`} display="Add" searchLabel={searchLabel} editable={items.length < limit && offered.length > 0}
        options={offered.map(choice => ({ label: choice.label, checked: false,
          action: () => edit([...items, String(choice.value)], document.getElementById(id)!) }))} />
    </div>}
    {enabled && !choices && <div className="fm-settings-list-item">
      <SettingsField ref={field} width="wide" label={`Add to ${label}`} value={input} spellCheck={false} maxLength={4096}
        placeholder={items.length ? undefined : empty} onChange={event => setInput(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(event.currentTarget); } }} />
      <SettingsButton disabled={refused} onClick={event => add(event.currentTarget)}>Add</SettingsButton>
    </div>}
  </div>;
}

/** An action, named by its verb. `icon` alone needs a `label`. */
export const SettingsButton = forwardRef<HTMLButtonElement, {
  children?: ReactNode; icon?: ReactNode; label?: string; tone?: 'primary' | 'danger'; type?: 'button' | 'submit'; id?: string;
  disabled?: boolean; busy?: boolean; describedBy?: string; expanded?: boolean; menu?: boolean | 'dialog'; humanOnly?: boolean;
  /** Only the user's own press counts, never a script's. */
  trusted?: boolean;
  /** Can't act now, but stays in the keyboard's reach. */
  unavailable?: boolean;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
} & Data>(function SettingsButton({ children, icon, label, tone, type = 'button', id, disabled, busy, describedBy, expanded, menu, humanOnly, trusted, unavailable, onClick, ...data }, ref) {
  return <button {...data} ref={ref} id={id} type={type} disabled={disabled} aria-label={label} title={children ? undefined : label}
    className={`fm-overlay-control fm-settings-button${tone ? ' fm-overlay-control--' + tone : ''}${children ? '' : ' fm-settings-icon-button'}`}
    aria-describedby={describedBy} aria-expanded={expanded} aria-haspopup={menu === true ? 'menu' : menu || undefined} aria-busy={busy || undefined} aria-disabled={unavailable}
    data-surface-human-only={human(humanOnly)}
    onClick={onClick && (event => { if (!unavailable && (!trusted || event.nativeEvent.isTrusted)) onClick(event); })}>{icon}{children}</button>;
});

/** An action that opens a page in the browser. */
export function SettingsLinkButton({ href, children, label }: { href: string; children: ReactNode; label?: string }) {
  return <a className="fm-overlay-control fm-settings-button" href={href} aria-label={label} target="_blank" rel="noopener noreferrer">{children}</a>;
}

/** A quiet action in a control's own small line: its reset, its choices again. */
export function SettingsTextButton({ children, label, disabled, busy, humanOnly, onClick, ...data }: {
  children: ReactNode; label?: string; disabled?: boolean; busy?: boolean; humanOnly?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
} & Data) {
  return <button {...data} type="button" className="fm-settings-link" aria-label={label} disabled={disabled} aria-disabled={busy || undefined}
    data-surface-human-only={human(humanOnly)} onClick={event => { if (!busy) onClick(event); }}>{children}</button>;
}

/** The value of a setting that has a page of its own, and the way in; the row it is in opens the page anywhere. */
export function SettingsOpen({ label, value, describedBy, onOpen }: {
  label: string; value?: ReactNode; describedBy?: string; onOpen: (trigger: HTMLElement) => void;
}) {
  return <button type="button" className="fm-picker-trigger fm-settings-open" aria-label={typeof value === 'string' && value ? `${label}: ${value}` : label}
    aria-describedby={describedBy} onClick={event => onOpen(event.currentTarget)}>
    {value && <span className="fm-picker-trigger-label">{value}</span>}<CaretRight className="fm-picker-chevron" aria-hidden />
  </button>;
}

/** Reads the page again. */
export function SettingsRefresh({ label = 'Refresh settings', busy, disabled, onRefresh, humanOnly }: {
  label?: string; busy?: boolean; disabled?: boolean; humanOnly?: boolean; onRefresh: () => void;
}) {
  return <SettingsButton icon={<ArrowClockwise aria-hidden />} label={label} disabled={disabled} busy={busy} humanOnly={humanOnly}
    onClick={() => { if (!busy) onRefresh(); }} />;
}

// ── What a card holds beside rows ───────────────────────────────────────────────────────────────────────────────

/** Rarer rows, folded away as the last row of their card: its name, a line, and its current value. */
export function SettingsFold({ label, icon, description, value, open, onToggle, humanOnly, children, ...data }: {
  label: ReactNode; icon?: ReactNode; description?: ReactNode; value?: ReactNode; open?: boolean; onToggle?: (open: boolean) => void;
  humanOnly?: boolean; children: ReactNode;
} & Data) {
  return <details {...data} className="fm-settings-fold" open={open} data-surface-human-only={human(humanOnly)}
    onToggle={onToggle && (event => onToggle(event.currentTarget.open))}>
    <DisclosureSummary>
      {icon && <span className="fm-settings-lead">{icon}</span>}
      <span className="fr-row-text"><span className="fr-row-name">{label}</span>{description && <span className="fr-row-detail">{description}</span>}</span>
      {value !== undefined && <span className="fm-settings-fold-value"><span className="fm-picker-trigger-label">{value}</span>
        <CaretDown className="fm-picker-chevron" aria-hidden="true" /></span>}
    </DisclosureSummary>
    {children}
  </details>;
}

/** A line of the page's own: what something means, that it is loading, that nothing is set, what went wrong. */
export function SettingsNote({ children, tone, live, ...data }: {
  children: ReactNode; tone?: 'error';
  /** Said to a screen reader when it appears. */
  live?: boolean;
} & Data) {
  return <p {...data} className="fm-settings-note" role={tone === 'error' ? 'alert' : live ? 'status' : undefined}>{children}</p>;
}

/** One more line of a row's help (where a file is, what went wrong with it). */
export function SettingsLine({ children, live }: { children: ReactNode; live?: boolean }) {
  return <span className="fm-settings-line" role={live ? 'status' : undefined}>{children}</span>;
}

/** A table's cell with an icon beside its words. */
export function SettingsCell({ children, tip }: { children: ReactNode; tip?: string }) {
  return <span className="fm-settings-cell" title={tip}>{children}</span>;
}

/** A file's text, as it is: to read before it is sent or opened. */
export function SettingsCode({ children, label, ...data }: { children: ReactNode; label?: string } & Data) {
  return <pre {...data} className="fm-settings-code" aria-label={label}>{children}</pre>;
}

/** Several fields that are sent together: named fields, then Cancel and the one that sends. */
export function SettingsForm({ children, submit, danger, cancel = 'Cancel', busy, disabled, onCancel, onSubmit, label, humanOnly, columns, ...data }: {
  children: ReactNode; label?: string; busy?: boolean; disabled?: boolean; humanOnly?: boolean;
  /** The button that sends them; without it the fields are only shown. */
  submit: ReactNode; cancel?: string;
  /** It deletes something. */
  danger?: boolean;
  /** The fields stand two by two. */
  columns?: boolean;
  onCancel?: (event: MouseEvent<HTMLButtonElement>) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
} & Data) {
  return <form {...data} className="fm-settings-form" aria-label={label} data-surface-human-only={human(humanOnly)}
    onSubmit={event => { event.preventDefault(); onSubmit(event); }}>
    <div className="fm-settings-form-fields" data-columns={columns ? '' : undefined}>{children}</div>
    <div className="fm-settings-form-actions">
      {onCancel && <SettingsButton disabled={busy} onClick={onCancel}>{cancel}</SettingsButton>}
      {submit && <SettingsButton type="submit" tone={danger ? 'danger' : 'primary'} disabled={busy || disabled}>{submit}</SettingsButton>}
    </div>
  </form>;
}

/** One named field of a SettingsForm. */
export function SettingsFormField({ label, description, wide, children }: {
  label: ReactNode; description?: ReactNode; wide?: boolean; children: ReactNode;
}) {
  return <label className="fm-settings-form-field" data-wide={wide ? '' : undefined}>
    <span className="fr-row-name">{label}</span>{children}{description && <span className="fr-row-detail">{description}</span>}
  </label>;
}

/** Changes that wait for the user's word: how many, Discard, and the action that applies them. At the page's foot. */
export function SettingsPending({ status, discard = 'Discard', apply, busy, blocked, onDiscard, onApply }: {
  status?: ReactNode; discard?: string; apply: string; busy?: boolean;
  /** Something typed can't be saved yet. */
  blocked?: boolean;
  onDiscard: () => void; onApply: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return <footer className="fm-settings-pending">
    {status && <span role="status">{status}</span>}
    <SettingsButton disabled={busy} onClick={onDiscard}>{discard}</SettingsButton>
    <SettingsButton tone="primary" disabled={busy || blocked} onClick={onApply}>{apply}</SettingsButton>
  </footer>;
}

/** Records with the same few values each: a column per value, a row per record. */
export function SettingsTable({ label, columns, rows }: {
  label?: string; columns: readonly ReactNode[]; rows: readonly { key: string; cells: readonly ReactNode[]; name?: boolean }[];
}) {
  return <table className="fm-settings-table" aria-label={label}>
    <thead><tr>{columns.map((column, index) => <th scope="col" key={index} aria-label={column ? undefined : 'Name'}>{column}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.key}>{row.cells.map((cell, index) =>
      row.name && !index ? <th scope="row" key={index}>{cell}</th> : <td key={index}>{cell}</td>)}</tr>)}</tbody>
  </table>;
}
