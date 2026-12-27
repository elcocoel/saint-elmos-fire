import { ArrowClockwise, LockSimple } from '@phosphor-icons/react';
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  SettingsButton, SettingsChoice, SettingsControl, SettingsField, SettingsForm, SettingsList, SettingsMark, SettingsOpen, SettingsPicker,
  SettingsRow, SettingsSlider, SettingsSource, SettingsSwitch, SettingsTextArea, SettingsTextButton, SettingsValue,
} from '@elmo/ui/settings/parts';
import { ModelPicker } from '@elmo/transcript/orca/components/native-chat/ModelPicker';
import { SettingsAgentPicker } from './SettingsAgentPicker';
import { DevelopmentFolders } from './DevelopmentFolders';
import { isNested, isSecretField, MASK, summary } from './settings-values';
import { canChange, inputValue, settingOptions, type JsonValue, type SettingField, type SettingReading, type SettingsDescription,
  type SettingValue } from './settings-form';
import { numberText, rangeOf } from './settings-range';

export type BatchEdit = { value?: SettingValue | null; input?: string; error?: string };
/** The effort of a model's row (`effortField`): its own setting, chosen in the model's picker. */
export type EffortSetting = { field: SettingField; reading: SettingReading; draft?: SettingValue | null;
  edit: (value: SettingValue | null, trigger: HTMLElement) => void };
const shellArgumentModes = [{ label: '-l (default)', value: 'default' }, { label: 'Custom args', value: 'custom' }];

