'use client';

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { SettingsCard, SettingsField, SettingsPicker, SettingsRow, SettingsSwitchRow, SettingsTextArea } from '@elmo/ui/settings/parts';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { ModelPicker } from '@elmo/transcript/orca/components/native-chat/ModelPicker';
import { CommandPreview } from './ListCommandForm';
import { isClock, ViewClockPicker, ViewDatePicker } from './ViewDateTime';
import { refusal } from './view-command';
import { humanText, loadOptions, matchesCondition, optionRead, optionRows, worldOptions, type BoundListAction, type FormArguments, type FormField, type FormOption, type ListActionForm } from './list-with-details';

type ChoiceField = Extract<FormField, { kind: 'select' }>;
type Draft = Readonly<Record<string, string>>;
/** From this many choices on, a picker gets a search. */
const SEARCH_FROM = 12;
const sourceOf = (field: FormField) => field.kind === 'select' ? field.source : undefined;
const failed = Symbol('failed');

/** Every field's choices: its own, then the app's, narrowed by what the other fields say. */
function useChoices(home: string) {
  const [answers, setAnswers] = useState<Readonly<Record<string, unknown>>>({});
  const asked = useRef(new Map<string, AbortController>());
  useEffect(() => () => { asked.current.forEach(request => request.abort()); asked.current.clear(); }, []);
  /** Ask for what these fields need now and hasn't been asked: one read, whichever fields share it. */
  const ask = (fields: readonly FormField[], draft: Draft) => {
    for (const field of fields) {
      const source = sourceOf(field), read = source && optionRead(source, draft), key = JSON.stringify(read);
      if (!read || asked.current.has(key)) continue;
      const request = new AbortController();
      asked.current.set(key, request);
      const keep = (answer: unknown) => { if (!request.signal.aborted) setAnswers(current => ({ ...current, [key]: answer })); };
      void loadOptions(home, read, request.signal).then(keep, () => keep(failed));
    }
  };
  const choicesOf = (field: ChoiceField, draft: Draft): { options: FormOption[]; state: 'loading' | 'failed' | 'ready' } => {
    const { range, source } = field;
    const own = field.options ?? (range ? Array.from({ length: range.max - range.min + 1 }, (_, index) => {
      const value = String(range.min + index);
      return { label: value, value };
    }) : []);
    const read = source && optionRead(source, draft);
    if (!source || !read) return { options: [...own], state: 'ready' };
    const key = JSON.stringify(read);
    if (!(key in answers)) return { options: [...own], state: 'loading' };
    if (answers[key] === failed) return { options: [...own], state: 'failed' };
    try {
      return { options: [...own, ...worldOptions(home, source, optionRows(home, source, answers[key]), draft)], state: 'ready' };
    } catch { return { options: [...own], state: 'failed' }; }
  };
  return { ask, choicesOf };
}

/** A field a row brings with it (a template's own blanks) is kept apart from the form's own by this. */
const ROW = 'record.';

/** What a page's form asks (create, edit), and any app's scheduled job: Settings' own rows in a dialog. A choice that
 *  depends on another field empties when that one changes, Save waits for what is required, and leaving with changes asks
 *  first. `variant`: what it starts from (an app's templates), whose blanks are `rowFields`. */
