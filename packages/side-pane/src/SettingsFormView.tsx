import { SettingsPage as SettingsPageSurface } from '@elmo/ui/SettingsPage';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { SearchField } from '@elmo/ui/SearchField';
'use client';

import { ArrowClockwise, ChatCircle, Check, Flask, Gear, GitBranch, LockSimple, MagnifyingGlass, Plugs,
  Robot, Shield, SlidersHorizontal, TerminalWindow, UsersThree } from '@phosphor-icons/react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SettingsPicker as Picker } from './SettingsPicker';
import { SettingsAgentPicker } from './SettingsAgentPicker';
import { SettingsListRows } from './SettingsListRows';
import { SettingsRange } from './SettingsRange';
import { numberText, rangeOf } from './settings-range';
import { at, isNested, isSecretKey, MASK, SettingsObjectDetail, SettingsObjectOpen, summary } from './SettingsObject';
import { SettingsSshHosts } from './SettingsSshHosts';
import { DevelopmentFolders } from './DevelopmentFolders';
import { ProjectHostLocations } from './ProjectHostLocations';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import type { HomeSectionViewProps } from './HomeSections';
import type { ListCommand } from './list-with-details';
import { WorldCommandConfirm } from './WorldCommandConfirm';
import { ViewTextArea } from './ViewTextArea';
import { batchCommandFor, commandFor, handoffCommandFor, inputValue, matchingSettings, settingOptions, settingsFieldLinks, visibleSettings, type JsonValue, type SettingChanges,
  type SettingField, type SettingReading, type SettingRecord, type SettingsDescription, type SettingsPage, type SettingsRow, type SettingValue } from './settings-form';
import { commandCatalogue } from './command-catalogue';
import './settings-form.css';

const unavailable: SettingReading = { state: 'unavailable' };
const stateLabels: Partial<Record<SettingReading['state'], string>> = {
  unset: 'Unset', managed: 'Managed', unavailable: 'Unavailable', 'read-only': 'Read-only',
};

type BatchEdit = { value?: SettingValue | null; input?: string; error?: string };
type BatchDraft = { revision: string; edits: Record<string, BatchEdit> };
const shellArgumentModes = [{ label: '-l (default)', value: 'default' }, { label: 'Custom args', value: 'custom' }];

async function readJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('Settings are unavailable.');
  return response.json();
}

