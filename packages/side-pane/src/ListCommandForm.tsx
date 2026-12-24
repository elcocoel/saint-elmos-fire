'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { isClock, ViewClockPicker, ViewDatePicker } from './ViewDateTime';
import { invokeViewCommand, refusal } from './view-command';
import { ViewTextArea } from './ViewTextArea';
import { loadWorldOptions, matchesCondition, readField, type BoundListAction, type FormArguments, type FormField, type FormOption, type FormPreview, type ListActionForm } from './list-with-details';

type ChoiceField = Extract<FormField, { kind: 'select' }>;

function FieldChoices({ field, name, labelId, home, unavailable, onValue, initial, form }: {
  field: ChoiceField; name: string; labelId: string; home: string; unavailable: string; initial: string; onValue: (value: string) => void;
  form: Readonly<Record<string, string>>;
}) {
  const [choices, setChoices] = useState<{ label: string; value: string }[]>();
  const [value, setValue] = useState(initial);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { source: from } = field;
  const matched = JSON.stringify([...Object.values(from?.match ?? {}), ...Object.values(from && 'command' in from && from.send || {})]
    .map(id => [id, form[id] ?? '']));
  useEffect(() => {
    const { source } = field;
    if (!source) return;
    const request = new AbortController();
    void loadWorldOptions(home, source, request.signal, Object.fromEntries(JSON.parse(matched))).then(options => {
      if (!request.signal.aborted) setChoices(options);
    }).catch(() => { if (!request.signal.aborted) setChoices([]); });
    return () => request.abort();
  }, [field, home, matched]);
  const { range } = field;
  const options = field.options ?? (range ? Array.from({ length: range.max - range.min + 1 }, (_, index) => {
    const day = String(range.min + index);
    return { label: day, value: day };
  }) : choices);
  const placeholder = !options ? 'Loading…' : options.length ? 'Select…' : unavailable;
  if (field.menu) return <>
    <input type="hidden" name={name} value={value} />
    <button id={labelId + '-control'} type="button" className="fm-picker-trigger" aria-labelledby={labelId}
      aria-haspopup="menu" aria-expanded={!!anchor} disabled={!options?.length}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
      <span className="fm-picker-trigger-label">{options?.find(option => option.value === value)?.label ?? placeholder}</span>
      <CaretDown className="fm-picker-chevron" aria-hidden />
    </button>
    {anchor && options && <PopupMenu anchor={anchor} label={field.label} singleChoice close={() => setAnchor(null)}
      items={options.map(option => ({ key: option.value, label: option.label, checked: value === option.value,
        action: () => { setValue(option.value); onValue(option.value); anchor.focus(); } }))} />}
  </>;
  return <select id={labelId + '-control'} name={name} aria-labelledby={labelId} required={field.required} defaultValue={initial} onChange={event => onValue(event.target.value)}>
    <option value="" disabled={field.required}>{placeholder}</option>
    {options?.map(({ label, value }) => <option key={value} value={value}>{label}</option>)}
  </select>;
}

export function CommandPreview({ preview, target, values, activeFields }: {
  preview: FormPreview; target?: BoundListAction['target']; values: FormArguments; activeFields: readonly FormField[];
}) {
  const args = Object.fromEntries(preview.arguments.flatMap(key => values[key] ? [[key, values[key]]] : []));
  const required = activeFields.filter(field => field.required && preview.arguments.includes(field.id));
  const complete = preview.required.every(key => Boolean(args[key])) && required.every(field => Boolean(args[field.id]));
  const argsKey = JSON.stringify(args);
  const [result, setResult] = useState<{ key: string; label: string; error?: boolean }>();
  const ref = JSON.stringify(target ?? null);
  useEffect(() => {
    if (!complete) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const input = JSON.parse(argsKey);
        const value = readField(await invokeViewCommand(preview.command, JSON.parse(ref) ?? undefined, input, controller.signal), preview.field);
        const when = typeof value === 'string' && Number.isFinite(Date.parse(value))
          ? new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
            hour: 'numeric', minute: '2-digit', timeZone: input[preview.timezoneField ?? ''],
            timeZoneName: 'short' }).format(new Date(value)) : undefined;
        if (!controller.signal.aborted) setResult({ key: argsKey, label: when ? preview.label + ' · ' + when : preview.empty });
      } catch (refused) {
        if (!controller.signal.aborted) setResult({ key: argsKey, label: refusal(refused, preview.unavailable), error: true });
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [complete, argsKey, preview, ref]);
  const current = result?.key === argsKey ? result : undefined;
  return complete ? <p className="fm-list-form-preview" role="status" data-error={current?.error || undefined}>
    {current?.label ?? preview.loading}
  </p> : null;
}