/** A value as the app means it, or that nothing is set. */
function shown(field: SettingField, reading: SettingReading, value: SettingValue | undefined) {
  const empty = value === undefined || value === null || value === '' || Array.isArray(value) && !value.length;
  // A value the app couldn't give is a dash; one it doesn't set shows its default, else that it isn't set.
  if (empty) return reading.state === 'unavailable' ? '—' : emptyText(field);
  if (typeof value === 'string' && isSecretField(field)) return MASK;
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

/** Named lists (an app's tool presets): pick one, or name a new one, and its items. */
function NamedLists({ label, lists, enabled, edit }: {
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
  return <SettingsForm submit="Save preset" disabled={!enabled || !name.trim() || !folders.length} onSubmit={event => {
    if (!enabled || !name.trim() || !folders.length) return;
    edit([selected, name.trim(), ...folders], event.currentTarget.querySelector<HTMLElement>('button[type=submit]')!);
  }}>
    {lists.length > 0 && <SettingsPicker label={label} display={existing?.name ?? 'New preset'} editable={enabled}
      options={[{ label: 'New preset', checked: !existing, action: () => select('') },
        ...lists.map(item => ({ label: item.name, checked: item.name === selected, action: () => select(item.name) }))]} />}
    <SettingsField width="wide" label="Preset name" placeholder="Preset name" value={name} onChange={event => setTitle(event.target.value)}
      maxLength={100} disabled={!enabled} />
    <SettingsList label="Directories" items={folders} enabled={enabled} edit={setItems} />
  </SettingsForm>;
}

/** One setting of an app as a standard row: its name, its line, and the control its kind asks for. What can't change here
 *  shows its value as text, and why. */
export function SettingsFieldRow({ field, reading, draft, writable, busy, spec, edit, refuse, reset, launch, batchEdit, stage, openDetail, pageNote, headLocked, effort }: {
  field: SettingField; reading: SettingReading; draft?: SettingValue | null; writable: boolean; busy: boolean;
  spec: SettingsDescription;
  /** `undo` puts typed text back when the user says no. */
  edit: (value: SettingValue, trigger: HTMLElement, undo?: () => void) => void;
  /** What was typed isn't a value: nothing was saved, so an earlier "Saved." goes. */
  refuse?: () => void;
  reset: (trigger: HTMLElement) => void;
  launch?: () => void;
  batchEdit?: BatchEdit;
  stage?: (edit: BatchEdit) => void;
  /** Opens a map's or a list of objects' own page. */
  openDetail: () => void;
  /** What the page already says (its description): a read-only reason that repeats it isn't said again per row. */
  pageNote?: string;
  /** The page's head says it is read-only: only a row with a reason of its own says more. */
  headLocked?: boolean;
  effort?: EffortSetting;
}) {
  const id = useId();
  const control = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const [input, setInput] = useState<string>();
  const [slide, setSlide] = useState<number>();
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState('');
  const sent = useRef(false);
  const waiting = useRef(false);
  const lastShellArguments = useRef<string[]>([]);
  const value = draft === null ? field.default : draft ?? reading.value;
  const shellArguments = field.kind === 'list' && field.presentation === 'shell-arguments';
  const customShellArguments = shellArguments && Array.isArray(value);
  const options = field.kind === 'choice' ? settingOptions(field, reading) : [];
  const displayed = Array.isArray(value) ? value.join('\n') : String(value ?? '');
  const raw = batchEdit?.input ?? input ?? displayed;
  const canEdit = canChange(field, reading, writable);
  const enabled = canEdit && !busy;
  const issue = batchEdit?.error ?? error;
  const errorId = id + '-error';
  const reason = field.lockReason && field.lockReason !== pageNote ? field.lockReason : undefined;
  const nested = field.kind === 'json' && isNested(value as JsonValue);
  const range = canEdit ? rangeOf(field) : undefined;
  const wide = field.stacked || field.wide || field.kind === 'multiline' || field.kind === 'namedList' || field.kind === 'records'
    || field.kind === 'list' && canEdit && field.presentation !== 'development-folders' && field.presentation !== 'host-locations';

  // Typed text is the app's own value again once the app has answered, saved or not.
  useEffect(() => {
    if (busy) return;
    if (sent.current) { sent.current = false; setInput(undefined); }
    if (waiting.current) { waiting.current = false; commit(); }
  }, [busy]);
  useEffect(() => { setSlide(undefined); if (sent.current && !busy) { sent.current = false; setInput(undefined); } }, [value]);

  function type(next: string) {
    if (stage) {
      const parsed = inputValue(field, next);
      stage('error' in parsed ? { input: next, error: parsed.error } : { input: next, value: parsed.value });
      return;
    }
    setInput(next);
    setError('');
  }
  const undo = () => { sent.current = false; setInput(undefined); setError(''); };
  /** A field saves itself: on Enter, or on leaving it. */
  function commit() {
    if (stage || !canEdit || !control.current || raw === displayed) return;
    if (busy) { waiting.current = true; return; }
    const parsed = inputValue(field, raw);
    if ('error' in parsed) { setError(parsed.error); refuse?.(); return; }
    setError('');
    sent.current = true;
    edit(parsed.value, control.current, undo);
  }
  const pick = (next: SettingValue) => { const trigger = document.getElementById(id); if (enabled && trigger) edit(next, trigger); };

  const restart = field.restart && <SettingsMark label="Restart the app to apply" tip="Restart the app to apply this setting."><ArrowClockwise aria-hidden /></SettingsMark>;
  // A form the app takes no changes for says so once, at its head; a row says it when it stands alone. A fact (a file's
  // path, the account's kind) is no setting, so it has no lock.
  const why = field.lockReason ?? (reading.state === 'managed' ? 'Managed' : field.access === 'batch' ? 'Only on a server Fire runs'
    : field.kind === 'json' ? 'Change it in the settings file.' : !field.access && reading.state === 'read-only' ? 'Read-only' : undefined);
  const locked = !canEdit && (spec.commit || spec.batch) && why && (!headLocked || field.lockReason || reading.state === 'managed');
  const lock = locked && <SettingsMark label={reading.state === 'managed' ? 'Managed' : 'Read-only'} tip={why}><LockSimple aria-hidden /></SettingsMark>;
  const source = reading.source && <SettingsSource>Set in {reading.source}</SettingsSource>;
  const pending = batchEdit?.value !== undefined || !!batchEdit?.error;
  const status = pending ? 'Pending' : draft === null ? 'Unset' : undefined;
  const canReset = canEdit && (draft !== undefined || reading.stored) && spec.resetLabel;
  const detail = field.detailFor === value ? reading.detail : undefined;
  const differs = range && typeof field.default === 'number' && value !== undefined && value !== field.default;
  const meta = [
    field.variables && <span key="variables" role="group" aria-label="Variables">Variables{field.variables.map(variable =>
      <SettingsTextButton key={variable} disabled={!enabled} onClick={() => {
        type(raw + (raw && !/\s$/.test(raw) ? ' ' : '') + '{' + variable + '}');
        control.current?.focus();
      }}><code>{'{' + variable + '}'}</code></SettingsTextButton>)}</span>,
    detail && <span key="detail">{detail}</span>,
    status && <span key="status">{status}</span>,
    custom && <SettingsTextButton key="choices" onClick={() => setCustom(false)}>Choices</SettingsTextButton>,
    stage && field.batchReset && value !== undefined && <SettingsTextButton key="batch" disabled={!enabled} onClick={() => stage({ value: null })}>{field.batchReset}</SettingsTextButton>,
    // The app's default, written as a value: every app takes it, where not every app takes a cleared key.
    differs && !canReset && <SettingsTextButton key="default" label={`Reset ${field.label}`} busy={!enabled}
      onClick={event => edit(field.default!, event.currentTarget)}>Reset</SettingsTextButton>,
    canReset && <SettingsTextButton key="reset" label={`${spec.resetLabel}: ${field.label}`} busy={!enabled} onClick={event => {
      const trigger = document.getElementById(id) ?? event.currentTarget;
      trigger.focus({ preventScroll: true });
      reset(trigger);
      undo();
    }}>{spec.resetLabel}</SettingsTextButton>,
  ].filter(Boolean);

  function text(labelId: string, helpId?: string) {
    const props = {
      id, 'aria-invalid': !!issue || undefined, value: raw, readOnly: !canEdit, ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => { control.current = element; },
      onChange: (event: { target: { value: string } }) => type(event.target.value), onBlur: commit,
    };
    const describedBy = [helpId, issue && errorId].filter(Boolean).join(' ') || undefined;
    if (field.kind === 'multiline') return <SettingsTextArea {...props} rows={2} aria-describedby={describedBy} aria-labelledby={labelId} />;
    return <SettingsField {...props} labelledBy={labelId} describedBy={describedBy} type={isSecretField(field) ? 'password' : 'text'}
      inputMode={field.kind === 'number' ? 'decimal' : undefined} width={field.kind === 'number' ? 'short' : wide ? 'wide' : undefined}
      placeholder={emptyText(field)} unit={field.kind === 'number' ? field.unit : undefined}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
        else if (event.key === 'Escape' && input !== undefined) { event.stopPropagation(); undo(); }
      }} />;
  }

  const list = (helpId?: string) => <SettingsList label={field.label} describedBy={helpId} enabled={enabled}
    items={listItems(value) ?? listItems(field.default) ?? []} empty={emptyText(field)} edit={edit}
    choices={field.kind === 'list' && field.optionsFromReading ? reading.options ?? [] : undefined}
    searchLabel={field.kind === 'list' ? field.optionSearch : undefined} />;

  /** The message box's model picker, with the model's effort in it when the app keeps one. */
  function modelPicker(helpId?: string) {
    const levels = effort?.field.kind === 'choice' ? settingOptions(effort.field, effort.reading) : [];
    const level = effort?.draft === null ? undefined : effort?.draft ?? effort?.reading.value;
    const canSet = !!effort && canChange(effort.field, effort.reading, writable);
    if (!canEdit && !canSet) return undefined;
    const typed = canEdit && field.kind === 'choice' && !!field.allowCustom;
    // No effort set is a choice of its own: the way back to the app's default, where the app has one.
    const canUnset = level === undefined || !!spec.resetLabel && (effort?.draft !== undefined || !!effort?.reading.stored);
    return <ModelPicker id={id} called={field.label} describedBy={helpId} current={value === undefined || value === null ? undefined : String(value)}
      shown={shown(field, reading, value)} models={options.map(option => ({ id: String(option.value), label: option.label }))}
      busy={busy} typed={typed} editable={options.length > 0 || canSet || typed}
      onChoose={canEdit ? key => {
        const option = options.find(item => String(item.value) === key);
        const own = !option && typed ? inputValue(field, key) : undefined;
        if (own && 'error' in own) { setError(own.error); refuse?.(); return; }
        const next = option ? option.value : own?.value;
        setError('');
        if (next !== undefined && next !== value) pick(next);
      } : undefined}
      effort={effort && levels.length ? { levels: [...(canUnset ? [{ value: '', label: effort.field.unsetLabel ?? 'Default' }] : []),
        ...levels.map(option => ({ value: String(option.value), label: option.label }))], value: level === undefined ? '' : String(level),
        disabled: !canSet, busy, onChoose: key => {
          const trigger = document.getElementById(id), next = levels.find(option => String(option.value) === key)?.value ?? null;
          if (trigger && next !== (level ?? null)) effort.edit(next, trigger);
        } } : null} />;
  }

  function fieldControl({ labelId, helpId }: { labelId: string; helpId?: string }) {
    const plain = (children: Parameters<typeof SettingsValue>[0]['children'], code?: boolean) =>
      <SettingsValue labelledBy={labelId} describedBy={helpId} code={code}>{children}</SettingsValue>;
    if (field.kind === 'records') return plain((reading.records ?? []).map(({ source, mark, matcher, type }, index) =>
      <Fragment key={index}>[{source}] {mark && <code>{mark} </code>}{matcher && <><code>{matcher}</code> · </>}{type}</Fragment>));
    if (field.kind === 'handoff') return <SettingsControl meta={field.launch && launch && field.instruction && <code>{field.instruction}</code>}>
      {field.launch && launch ? <SettingsButton disabled={busy} describedBy={helpId} onClick={launch}>{field.launch.label}</SettingsButton>
        : plain(field.instruction, true)}
    </SettingsControl>;
    if (field.kind === 'json') {
      if (nested) return <SettingsOpen label={field.label} value={summary(value as JsonValue)} describedBy={helpId} onOpen={openDetail} />;
      if (value === undefined || value === null) return plain(shown(field, reading, undefined));
      return plain(Array.isArray(value) && value.length ? value.map(item => summary(item)) : summary(value as JsonValue));
    }
    if (field.kind === 'list' && field.presentation === 'development-folders')
      return <DevelopmentFolders paths={Array.isArray(value) ? value : []} enabled={enabled} edit={edit} />;
    if (field.kind === 'choice' && field.presentation === 'model') {
      const picker = modelPicker(helpId);
      if (picker) return picker;
      const level = effort && effort.reading.value !== undefined ? shown(effort.field, effort.reading, effort.reading.value) : undefined;
      return plain([shown(field, reading, value), level].filter(Boolean).join(' · '));
    }
    if (!canEdit) return plain(field.kind === 'namedList' && reading.lists?.length ? reading.lists.map(list => `${list.name}: ${list.items.join(', ')}`)
      : Array.isArray(value) && value.length ? value : shown(field, reading, value), field.mark && value !== undefined && value !== '');
    if (shellArguments) return <>
      <SettingsChoice labelledBy={labelId} value={customShellArguments ? 'custom' : 'default'} options={shellArgumentModes} disabled={!enabled || !stage}
        onChange={mode => {
          if (!stage || !enabled) return;
          if (mode === 'default' && Array.isArray(value)) { lastShellArguments.current = value; stage({ value: null }); }
          else if (mode === 'custom' && !customShellArguments) stage({ value: lastShellArguments.current });
        }} />
      {customShellArguments && list(helpId)}
    </>;
    if (field.kind === 'toggle') return <SettingsSwitch id={id} label={field.label} labelledBy={labelId} describedBy={helpId} checked={value === true}
      busy={!enabled} onToggle={event => edit(value !== true, event.currentTarget)} />;
    if (field.kind === 'agentPicker') return <SettingsAgentPicker label={field.label} id={id} current={Array.isArray(value) ? value : ['default', '', '']}
      catalog={reading.agentPicker} enabled={enabled} onSave={edit} />;
    if (field.kind === 'namedList') return <NamedLists label={field.label} lists={reading.lists ?? []} enabled={enabled} edit={edit} />;
    if (field.kind === 'list') return list(helpId);
    if (field.kind === 'file') return <>
      <SettingsButton id={id} disabled={!enabled} describedBy={helpId} onClick={() => control.current?.click()}>Choose image</SettingsButton>
      <input hidden ref={element => { control.current = element; }} type="file" accept="image/png" aria-labelledby={labelId} disabled={!enabled}
        onChange={event => {
          const chooser = event.currentTarget, file = chooser.files?.[0], trigger = document.getElementById(id)!;
          chooser.value = '';
          if (!file) return;
          if (file.type !== 'image/png' || file.size > 256 * 1024) { setError('Choose a PNG up to 256 KB'); return; }
          setError('');
          const reader = new FileReader();
          reader.onload = () => { if (typeof reader.result === 'string' && trigger.isConnected) edit(reader.result, trigger); };
          reader.onerror = () => setError('This image can’t be read');
          reader.readAsDataURL(file);
        }} />
    </>;
    if (field.kind === 'choice' && field.presentation === 'segments' && options.length > 0) return <SettingsChoice labelledBy={labelId}
      value={value === undefined ? undefined : String(value)} options={options.map(option => ({ label: option.label, value: String(option.value) }))} disabled={!enabled}
      onChange={(key, event) => {
        const option = options.find(item => String(item.value) === key);
        if (enabled && option && option.value !== value) edit(option.value, event.currentTarget);
      }} />;
    if (field.kind === 'choice' && !(field.allowCustom && custom)) return <SettingsPicker id={id} label={field.label} display={shown(field, reading, value)}
      describedBy={helpId} searchLabel={field.optionSearch} mark={field.mark} editable={enabled && (!!field.allowCustom || options.length > 0)}
      options={[...options.map(option => ({ label: option.label, checked: option.value === value, action: () => pick(option.value) })),
        ...(field.allowCustom ? [{ label: 'Enter a value…', checked: false, action: () => setCustom(true) }] : [])]} />;
    if (range) {
      const current = slide ?? (typeof value === 'number' ? value : typeof field.default === 'number' ? field.default : range.minimum);
      return <SettingsSlider label={field.label} describedBy={helpId} value={current} text={numberText(field, current)} min={range.minimum} max={range.maximum}
        step={range.step} disabled={!enabled} onChange={setSlide} onCommit={trigger => { if (slide !== undefined && slide !== value) edit(slide, trigger); }} />;
    }
    return text(labelId, helpId);
  }

  if (field.kind === 'records' && !reading.records?.length) return null;
  return <SettingsRow label={field.kind === 'records' ? <code>{field.label}</code> : field.label}
    description={(field.help || reason) && <>{field.help}{reason && (!field.help ? '' : /[.!?…]$/.test(field.help) ? ' ' : '. ') + reason}</>}
    mark={(restart || lock || source) && <>{restart}{lock}{source}</>} stack={!!wide} state={reading.state} data-setting={field.id}>{ids => {
      const drawn = fieldControl(ids);
      // A model that waits for Apply: "Pending" comes under its picker while that is open, and must not draw it anew.
      const waits = !!stage && field.kind === 'choice' && field.presentation === 'model';
      return meta.length || issue || shellArguments || waits ? <SettingsControl meta={meta.length ? meta : undefined} error={issue} errorId={errorId}>{drawn}</SettingsControl> : drawn;
    }}</SettingsRow>;
}