export function ListCommandPageForm({ home, form, label, caption, rowFields, variant, defaults, boundArguments, target, unavailable, failure, onClose, onSubmit }: {
  home: string; form: ListActionForm; label: string; caption?: string; rowFields?: readonly FormField[]; defaults?: Record<string, string>;
  variant?: { label: string; value: string; options: readonly FormOption[]; onChange: (value: string) => void };
  boundArguments?: BoundListAction['arguments']; target?: BoundListAction['target'];
  unavailable: string; failure: string;
  onClose: () => void; onSubmit: (args: FormArguments) => Promise<void>;
}) {
  const root = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const title = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState<HTMLElement>();
  const all = useMemo<readonly FormField[]>(() => [...(rowFields ?? []).map(field => ({ ...field, id: ROW + field.id })), ...form.fields],
    [rowFields, form]);
  const start = useMemo<Draft>(() => Object.fromEntries(all.map(field => [field.id, defaults?.[field.id] ?? field.default ??
    (field.kind === 'timezone' ? Intl.DateTimeFormat().resolvedOptions().timeZone : field.kind === 'checkbox' ? 'false' : '')])), []);
  const [draft, setDraft] = useState<Draft>(start);
  const [touched, setTouched] = useState(false);
  const { ask, choicesOf } = useChoices(home);
  const applies = (values: Draft) => all.filter(field => !field.when || matchesCondition({ ...boundArguments, ...values }, field.when));

  // An empty choice takes the app's preferred one, or the only one there is.
  const filled: Draft = all.reduce<Draft>((values, field) => {
    if (field.kind !== 'select' || values[field.id] || !field.required) return values;
    const { options } = choicesOf(field, values);
    const pick = options.find(option => option.preferred) ?? (options.length === 1 ? options[0] : undefined);
    return pick ? { ...values, [field.id]: pick.value } : values;
  }, draft);
  const fields = applies(filled);
  useEffect(() => ask(all, filled)); // what a choice just made calls for; what was asked stays
  const missing = fields.some(field => field.required && field.kind !== 'checkbox'
    && (field.kind === 'clock' ? !isClock(filled[field.id]) : !filled[field.id].trim()));
  const efforts = new Set(all.flatMap(field => field.kind === 'select' && field.effortField ? [field.effortField] : [])); // on their model's row
  const editing = form.fields.some(field => field.defaultField);
  const changed = fields.some(field => filled[field.id] !== start[field.id]);

  const update = (id: string, value: string) => {
    if (filled[id] === value) return;
    const next: Record<string, string> = { ...filled, [id]: value };
    const cleared = [id];
    for (let at = 0; at < cleared.length; at++) for (const field of all) {
      if (cleared.includes(field.id) || !Object.values(sourceOf(field)?.match ?? {}).includes(cleared[at])) continue;
      next[field.id] = '';
      cleared.push(field.id);
    }
    setDraft(next);
    setTouched(true);
    setError(undefined);
  };
  const leave = (from: HTMLElement) => { if (!busy) { if (touched && changed) setLeaving(from); else onClose(); } };

  useEffect(() => {
    const dialog = root.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || missing || document.activeElement?.getAttribute('role') === 'searchbox') return;
    setBusy(true);
    setError(undefined);
    try {
      const said = (list: readonly FormField[]) => list.map(({ id, kind }) => [id, kind === 'checkbox' ? filled[id] === 'true' : filled[id].trim()]);
      const blanks = said(fields.filter(field => field.id.startsWith(ROW))).map(([id, value]) => [String(id).slice(ROW.length), String(value)]);
      await onSubmit({ ...Object.fromEntries(said(fields.filter(field => !field.id.startsWith(ROW)))),
        ...(form.rowFields && { [form.rowFields.argument]: Object.fromEntries(blanks) }) });
    } catch (refused) {
      setError(refusal(refused, failure));
      setBusy(false);
    }
  }

  const control = (field: FormField, labelId: string, helpId?: string) => {
    const value = filled[field.id], id = labelId + '-control';
    const onValue = (next: string) => update(field.id, next);
    if (field.kind === 'select') {
      const { options, state } = choicesOf(field, filled);
      const chosen = options.find(option => option.value === value);
      const display = chosen?.label ?? (state === 'loading' ? 'Loading…' : state === 'failed' ? unavailable
        : value ? humanText(value) ?? 'No longer there' : options.length ? 'Select…' : 'None');
      if (field.presentation === 'model') {
        const level = all.find(item => item.id === field.effortField);
        const efforts = level?.kind === 'select' ? choicesOf(level, filled).options : [];
        return <ModelPicker id={id} called={field.label} describedBy={helpId} current={value} shown={display} models={options.map(({ value: key, label: name }) => ({ id: key, label: name }))}
          editable={options.length > 0} onChoose={onValue}
          effort={level && efforts.length > 1 ? { levels: efforts, value: filled[level.id], onChoose: next => update(level.id, next) } : null} />;
      }
      return <SettingsPicker id={id} label={field.label} describedBy={helpId} display={display} editable={options.length > 1 || !chosen && options.length > 0}
        searchLabel={options.length >= SEARCH_FROM ? 'Search ' + field.label.toLocaleLowerCase() : undefined}
        options={options.map(option => ({ label: option.label, checked: option.value === value, action: () => onValue(option.value) }))} />;
    }
    if (field.kind === 'date' || field.kind === 'clock') {
      const Input = field.kind === 'date' ? ViewDatePicker : ViewClockPicker;
      return <Input name={field.id} labelId={labelId} value={value} onChange={onValue} />;
    }
    if (field.kind === 'textarea') return <SettingsTextArea id={id} aria-labelledby={labelId} aria-describedby={helpId}
      placeholder={field.placeholder} value={value} onChange={event => onValue(event.target.value)} />;
    return <SettingsField id={id} type={field.kind === 'time' ? 'time' : 'text'} labelledBy={labelId} describedBy={helpId} autoComplete="off"
      spellCheck={field.kind === 'text'} placeholder={field.placeholder} value={value} onChange={event => onValue(event.target.value)} />;
  };

  return <dialog ref={root} className="fm-list-form fm-settings-root" data-page aria-labelledby={title}
    onCancel={event => { event.preventDefault(); if (cancel.current) leave(cancel.current); }}>
    <form onSubmit={event => void submit(event)} noValidate>
      <SurfaceHead id={title} icon={null} title={label} onClose={() => { if (cancel.current) leave(cancel.current); }} />
      <div className="fm-settings-page-content fm-list-form-scroll">
        {caption && <p className="fm-list-form-caption">{caption}</p>}
        <fieldset disabled={busy}><SettingsCard>
          {variant && <SettingsRow label={variant.label} labelId={title + 'variant'} htmlFor={title + 'variant-control'}>
            <SettingsPicker id={title + 'variant-control'} label={variant.label} editable
              display={variant.options.find(option => option.value === variant.value)?.label ?? ''}
              searchLabel={variant.options.length >= SEARCH_FROM ? 'Search ' + variant.label.toLocaleLowerCase() : undefined}
              options={variant.options.map(option => ({ label: option.label, checked: option.value === variant.value,
                action: () => variant.onChange(option.value) }))} />
          </SettingsRow>}
          {fields.filter(field => !field.hidden && !efforts.has(field.id)).map(field => {
            const labelId = title + field.id;
            if (field.kind === 'checkbox') return <SettingsSwitchRow key={field.id} label={field.label} description={field.help}
              checked={filled[field.id] === 'true'} disabled={busy} onToggle={() => update(field.id, String(filled[field.id] !== 'true'))} />;
            return <SettingsRow key={field.id} label={field.label} labelId={labelId} description={field.help}
              htmlFor={field.kind === 'date' || field.kind === 'clock' ? undefined : labelId + '-control'}
              stack={field.kind === 'textarea'}>{({ helpId }) => control(field, labelId, helpId)}</SettingsRow>;
          })}
        </SettingsCard></fieldset>
        {form.preview && <CommandPreview preview={form.preview} target={target} activeFields={fields}
          values={{ ...boundArguments, ...Object.fromEntries(fields.map(field => {
            const value = filled[field.id].trim();
            return [field.id, field.kind === 'clock' && !isClock(value) ? '' : value];
          })) }} />}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="fm-list-form-actions">
        <button ref={cancel} type="button" className="fm-overlay-control" disabled={busy} onClick={event => leave(event.currentTarget)}>Cancel</button>
        <button type="submit" className="fm-overlay-control fm-overlay-control--primary" aria-busy={busy}
          disabled={busy || missing || editing && !changed}>{form.submitLabel}</button>
      </div>
    </form>
    {leaving && root.current && <ActionConfirm portal={root.current} pending={{ action: { label: 'Discard changes' }, trigger: leaving }}
      onClose={() => setLeaving(undefined)} onConfirm={onClose} />}
  </dialog>;
}