/** A value the form has no control for, as written; empty when there is nothing to show. */
function jsonText(value: unknown) {
  if (value === undefined || value === null || (typeof value === 'object' && !Object.keys(value).length)) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function shown(field: SettingField, reading: SettingReading, value: SettingValue | undefined) {
  const empty = value === undefined || value === null || value === '' || Array.isArray(value) && !value.length;
  // A value the app couldn't give is a dash; one it doesn't set shows its default, else that it isn't set.
  if (empty) return reading.state === 'unavailable' ? '—' : emptyText(field);
  if (field.kind === 'json') return jsonText(value);
  if (typeof value === 'string' && isSecretKey(field.id)) return MASK;
  if (field.kind === 'choice') {
    const options = settingOptions(field, reading);
    const match = options.find(option => option.value === value)
      // YAML reads `off` as false: a boolean matches its on/off (true/false) choice.
      ?? (typeof value === 'boolean' ? options.find(option => [value ? 'on' : 'off', String(value)].includes(String(option.value).toLowerCase())) : undefined);
    return match?.label ?? (typeof value === 'boolean' ? (value ? 'On' : 'Off') : String(value));
  }
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (field.kind === 'number' && typeof value === 'number') return numberText(field, value);
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/** A list's items; a setting that takes one string or a list of strings holds one item when it is a string. */
function listItems(value: SettingValue | null | undefined) {
  return Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : undefined;
}

/** What an empty field shows: the app's default, else that it isn't set. */
function emptyText(field: SettingField) {
  if (field.unsetLabel) return field.unsetLabel;
  // A map's or list's default ({} or []) reads as its summary, or that nothing is set; never "[object Object]".
  const fallback = field.kind === 'number' && typeof field.default === 'number' ? numberText(field, field.default)
    : summary(field.default as JsonValue | undefined);
  return fallback === '—' ? 'Not set' : fallback;
}

/** A row's name and its one help line, as Orca draws them: a small mark when the app must restart to apply it, where
 *  the value comes from when another scope sets it (Gemini's "Modified in User"), and the app's reason when it is
 *  read-only and the page doesn't already say so. */
function RowCopy({ field, reading, labelId, helpId, htmlFor, page, pageNote }: {
  field: SettingField; reading: SettingReading; labelId: string; helpId: string; htmlFor?: string; page: boolean; pageNote?: string;
}) {
  const reason = field.lockReason && field.lockReason !== pageNote ? field.lockReason : undefined;
  return <div className={page ? 'fm-settings-copy fr-row-text' : 'fm-settings-copy'}>
    <span className="fm-settings-name">
      {htmlFor ? <label id={labelId} htmlFor={htmlFor}>{field.label}</label> : <span id={labelId}>{field.label}</span>}
      {field.restart && <span className="fm-settings-mark" role="img" aria-label="Restart the app to apply"
        title="Restart the app to apply this setting."><ArrowClockwise aria-hidden /></span>}
      {reading.source && <span className="fm-settings-source">Set in {reading.source}</span>}
    </span>
    <p id={helpId} hidden={!field.help && !reason}>{field.help}{reason && <span className="fm-settings-reason">{field.help ? ' ' : ''}{reason}</span>}</p>
  </div>;
}

function NamedListEditor({ label, lists, enabled, edit }: {
  label: string; lists: NonNullable<SettingReading['lists']>; enabled: boolean;
  edit: (value: SettingValue, trigger: HTMLElement) => void;
}) {
  const [selected, select] = useState('');
  const existing = lists.find(item => item.name === selected);
  const [title, setTitle] = useState<string>();
  const [items, setItems] = useState<string[]>();
  const name = title ?? existing?.name ?? '';
  const folders = items ?? existing?.items ?? [];
  useEffect(() => { setTitle(undefined); setItems(undefined); }, [existing?.name, existing?.items.join('\n')]);
  return <form className="fm-settings-edit fm-settings-edit--stack" onSubmit={event => {
    event.preventDefault();
    if (!enabled || !name.trim() || !folders.length) return;
    edit([selected, name.trim(), ...folders], event.currentTarget.querySelector('button[type=submit]')!);
  }}>
    {lists.length > 0 && <Picker label={label} display={existing?.name ?? 'New preset'} editable={enabled}
      options={[{ label: 'New preset', checked: !existing, action: () => select('') },
        ...lists.map(item => ({ label: item.name, checked: item.name === selected, action: () => select(item.name) }))]} />}
    <input aria-label="Preset name" placeholder="Preset name" value={name} onChange={event => setTitle(event.target.value)} maxLength={100} disabled={!enabled} />
    <SettingsListRows label="Directories" items={folders} enabled={enabled} edit={next => setItems(next)} />
    <button type="submit" className="fm-overlay-control" disabled={!enabled || !name.trim() || !folders.length}>Save preset</button>
  </form>;
}

function FieldRow({ field, reading, draft, writable, busy, spec, edit, reset, launch, page, batchEdit, stage, openDetail, pageNote }: {
  field: SettingField; reading: SettingReading; draft?: SettingValue | null; writable: boolean; busy: boolean;
  spec: SettingsDescription;
  edit: (value: SettingValue, trigger: HTMLElement) => void;
  reset: (trigger: HTMLElement) => void;
  launch?: () => void;
  page: boolean;
  batchEdit?: BatchEdit;
  stage?: (edit: BatchEdit) => void;
  /** Opens a map's or a list of objects' own page in the panel. */
  openDetail?: () => void;
  /** What the page already says (its description): a read-only reason that repeats it isn't said again per row. */
  pageNote?: string;
}) {
  const id = useId();
  const control = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const [input, setInput] = useState<string>();
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState('');
  const submitted = useRef<{ raw: string; value: SettingValue }>();
  const lastShellArguments = useRef<string[]>([]);
  const value = draft === null ? field.default : draft ?? reading.value;
  const shellArguments = field.kind === 'list' && field.presentation === 'shell-arguments';
  const customShellArguments = shellArguments && Array.isArray(value);
  const options = field.kind === 'choice' ? settingOptions(field, reading) : [];
  const displayed = Array.isArray(value) ? value.join('\n') : String(value ?? '');
  const raw = batchEdit?.input ?? input ?? displayed;
  const canEdit = writable && field.access !== 'read-only' && (reading.state === 'set' || reading.state === 'unset');
  const enabled = canEdit && !busy;
  const help = id + '-help', label = id + '-label';
  const pending = batchEdit?.value !== undefined || !!batchEdit?.error;
  const status = pending ? 'Pending' : page && reading.state === 'unset' ? undefined : draft === null ? 'Unset' : stateLabels[reading.state];
  const issue = batchEdit?.error ?? error;
  const detail = field.detailFor === value ? reading.detail : undefined;
  const unit = canEdit && field.kind === 'number' ? field.unit : undefined;
  const describedBy = [help, detail && id + '-detail', issue && id + '-error', unit && id + '-unit'].filter(Boolean).join(' ');

  useEffect(() => {
    const pending = submitted.current;
    if (!pending || JSON.stringify(pending.value) !== JSON.stringify(value)) return;
    setInput(current => current === pending.raw ? undefined : current);
    submitted.current = undefined;
  }, [value]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled || !control.current || raw === displayed) return;
    const parsed = inputValue(field, raw);
    if ('error' in parsed) {
      setError(parsed.error);
      control.current.focus();
      return;
    }
    setError('');
    control.current.focus({ preventScroll: true });
    submitted.current = { raw, value: parsed.value };
    edit(parsed.value, control.current);
  }

  function changeInput(next: string) {
    if (stage) {
      const parsed = inputValue(field, next);
      stage('error' in parsed ? { input: next, error: parsed.error } : { input: next, value: parsed.value });
      return;
    }
    setInput(next);
    setError('');
  }
  const controlProps = {
    id, 'aria-labelledby': label, 'aria-describedby': describedBy, 'aria-invalid': !!issue,
    value: raw, readOnly: !enabled,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => changeInput(event.target.value),
  };
  const resetButton = canEdit && (draft !== undefined || reading.stored) && spec.resetLabel;
  const toggle = (trigger: HTMLButtonElement) => { if (enabled) edit(value !== true, trigger); };
  const switchControl = <button type="button" id={id} role="switch" aria-labelledby={label}
      aria-describedby={describedBy} aria-checked={value === true} aria-disabled={!enabled}
      tabIndex={canEdit ? undefined : -1} className="fm-view-switch"
      onClick={event => toggle(event.currentTarget)}><span aria-hidden /></button>;
  const segmented = page && field.kind === 'choice' && field.presentation === 'segments' &&
    (canEdit ? options.length > 0 : options.some(option => option.value === value));
  const listRows = field.kind === 'list' && (!field.presentation || field.presentation === 'shell-arguments');
  const ranged = page && canEdit && !!rangeOf(field);
  const fullWidth = page && (field.stacked || field.wide || field.kind === 'multiline' || field.kind === 'namedList' || listRows && canEdit || ranged);
  if (field.kind === 'json' && !jsonText(value) && page) {
    return <div className="fm-settings-row fr-row" data-state={reading.state}>
      <RowCopy field={field} reading={reading} labelId={label} helpId={help} page pageNote={pageNote} />
      <span className="fm-settings-value" aria-labelledby={label}>{shown(field, reading, undefined)}</span>
    </div>;
  }
  if (field.kind === 'json' && page && openDetail && isNested(value as JsonValue)) {
    return <div className="fm-settings-row fr-row" data-state={reading.state}>
      <RowCopy field={field} reading={reading} labelId={label} helpId={help} page pageNote={pageNote} />
      <div className="fm-settings-control" data-open={field.id}>
        <SettingsObjectOpen label={field.label} value={value as JsonValue} describedBy={help} open={openDetail} />
      </div>
    </div>;
  }
  if (field.kind === 'json' && page && value !== undefined && value !== null) {
    // A plain value or a list of plain values that the form has no control for: shown as the app means it.
    const plain = value as JsonValue;
    return <div className="fm-settings-row fr-row" data-state={reading.state}>
      <RowCopy field={field} reading={reading} labelId={label} helpId={help} page pageNote={pageNote} />
      <div className="fm-settings-control">
        <span className="fm-settings-value" aria-labelledby={label}>{Array.isArray(plain) && plain.length
          ? plain.map((item, index) => <span className="fm-settings-list-value" key={index}>{summary(item)}</span>) : summary(plain)}</span>
      </div>
    </div>;
  }
  if (field.kind === 'json') {
    const text = jsonText(value);
    return <div className={page ? 'fm-settings-row fr-row fr-row--stack' : 'fm-settings-row'} data-state={reading.state} data-stacked>
      <RowCopy field={field} reading={reading} labelId={label} helpId={help} page={page} pageNote={pageNote} />
      <div className="fm-settings-control">
        {text ? <pre className="fm-settings-json" aria-labelledby={label} aria-describedby={help} tabIndex={0}>{text}</pre>
          : <span className="fm-settings-value">—</span>}
      </div>
    </div>;
  }
  if (page && !canEdit && ['toggle', 'choice', 'number', 'text', 'path'].includes(field.kind)) {
    return <div className="fm-settings-row fr-row" data-state={reading.state}>
      <RowCopy field={field} reading={reading} labelId={label} helpId={help} page pageNote={pageNote} />
      <span className="fm-settings-value" aria-labelledby={label} aria-describedby={help}>{shown(field, reading, value)}</span>
    </div>;
  }
  return <div className={page ? `fm-settings-row fr-row${fullWidth ? ' fr-row--stack' : ''}` : 'fm-settings-row'} data-state={reading.state} data-stacked={fullWidth || undefined}
    data-align-start={field.stacked || undefined}>
    <RowCopy field={field} reading={reading} labelId={label} helpId={help} htmlFor={id} page={page} pageNote={pageNote} />
    <div className="fm-settings-control">
      {field.kind === 'handoff' ? <>
        <code>{field.instruction}</code>
        {field.launch && launch && <button type="button" className="fm-overlay-control" disabled={busy}
          onClick={launch}>{field.launch.label}</button>}
      </> : <>
        {shellArguments && <div className="fm-settings-segments" role="group" aria-label="Shell argument mode">
          <EffortSegments labelledBy={label} current={customShellArguments ? 'custom' : 'default'} efforts={shellArgumentModes}
            disabled={!enabled || !stage} onChoose={mode => {
              if (!stage || !enabled) return;
              if (mode === 'default' && Array.isArray(value)) {
                lastShellArguments.current = value;
                stage({ value: null });
              } else if (mode === 'custom' && !customShellArguments) {
                stage({ value: lastShellArguments.current });
              }
            }} />
        </div>}
        {shellArguments && !customShellArguments ? null
          : field.kind === 'list' && field.presentation === 'development-folders' ?
            <DevelopmentFolders paths={Array.isArray(value) ? value : []} enabled={enabled} edit={edit} />
          : field.kind === 'agentPicker' ? <SettingsAgentPicker label={field.label} id={id}
            current={Array.isArray(value) ? value : ['default', '', '']} catalog={reading.agentPicker} enabled={enabled}
            onSave={(selection, trigger) => edit(selection, trigger)} />
          : field.kind === 'toggle' && (canEdit || page) ? switchControl
          : segmented ? <div id={id} className="fm-settings-segments" aria-describedby={describedBy}>
            <EffortSegments labelledBy={label} current={value === undefined ? undefined : String(value)}
              efforts={options.map(option => ({ label: option.label, value: String(option.value) }))}
              disabled={!enabled}
              onChoose={key => {
                const option = options.find(item => String(item.value) === key);
                const trigger = document.activeElement;
                if (enabled && option && option.value !== value && trigger instanceof HTMLElement) edit(option.value, trigger);
              }} />
          </div>
          : field.kind === 'choice' && field.presentation === 'picker' && !(enabled && field.allowCustom && custom) ? <Picker id={id} label={field.label}
            display={shown(field, reading, value)} describedBy={describedBy} mark={field.mark} editable={enabled && (!!field.allowCustom || options.length > 0)}
            options={[...options.map(option => ({ label: option.label, checked: option.value === value,
              action: () => { const trigger = document.getElementById(id); if (enabled && trigger) edit(option.value, trigger); } })),
              ...(field.allowCustom ? [{ label: 'Enter a value…', checked: false, action: () => setCustom(true) }] : [])]} />
          : !canEdit && field.kind === 'namedList' && reading.lists?.length ? <ul className="fm-settings-read-list">
            {reading.lists.map(list => <li key={list.name}>{list.name}<small>{list.items.join(', ')}</small></li>)}
          </ul>
          : !canEdit ? <span className="fm-settings-value">{page && Array.isArray(value) && value.length
            ? value.map((item, index) => <span className="fm-settings-list-value" key={index}>{field.mark ? <code>{item}</code> : item}</span>)
            : field.mark && value !== undefined && value !== '' && !Array.isArray(value)
              ? <code>{shown(field, reading, value)}</code> : shown(field, reading, value)}</span>
          : ranged && field.kind === 'number' ? <SettingsRange field={field} value={typeof value === 'number' ? value : undefined}
            enabled={enabled} labelledBy={label} describedBy={describedBy} edit={edit} />
          : listRows ? <SettingsListRows label={field.label} describedBy={describedBy} enabled={enabled}
            items={listItems(value) ?? listItems(field.default) ?? []} empty={emptyText(field)} edit={edit} />
          : field.kind === 'namedList' ? <NamedListEditor label={field.label} lists={reading.lists ?? []} enabled={enabled} edit={edit} />
          : field.kind === 'file' ? <>
            <button type="button" id={id} className="fm-overlay-control" disabled={!enabled} aria-describedby={describedBy}
              onClick={() => control.current?.click()}>Choose image</button>
            <input hidden ref={element => { control.current = element; }} type="file" accept="image/png" aria-labelledby={label}
              disabled={!enabled} onChange={event => {
              const input = event.currentTarget;
              const trigger = document.getElementById(id)!;
              const file = input.files?.[0];
              input.value = '';
              if (!file) return;
              if (file.type !== 'image/png' || file.size > 256 * 1024) {
                setError('Choose a PNG image up to 256 KiB.');
                return;
              }
              setError('');
              const reader = new FileReader();
              reader.onload = () => { if (typeof reader.result === 'string' && trigger.isConnected) edit(reader.result, trigger); };
              reader.onerror = () => setError('The image could not be read.');
              reader.readAsDataURL(file);
            }} /></>
          : field.kind === 'choice' && !custom ? <Picker id={id} label={field.label} display={shown(field, reading, value)} describedBy={help}
            searchLabel={field.optionSearch} mark={field.mark} editable={enabled && options.length > 0}
            options={options.map(option => ({ label: option.label, checked: option.value === value,
              action: () => { const trigger = document.getElementById(id); if (enabled && trigger) edit(option.value, trigger); } }))} />
          : <form className="fm-settings-edit" data-unit={unit ? '' : undefined} noValidate onSubmit={stage ? event => event.preventDefault() : submit}>
            {(field.kind === 'list' || field.kind === 'multiline')
              ? <ViewTextArea {...controlProps} rows={2} aria-label={shellArguments ? 'Shell arguments, one per line' : undefined}
                aria-labelledby={shellArguments ? undefined : label} placeholder={field.kind === 'list'
                ? (value === undefined && field.unsetLabel) || 'One item per line' : undefined}
                ref={element => { control.current = element; }} />
              : <input {...controlProps} type={isSecretKey(field.id) ? 'password' : 'text'} inputMode={field.kind === 'number' ? 'decimal' : undefined}
                placeholder={page ? emptyText(field) : undefined}
                ref={element => { control.current = element; }} />}
            {unit && <span className="fm-settings-field-unit" id={id + '-unit'}>{unit}</span>}
            {custom && <button type="button" className="fm-settings-link" onClick={() => setCustom(false)}>Choices</button>}
            {!stage && raw !== displayed && <button type="submit" className="fm-ws-action"
              aria-label={spec.commit?.mode === 'immediate' ? `Save ${field.label}` : `Set ${field.label}`}
              title={spec.commit?.mode === 'immediate' ? `Save ${field.label}` : `Set ${field.label}`} aria-disabled={!enabled}><Check aria-hidden /></button>}
          </form>}
        {field.variables && <div className="fm-settings-variables" role="group" aria-label="Variables">
          <span>Variables</span>
          {field.variables.map(variable => <button key={variable} type="button" disabled={!enabled}
            onClick={() => {
              const spacer = raw && !/\s$/.test(raw) ? ' ' : '';
              changeInput(raw + spacer + '{' + variable + '}');
              control.current?.focus();
            }}><code>{'{' + variable + '}'}</code></button>)}
        </div>}
        {detail && <span className="fm-settings-field-detail" id={id + '-detail'}>{detail}</span>}
        {(status || resetButton || (stage && field.batchReset && value !== undefined)) && <div className="fm-settings-meta">
          {status && (page && status === 'Read-only' ? <span className="fm-settings-lock" title={field.lockReason ?? (field.access === 'batch' ? 'Apply requires a connected, Fire-managed server.' : field.help)} aria-label={status}>
            <LockSimple aria-hidden />
          </span> : <span>{status}</span>)}
          {stage && field.batchReset && value !== undefined && <button type="button" className="fm-settings-link"
            disabled={!enabled} onClick={() => stage({ value: null })}>{field.batchReset}</button>}
          {resetButton && <button type="button" className="fm-settings-link" aria-disabled={!enabled}
            aria-label={`${spec.resetLabel}: ${field.label}`} onClick={event => {
              if (!enabled) return;
              const trigger = document.getElementById(id) ?? event.currentTarget;
              trigger.focus({ preventScroll: true });
              reset(trigger);
              submitted.current = undefined;
              setInput(undefined);
              setError('');
            }}>{spec.resetLabel}</button>}
        </div>}
        {issue && <p id={id + '-error'} role="alert" className="fm-settings-error">{issue}</p>}
      </>}
    </div>
  </div>;
}

function ReadOnlyRecords({ field, records }: { field: SettingField; records?: readonly SettingRecord[] }) {
  if (!records?.length) return null;
  return <section className="fm-settings-records">
    <h3><code>{field.label}</code>{field.help && <small>{field.help}</small>}</h3>
    <ul>{records.map(({ source, mark, matcher, type }, index) => <li key={index}>
      <span>[{source}]</span>
      {mark && <code>{mark}</code>}
      <small>{matcher && <><code>{matcher}</code> · </>}{type}</small>
    </li>)}</ul>
  </section>;
}

type SettingsFormProps = Pick<HomeSectionViewProps, 'workspace' | 'centerDetail'> & {
  home: Pick<HomeSectionViewProps['home'], 'id'> & Partial<Pick<HomeSectionViewProps['home'], 'state'>>;
  description: SettingsDescription;
  repo?: string;
  pageNavigation?: ReactNode;
  page?: string;
  hidePageNavigation?: boolean;
  firstCard?: ReactNode;
  /** Cards after the page's own groups (Orca's Settings › Agents keeps its chat history row there). */
  afterCards?: ReactNode;
  scopeTitle?: string;
  openProject?: (repo: string) => void;
  initialQuery?: string;
  onPendingChange?: (dirty: boolean, busy: boolean) => void;
};

const pageIcons = { agents: Robot, accounts: UsersThree, general: Gear, git: GitBranch, terminal: TerminalWindow,
  chat: ChatCircle, ssh: TerminalWindow, privacy: Shield, advanced: SlidersHorizontal, experimental: Flask, plugins: Plugs };

function PageNavigation({ pages, section, onChoose, label }: {
  pages: SettingsPage[]; section?: string; onChoose: (id: string) => void; label?: string;
}) {
  return <nav className="fm-settings-page-list" aria-label={label}>
    {[...new Set(pages.map(page => page.category))].map(category => <div key={category} className="fm-settings-page-links">
      <h2>{category}</h2>
      {pages.filter(page => page.category === category).map(page => {
        const Icon = pageIcons[page.icon];
        return <button type="button" key={page.id} aria-current={section === page.id ? 'page' : undefined}
          onClick={() => onChoose(page.id)}><Icon aria-hidden /><span>{page.label}</span></button>;
      })}
    </div>)}
  </nav>;
}

export function SettingsFormView({ home, workspace, centerDetail, description: spec, repo, pageNavigation, firstCard, afterCards, scopeTitle, openProject, initialQuery, onPendingChange, page, hidePageNavigation }: SettingsFormProps) {
  const [rows, setRows] = useState<SettingsRow[]>();
  const [catalogue, setCatalogue] = useState<ListCommand[]>([]);
  const [scope, setScope] = useState('');
  const [category, setCategory] = useState(spec.categoryLabel ? spec.groups[0]?.id ?? '' : '');
  const [selectedPage, setPage] = useState(spec.defaultPage ?? spec.pages?.[0]?.id);
  const pageId = page ?? selectedPage;
  const [fieldPick, setFieldPick] = useState('');
  const [query, setQuery] = useState(initialQuery ?? '');
  const [changes, setChanges] = useState<Record<string, SettingChanges>>({});
  const [batch, setBatch] = useState<BatchDraft>();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const [resets, setResets] = useState(0);
  // A map's or list's own page inside the panel (Orca's "value ›"): which setting, and the path inside it.
  const [opened, setDetail] = useState<{ field: SettingField; path: string[] }>();
  const saving = useRef(false);
  const [confirming, setConfirming] = useState<{
    changes: SettingChanges; trigger: HTMLElement; label: string; field?: SettingField; batchRevision?: string;
  }>();
  const life = useRef<AbortController>();
  const selected = rows?.find(row => row.ref.id === (scope || (spec.inventory && workspace?.id))) ?? rows?.[0];
  const command = commandFor(spec, catalogue);
  const applyCommand = batchCommandFor(spec, catalogue);
  const canBatch = !!applyCommand && !!selected?.entity.batchRevision && selected.entity.access === 'editable';
  const draft = (selected && changes[selected.ref.id]) ?? {};
  const pending = Object.entries(batch?.edits ?? {}).filter(([, edit]) => edit.value !== undefined || edit.error);
  const dirty = pending.length > 0 || Object.values(changes).some(fields => Object.keys(fields).length > 0);
  useEffect(() => { onPendingChange?.(dirty, busy); }, [onPendingChange, dirty, busy]);
  useEffect(() => () => onPendingChange?.(false, false), [onPendingChange]);
  const pendingValues = Object.fromEntries(pending.flatMap(([key, edit]) => edit.value === undefined ? [] : [[key, edit.value]]));
  const configured = spec.groups.flatMap(group => {
    // Orca's own list still leaves out what Fire sets once for every app; every other app shows all of its settings.
    const fields = group.fields.filter(field => (spec.home !== 'orca' || field.unified !== 'notifications' && field.unified !== 'terminal')
      && (!spec.configuredOnly || selected?.entity.values[field.id] !== undefined));
    return fields.length ? [{ ...group, fields }] : [];
  });
  const matching = matchingSettings(configured, category, query);
  const links = settingsFieldLinks(configured, selected?.entity.values ?? {}, !!spec.fieldNavigation);
  const activeField = !query && links.some(field => field.id === fieldPick) ? fieldPick : '';
  const groups = activeField ? matching.flatMap(group => {
    const fields = group.fields.filter(field => field.id === activeField);
    return fields.length ? [{ ...group, fields }] : [];
  }) : matching;
  const scopes = rows && rows.length > 1 ? rows : [];
  const useScopeList = !spec.categoryLabel && !links.length && scopes.length > 0;
  const centerFill = centerDetail !== undefined && !spec.categoryLabel && !links.length && !scopes.length;
  const kind = spec.inventory ?? 'settingsScope';
  const url = '/api/world?' + new URLSearchParams({ home: home.id, kind, ...(repo ? { repo } : {}),
    ...((spec.workspaceScoped || spec.scope === 'workspace') && workspace ? { workspace: workspace.id } : {}) });
  const hasActions = !!(spec.commit || spec.batch) || spec.groups.some(group => group.fields.some(field => field.kind === 'handoff' && !!field.launch));
  const title = useId();
  const pageLayout = pageNavigation !== undefined;
  // `data-sidebar-center-fill` on the shell while this view fills the center from the side panel (shell.css folds the
  // panel then). Set here, before paint, rather than by `.fm-shell:has(.fm-sidebar [data-center-fill])`: in Chromium that
  // rule made every change anywhere in the window restyle all of it (focusing the other pane of a split: two thirds of
  // its style work).
  const settingsRoot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shell = centerFill && settingsRoot.current?.closest('.fm-sidebar') ? settingsRoot.current.closest('.fm-shell') : null;
    if (!shell) return;
    shell.setAttribute('data-sidebar-center-fill', '');
    return () => shell.removeAttribute('data-sidebar-center-fill');
  }, [centerFill]);
  const currentPage = spec.pages?.find(page => page.id === pageId);
  const pageScroll = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (pageScroll.current) pageScroll.current.scrollTop = 0;
  }, [pageId, query, repo]);
  useLayoutEffect(() => {
    // A detail page opens at its top, in whichever panel scrolls it (this page's, or Fire's settings window's).
    const scroller = pageScroll.current?.closest('.fm-settings-page-scroll') ?? pageScroll.current;
    if (scroller) scroller.scrollTop = 0;
  }, [opened]);
  useEffect(() => { setDetail(undefined); }, [pageId, query, repo, selected?.ref.id]);
  const closeDetail = (fieldId: string) => {
    setDetail(undefined);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-open="${CSS.escape(fieldId)}"] button`)?.focus());
  };

  async function refresh(signal: AbortSignal) {
    const snapshot = await readJson<{ entities: SettingsRow[]; unavailable: unknown[] }>(url, { signal });
    if (snapshot.unavailable.length) throw new Error('Settings are unavailable.');
    if (!signal.aborted) setRows(snapshot.entities.filter(row => row.ref.home === home.id && row.ref.kind === kind));
  }

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    setRows(undefined);
    setFeedback(undefined);
    setBusy(false);
    void refresh(controller.signal).catch(() => { if (!controller.signal.aborted) setRows([]); });
    if (hasActions) void commandCatalogue(home).then(commands => { if (!controller.signal.aborted) setCatalogue(commands); },
      () => { if (!controller.signal.aborted) setCatalogue([]); });
    return () => controller.abort();
  }, [home.id, home.state, url, hasActions]);

  async function save(values: SettingChanges, field?: SettingField, batchRevision?: string) {
    const signal = life.current?.signal;
    const action = batchRevision ? applyCommand : command;
    if (!action || !selected || saving.current || !signal || signal.aborted) return;
    saving.current = true;
    setBusy(true);
    setFeedback(undefined);
    let saved = false;
    try {
      const response = await fetch('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ operation: 'invoke', action: action.name, target: selected.ref,
          arguments: { revision: batchRevision ?? selected.entity.revision, changes: values, ...(batchRevision ? { confirmed: true } : {}) } }),
      });
      const answer: { ok: boolean; code?: string; message?: string; result?: { view?: { saved?: boolean } } } | undefined
        = await response.json().catch(() => undefined);
      if (batchRevision && answer?.code === 'stale' && !signal.aborted) setBatch(undefined);
      if (answer?.code === 'read_only_preview' && !signal.aborted) {
        // A read-only preview refuses every change: the controls go back to the real values.
        setBatch(undefined);
        setChanges(drafts => ({ ...drafts, [selected.ref.id]: {} }));
        setResets(count => count + 1);  // typed text too
      }
      if (!response.ok || !answer?.ok || !answer.result?.view?.saved) throw new Error(answer?.message ?? 'Settings could not be saved.');
      saved = true;
      await refresh(signal);
      if (signal.aborted) return;
      if (batchRevision) setBatch(undefined);
      else setChanges(drafts => ({ ...drafts, [selected.ref.id]: {} }));
      const needsRestart = field?.restart || spec.groups.some(group => group.fields.some(item => item.restart && item.id in values));
      setFeedback({ text: needsRestart ? 'Saved. Restart the app to apply the change.' : 'Saved.' });
    } catch (error) {
      const refreshed = await refresh(signal).then(() => true, () => false);
      if (!signal.aborted) {
        if (batchRevision && saved) {
          setBatch(undefined);
          if (!refreshed) setRows([]);
          setFeedback({ text: refreshed ? 'Saved.' : 'Settings saved. Refresh to see Orca’s current values.', error: !refreshed });
        } else {
          setFeedback({ text: error instanceof Error ? error.message : 'Settings could not be saved.', error: true });
        }
      }
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  async function launch(action: ListCommand) {
    const signal = life.current?.signal;
    if (!selected || !signal || signal.aborted || saving.current) return;
    saving.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const answer = await readJson<{ ok: boolean; result?: { view?: { opened?: boolean } } }>('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ operation: 'invoke', action: action.name, target: selected.ref, arguments: {} }),
      });
      if (!answer.ok || !answer.result?.view?.opened) throw new Error();
      if (!signal.aborted) setFeedback({ text: 'Opened in the terminal.' });
    } catch {
      if (!signal.aborted) setFeedback({ text: 'The terminal could not open.', error: true });
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const hostAction = (action: string) => catalogue.find(entry => entry.name === `projectHostSetup.${action}`
    && entry.support.state === 'supported');
  async function invokeHost(action: string, args: Record<string, string | boolean>) {
    const signal = life.current?.signal;
    const command = hostAction(action);
    if (!command || !selected || selected.entity.access !== 'editable' || saving.current || !signal || signal.aborted) return false;
    saving.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const answer = await readJson<{ ok: boolean; message?: string;
        result?: { view?: { result?: { repo?: { id?: string } } } } }>('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ operation: 'invoke', action: command.name, arguments: args }),
      });
      if (!answer.ok) throw new Error(answer.message ?? 'Orca could not change the host location.');
      const savedRepo = answer.result?.view?.result?.repo?.id;
      if (savedRepo && openProject && (action === 'setupExistingFolder' || action === 'clone')) {
        if (!signal.aborted) openProject(savedRepo);
      } else {
        await refresh(signal);
        if (!signal.aborted) setFeedback({ text: 'Saved.' });
      }
      return true;
    } catch (error) {
      if (!signal.aborted) setFeedback({ text: error instanceof Error ? error.message : 'Orca could not change the host location.', error: true });
      return false;
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function requestSave(values: SettingChanges, trigger: HTMLElement, field?: SettingField) {
    const turningOff = field?.kind === 'toggle' && values[field.id] === false;
    const label = (turningOff ? undefined : field?.confirm) ?? (command?.confirm === 'human' ? spec.commit?.label : undefined);
    if (label) setConfirming({ changes: values, trigger, field, label });
    else void save(values, field);
  }

  function edit(field: SettingField, value: SettingValue | null, trigger: HTMLElement) {
    if (!selected || !command || busy) return;
    if (spec.commit?.mode === 'immediate') requestSave({ [field.id]: value }, trigger, field);
    else setChanges(current => ({ ...current, [selected.ref.id]: { ...current[selected.ref.id], [field.id]: value } }));
  }

  function stage(field: SettingField, next: BatchEdit) {
    const revision = selected?.entity.batchRevision;
    if (!revision || !canBatch || saving.current) return;
    const currentValue = field.dependsOn && pendingValues[field.dependsOn] !== undefined
      ? field.default : selected.entity.values[field.id]?.value;
    setBatch(current => {
      const edits = { ...current?.edits };
      if (next.value !== (edits[field.id]?.value ?? currentValue)) {
        for (const group of spec.groups) for (const dependent of group.fields) {
          if (dependent.dependsOn === field.id) delete edits[dependent.id];
        }
      }
      const sameValue = next.value === null ? currentValue === undefined
        : JSON.stringify(next.value) === JSON.stringify(currentValue);
      if (sameValue && !next.error && next.input === undefined) delete edits[field.id];
      else edits[field.id] = sameValue ? { input: next.input, error: next.error } : next;
      return { revision: pending.length ? current?.revision ?? revision : revision, edits };
    });
    setFeedback(undefined);
  }

  function chooseScope(id: string) {
    setScope(id);
    setFieldPick('');
    setFeedback(undefined);
  }

  const scopeLabel = spec.scopeLabel ?? 'Scope';
  const scopeName = (row: SettingsRow) => row.entity.label + (row.entity.detail ? ' · ' + row.entity.detail : '');
  const search = spec.searchLabel && <div className="fm-list-search fm-world-toolbar">
    <SearchField label={spec.searchLabel} value={query} change={setQuery} />
  </div>;

  function renderFields(fields: SettingField[]) {
    if (!selected) return null;
    return fields.map(field => {
      if (field.kind === 'records') return <ReadOnlyRecords key={field.id} field={field} records={selected.entity.values[field.id]?.records} />;
      const handoff = handoffCommandFor(spec, field, catalogue);
      const isBatch = field.access === 'batch';
      let reading = selected.entity.values[field.id] ?? unavailable;
      if (field.dependsOn && pendingValues[field.dependsOn] !== undefined) {
        reading = { ...reading, value: field.default };
      }
      if (field.kind === 'choice' && field.dependsOn && reading.choicesByValue) {
        const parent = pendingValues[field.dependsOn] ?? selected.entity.values[field.dependsOn]?.value ?? 'default';
        reading = { ...reading, options: [{ label: field.unsetLabel ?? 'Default', value: '' },
          ...(reading.choicesByValue[String(parent)] ?? [])] };
      }
      return <FieldRow key={selected.ref.id + ':' + field.id + ':' + resets} field={field} spec={spec}
        reading={reading} draft={isBatch ? pendingValues[field.id] : draft[field.id]} busy={busy}
        writable={isBatch ? canBatch : !!command && selected.entity.access === 'editable'} page={pageLayout}
        batchEdit={isBatch ? batch?.edits[field.id] : undefined}
        stage={isBatch && canBatch ? next => stage(field, next) : undefined}
        launch={handoff ? () => void launch(handoff) : undefined}
        edit={(value, trigger) => isBatch ? stage(field, { value }) : edit(field, value, trigger)}
        reset={trigger => edit(field, null, trigger)}
        openDetail={field.kind === 'json' ? () => setDetail({ field, path: [] }) : undefined}
        pageNote={currentPage?.description} />;
    });
  }

  const refreshButton = <button className="fm-ws-action" type="button" title="Refresh settings" aria-label="Refresh settings" aria-disabled={busy}
    onClick={() => {
      const signal = life.current?.signal;
      if (signal && !busy) void refresh(signal).then(() => setFeedback(undefined),
        () => setFeedback({ text: 'Settings could not be refreshed.', error: true }));
    }}><ArrowClockwise aria-hidden /></button>;
  // A write the connection refuses outright (a session that may not write), or a read-only preview, says so, once.
  const limit = catalogue.find(entry => (entry.name === spec.commit?.command || entry.name === spec.batch?.command)
    && spec.families.includes(entry.family) && (entry.support.state === 'denied' || 'note' in entry.support))?.support as
    { reason?: string; note?: string } | undefined;
  const limitText = limit?.note ?? limit?.reason;
  const note = feedback ?? (limitText ? { text: limitText, error: false } : undefined);
  const feedbackText = note && <span role={note.error ? 'alert' : 'status'}
    className={note.error ? 'fm-settings-error' : undefined}>{note.text}</span>;
  const confirmation = confirming && selected && <WorldCommandConfirm pending={{
    action: { label: confirming.label }, trigger: confirming.trigger,
    title: confirming.batchRevision || confirming.field?.confirm ? undefined : selected.entity.label,
    question: confirming.batchRevision ? spec.batch?.confirm : undefined,
    cancelLabel: confirming.batchRevision ? 'Cancel' : undefined,
  }} onClose={() => { confirming.trigger.focus(); setConfirming(undefined); }} onConfirm={() => {
    setConfirming(undefined);
    confirming.trigger.focus();
    void save(confirming.changes, confirming.field, confirming.batchRevision);
  }} />;
  if (pageLayout) {
    const searching = !!query.trim();
    const titleText = searching ? 'Search settings' : currentPage?.label ??
      (spec.titleFromScope && (scopeTitle || selected) ? `${spec.title} › ${scopeTitle ?? selected?.entity.label}` : spec.title);
    const available = hidePageNavigation && selected ? configured.flatMap(group => {
      const fields = group.fields.filter(field => {
        const reading = selected.entity.values[field.id];
        return field.kind === 'handoff' ? !!handoffCommandFor(spec, field, catalogue) : reading && reading.state !== 'unavailable';
      });
      return fields.length ? [{ ...group, fields }] : [];
    }) : spec.groups;
    const visible = visibleSettings(available, selected?.entity.values ?? {}, { ...draft, ...pendingValues });
    const pageGroups = searching ? matchingSettings(visible, '', query)
      : currentPage ? currentPage.groups.flatMap(id => visible.filter(group => group.id === id)) : visible;
    if (opened && selected && !searching) {
      const root = selected.entity.values[opened.field.id]?.value as JsonValue | undefined;
      const parent = opened.path.at(-1) ?? opened.field.id.split('.').at(-1) ?? '';
      const crumb = (text: string, go: () => void) => <button type="button" className="fm-settings-link" onClick={go}>{text}</button>;
      const crumbs = <span className="fm-settings-crumbs">
        {crumb(currentPage?.label ?? spec.title, () => closeDetail(opened.field.id))}
        {[opened.field.label, ...opened.path].map((name, index, all) => <span key={index}>{' › '}
          {index < all.length - 1 ? crumb(name, () => setDetail({ field: opened.field, path: opened.path.slice(0, index) })) : name}</span>)}
      </span>;
      return <SettingsPageSurface title={crumbs} titleId={title} scrollRef={pageScroll}
        navigation={<>{pageNavigation}{!hidePageNavigation && search}
          {spec.pages && !hidePageNavigation && <PageNavigation pages={spec.pages} section={pageId} label={spec.navigationLabel}
            onChoose={id => { setPage(id); setQuery(''); setFeedback(undefined); setDetail(undefined); }} />}</>}
        description={!opened.path.length && opened.field.help ? <p>{opened.field.help}</p> : undefined}
        actions={<div className="fm-settings-page-actions">{feedbackText}{refreshButton}</div>}>
        <SettingsObjectDetail value={at(root, opened.path)} parent={parent}
          open={name => setDetail({ field: opened.field, path: [...opened.path, name] })} />
      </SettingsPageSurface>;
    }
    const batchSpec = spec.batch;
    const footer = <>
      {batch && batchSpec && pending.length > 0 && <footer className="fm-settings-footer fm-settings-batch">
        <span role="status">{busy ? 'Applying settings…' : `${pending.length} pending ${pending.length === 1 ? 'change' : 'changes'}`}</span>
        <button type="button" className="fm-overlay-control" disabled={busy} onClick={() => { setBatch(undefined); setFeedback(undefined); }}>Discard</button>
        <button type="button" className="fm-overlay-control fm-overlay-control--primary" disabled={busy || !canBatch || pending.some(([, edit]) => !!edit.error)} onClick={event => {
          const values: SettingChanges = {};
          for (const group of spec.groups) {
            for (const field of group.fields) {
              const value = pendingValues[field.id];
              if (value !== undefined) values[field.id] = typeof value === 'number' && field.batchMultiplier
                ? value * field.batchMultiplier : value;
            }
          }
          setConfirming({ changes: values, trigger: event.currentTarget, label: batchSpec.label, batchRevision: batch.revision });
        }}>Apply</button>
      </footer>}
      {confirmation}
    </>;
    // A page or a scope its caller already names (Fire's Projects page names the project above) needs no second title.
    return <SettingsPageSurface title={hidePageNavigation && (currentPage || scopeTitle) ? null : titleText} titleId={title} scrollRef={pageScroll}
      navigation={<>        {pageNavigation}
        {!hidePageNavigation && search}
        {spec.pages && !hidePageNavigation && <PageNavigation pages={spec.pages} section={searching ? undefined : pageId} label={spec.navigationLabel}
          onChoose={id => { setPage(id); setQuery(''); setFeedback(undefined); }} />}
</>}
      description={!searching && (currentPage?.description || selected?.entity.detail) ? <p>{currentPage?.description ?? <code>{selected?.entity.detail}</code>}</p> : undefined}
      actions={(rows || feedback) && <div className="fm-settings-page-actions">{feedbackText}{refreshButton}</div>}
      footer={footer}>
          {!searching && firstCard}
          {/* Where the app writes (Gemini's "Apply To", a settings source): the app's own choice, as a row. */}
          {selected && scopes.length > 0 && <section className="fm-settings-page-group"><div className="fm-settings-page-card">
            <div className="fm-settings-row fr-row"><div className="fm-settings-copy fr-row-text"><span>{scopeLabel}</span></div>
              <div className="fm-settings-control"><Picker label={scopeLabel} display={scopeName(selected)} editable={!busy}
                options={scopes.map(row => ({ label: scopeName(row), checked: row.ref.id === selected.ref.id, action: () => chooseScope(row.ref.id) }))} /></div>
            </div>
          </div></section>}
          {selected ? pageGroups.length ? pageGroups.map(group => {
            if (group.presentation === 'ssh-hosts') {
              const hostFields = spec.groups.find(candidate => candidate.id === group.id)?.fields;
              return <section className="fm-settings-page-group fm-settings-page-card" key={group.id}>
                <SettingsSshHosts readings={selected.entity.values} pending={pendingValues} editable={canBatch && !busy}
                  stage={(id, value) => {
                    const field = hostFields?.find(candidate => candidate.id === id);
                    if (field) stage(field, { value });
                  }} />
              </section>;
            }
            if (group.presentation === 'project-hosts') {
              const fields = spec.groups.find(candidate => candidate.id === group.id)?.fields ?? [];
              const path = fields.find(field => field.kind === 'path' && field.access === 'read-only');
              const others = fields.find(field => field.kind === 'list' && field.presentation === 'host-locations');
              const current = path && selected.entity.values[path.id];
              const reading = others && selected.entity.values[others.id];
              const currentHost = current?.hostLocations?.[0];
              return <section className="fm-settings-page-group" key={group.id}>
                <h2 className="fm-surface-title fm-section-label">{group.agent && <AgentIcon agent={group.agent} />}{group.label}</h2>
                {!hidePageNavigation && group.description && <p>{group.description}</p>}
                <div className="fm-settings-page-card">
                  <ProjectHostLocations current={currentHost ? { location: currentHost, path: String(current?.value ?? '') } : undefined}
                    locations={reading?.hostLocations ?? []} paths={Array.isArray(reading?.value) ? reading.value : []}
                    enabled={!busy && !!command && selected.entity.access === 'editable'} setup={reading?.hostSetup}
                    supports={action => !!hostAction(action)} invoke={invokeHost} open={openProject} />
                  {renderFields(group.fields.filter(field => field !== path && field !== others))}
                </div>
              </section>;
            }
            const inline = group.inline && !searching;
            const picks = inline ? group.fields.filter(field => field.kind === 'choice' && field.presentation === 'picker') : [];
            const fields = renderFields(inline ? group.fields.filter(field => !picks.includes(field)) : group.fields);
            return <section className="fm-settings-page-group" key={group.id}>
              {group.collapsed && !searching
                ? <details><DisclosureSummary><span className="fm-surface-title">{group.agent && <AgentIcon agent={group.agent} />}{group.label}</span></DisclosureSummary>{fields}</details>
                : inline ? <div className="fm-settings-page-card">
                  <div className="fm-settings-inline-head">
                    <h2 className="fm-surface-title fm-section-label">{group.agent && <AgentIcon agent={group.agent} />}{group.label}</h2>
                    <div className="fm-settings-inline-pickers">{renderFields(picks)}</div>
                  </div>
                  {fields}
                </div> : <>
                  {group.label && <h2 className="fm-surface-title fm-section-label">{group.agent && <AgentIcon agent={group.agent} />}{group.label}</h2>}
                  {!hidePageNavigation && group.description && <p>{group.description}</p>}
                  <div className="fm-settings-page-card">{fields}</div>
                </>}
            </section>;
          }) : searching ? <p className="fm-world-note">No settings match your search.</p>
            : hidePageNavigation ? <p className="fm-world-note" role="status">{spec.emptyLabel ?? 'No settings to show.'}</p> : null
            : <p className="fm-world-note" role="status">{rows ? 'Fire couldn’t load settings from the connected host.' : 'Loading settings…'}</p>}
          {!searching && afterCards}
    </SettingsPageSurface>;
  }

  const detail = <section className="fm-settings-detail" aria-labelledby={title}>
    <SurfaceHead id={title} icon={<Gear aria-hidden />} title={spec.title} />
    {centerFill && search}
    {selected ? <>
      <div className="fm-settings-toolbar">
        <div>
          <span>{selected.entity.label}</span>
          {selected.entity.detail && <span className="fm-settings-scope-detail">{selected.entity.detail}</span>}
        </div>
        <div className="fm-settings-tools">
          {feedbackText}
          {!spec.note && (!spec.commit || !command && catalogue.length > 0) && <span>Read-only</span>}
          {refreshButton}
        </div>
      </div>
      <div className="fm-settings-scroll">
        {spec.note && <p className="fm-settings-note">{spec.note}</p>}
        {groups.length ? groups.map(group => <section className="fm-settings-group" key={group.id}>
          {group.label && <h3>{group.label}</h3>}
          {renderFields(group.fields)}
        </section>) : <p className="fm-world-note">{query ? 'No settings match your search.' : spec.emptyLabel ?? 'No settings match your search.'}</p>}
      </div>
      {spec.commit?.mode === 'scope' && command && <footer className="fm-settings-footer">
        <button type="button" disabled={busy || !Object.keys(draft).length}
          onClick={() => { setChanges(current => ({ ...current, [selected.ref.id]: {} })); setFeedback(undefined); }}>Discard changes</button>
        <button type="button" disabled={busy || !Object.keys(draft).length}
          onClick={event => requestSave(draft, event.currentTarget)}>{spec.commit.label}</button>
      </footer>}
    </> : <p className="fm-world-note" role="status">{rows ? 'Settings are unavailable.' : 'Loading settings…'}</p>}
  </section>;

  return <div ref={settingsRoot} className="fm-settings" data-center-fill={centerFill || undefined}>
    {!centerFill && <div className="fm-settings-navigation">
      <div className="fm-list-title"><h2>{spec.title}</h2></div>
      {!useScopeList && selected && scopes.length > 0 && <div className="fm-settings-scope">
        <span>{scopeLabel}</span>
        <Picker label={scopeLabel} display={scopeName(selected)} editable={!busy} options={scopes.map(row => ({
            label: scopeName(row), checked: row.ref.id === selected.ref.id, action: () => chooseScope(row.ref.id),
          }))} />
      </div>}
      {search}
      {useScopeList && <nav className="fm-settings-categories" aria-label={scopeLabel}>
        {scopes.map(row => <button type="button" key={row.ref.id} aria-pressed={row.ref.id === selected?.ref.id}
          disabled={busy} onClick={() => chooseScope(row.ref.id)}>{scopeName(row)}</button>)}
      </nav>}
      {spec.categoryLabel && <nav className="fm-settings-categories" aria-label={spec.categoryLabel}>
        {spec.groups.map(group => <button type="button" key={group.id} aria-pressed={!query && group.id === category}
          onClick={() => { setCategory(group.id); setFieldPick(''); setQuery(''); setFeedback(undefined); }}>{group.label ?? group.id}</button>)}
      </nav>}
      {links.length > 0 && <nav className="fm-settings-categories" aria-label={spec.fieldNavigation?.label ?? 'Events'}>
        {links.map(field => <button type="button" key={field.id} aria-pressed={field.id === activeField} onClick={() => {
          setFieldPick(field.id === activeField ? '' : field.id);
          if (spec.categoryLabel) setCategory(configured.find(group => group.fields.includes(field))?.id ?? '');
          setQuery('');
        }}>{field.kind === 'records' || spec.fieldNavigation?.mark ? <code>{field.label}</code> : field.label}</button>)}
      </nav>}
    </div>}
    {centerDetail === undefined ? detail : centerDetail && createPortal(detail, centerDetail)}
    {confirmation}
  </div>;
}