export function ListCommandForm({ home, form, label, caption, rowFields, defaults, variant, boundArguments, target, unavailable, failure, onClose, onSubmit }: {
  home: string; form: ListActionForm; label: string; caption?: string; rowFields?: readonly FormField[];
  defaults?: Record<string, string>;
  boundArguments?: BoundListAction['arguments'];
  target?: BoundListAction['target'];
  variant?: { label: string; value: string; options: FormOption[]; onChange: (value: string) => void };
  unavailable: string; failure: string;
  onClose: () => void; onSubmit: (args: FormArguments) => Promise<void>;
}) {
  const root = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const defaultValue = (field: FormField, name: string) => defaults?.[name] ?? field.default ??
    (field.kind === 'timezone' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '');
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(form.fields.map(
    field => [field.id, defaultValue(field, field.id)])));
  const fields = form.fields.filter(field => !field.when || matchesCondition({ ...boundArguments, ...draft }, field.when));
  const update = (name: string, value: string) => {
    setDraft(previous => previous[name] === value ? previous : { ...previous, [name]: value });
    setError(undefined);
  };
  useEffect(() => {
    const dialog = root.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const args: FormArguments = {};
    for (const field of fields) {
      const value = data.get(field.id);
      if (field.kind !== 'checkbox' && field.required && (typeof value !== 'string' || !value.trim())) {
        setError(failure);
        return;
      }
      if (field.kind === 'checkbox') args[field.id] = data.has(field.id);
      else if (typeof value === 'string') args[field.id] = value.trim();
    }
    if (form.rowFields) args[form.rowFields.argument] = Object.fromEntries((rowFields ?? []).flatMap(field => {
      const value = data.get('record.' + field.id);
      return typeof value === 'string' ? [[field.id, value.trim()]] : [];
    }));
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(args);
    } catch (refused) {
      setError(refusal(refused, failure));
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={root} className="fm-list-form" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <h3 id={title}>{label}</h3>
      {variant && <label><span>{variant.label}</span><select aria-label={variant.label} value={variant.value} disabled={busy}
        onChange={event => { setError(undefined); variant.onChange(event.target.value); }}>
        {variant.options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select></label>}
      {caption && <p className="fm-list-form-caption">{caption}</p>}
      <fieldset key={variant?.value} disabled={busy}>
        {[...(rowFields ?? []).map(field => ({ field, name: 'record.' + field.id })),
          ...fields.map(field => ({ field, name: field.id }))].map(({ field, name }) => {
          const labelId = title + name;
          const value = draft[name] ?? defaultValue(field, name);
          const onValue = (next: string) => update(name, next);
          const Input = field.kind === 'date' ? ViewDatePicker : ViewClockPicker;
          return <div key={name} className="fm-list-form-field" data-kind={field.kind}>
            <label id={labelId} htmlFor={labelId + '-control'}>{field.label}</label>
            {field.kind === 'select' ? <FieldChoices field={field} initial={value} name={name}
                  labelId={labelId} home={home} unavailable={unavailable} onValue={onValue} form={draft} />
              : field.kind === 'date' || field.kind === 'clock' ? <Input name={name} labelId={labelId} value={value} onChange={onValue} />
              : field.kind === 'textarea' ? <ViewTextArea id={labelId + '-control'} name={name} aria-labelledby={labelId} required={field.required}
                  placeholder={field.placeholder} defaultValue={defaultValue(field, name)} onChange={event => onValue(event.target.value)} />
              : <input id={labelId + '-control'} type={field.kind === 'timezone' ? 'text' : field.kind} name={name} aria-labelledby={labelId}
                  required={field.required} placeholder={field.placeholder} defaultValue={defaultValue(field, name)}
                  defaultChecked={field.kind === 'checkbox' && value === 'true' || undefined}
                  onChange={event => onValue(event.target.value)} />}
          </div>;
        })}
      </fieldset>
      {form.preview && <CommandPreview preview={form.preview} target={target} activeFields={fields}
        values={{ ...boundArguments, ...Object.fromEntries(fields.map(field => {
          const value = draft[field.id]?.trim() ?? '';
          return [field.id, field.kind === 'clock' && !isClock(value) ? '' : value];
        })) }} />}
      {error && <p role="alert">{error}</p>}
      <div className="fm-list-action-buttons">
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" disabled={busy} aria-busy={busy}>{form.submitLabel}</button>
      </div>
    </form>
  </dialog>;
}
