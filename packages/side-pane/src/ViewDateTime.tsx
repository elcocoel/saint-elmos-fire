import { useId, useRef, useState } from 'react';
import { CalendarBlank, CaretLeft, CaretRight, Clock } from '@phosphor-icons/react';
import { PopupMenu } from '@elmo/ui/PopupMenu';

const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const two = (value: number) => String(value).padStart(2, '0');
export const isClock = (value: string) => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
const clockChoices = Array.from({ length: 48 }, (_, index) => two(Math.floor(index / 2)) + (index % 2 ? ":30" : ":00"));
const ymd = (value: Date) => [value.getFullYear(), two(value.getMonth() + 1), two(value.getDate())].join('-');

type PickerProps = { name: string; labelId: string; value: string; onChange: (value: string) => void };

export function ViewDatePicker({ name, labelId, value, onChange }: PickerProps) {
  const selected = value ? new Date(value + 'T12:00:00') : undefined;
  const [month, setMonth] = useState(() => selected ?? new Date());
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const calendarId = useId();
  const year = month.getFullYear();
  const offset = month.getMonth();
  const first = new Date(year, offset, 1, 12);
  const blanks = (first.getDay() + 6) % 7;
  const days = new Date(year, offset + 1, 0, 12).getDate();
  const close = () => { setOpen(false); anchor.current?.focus(); };

  return <div className="fm-date-control" onKeyDown={event => {
    if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <input type="hidden" name={name} value={value} />
    <button id={labelId + '-control'} ref={anchor} type="button" className="fm-picker-trigger" aria-labelledby={labelId}
      aria-expanded={open} aria-controls={open ? calendarId : undefined} onClick={() => setOpen(value => !value)}>
      <CalendarBlank size={16} aria-hidden />
      <span className="fm-picker-trigger-label">{selected ? dateFormat.format(selected) : 'Choose date'}</span>
    </button>
    {open && <div className="fm-date-calendar" id={calendarId} role="group" aria-label="Calendar">
      <div className="fm-date-month">
        <button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(year, offset - 1, 1, 12))}>
          <CaretLeft aria-hidden />
        </button>
        <b aria-live="polite">{monthFormat.format(month)}</b>
        <button type="button" aria-label="Next month" onClick={() => setMonth(new Date(year, offset + 1, 1, 12))}>
          <CaretRight aria-hidden />
        </button>
      </div>
      <div className="fm-date-grid">
        {Array.from({ length: 7 }, (_, i) => <span key={i} aria-hidden>{weekdayFormat.format(new Date(2024, 0, i + 1, 12))}</span>)}
        {Array.from({ length: blanks }, (_, i) => <span key={'blank-' + i} />)}
        {Array.from({ length: days }, (_, i) => {
          const day = new Date(year, offset, i + 1, 12);
          const stamp = ymd(day);
          return <button key={stamp} type="button" aria-label={dateFormat.format(day)} aria-pressed={stamp === value}
            aria-current={stamp === ymd(new Date()) ? 'date' : undefined}
            onClick={() => { onChange(stamp); close(); }}>{i + 1}</button>;
        })}
      </div>
    </div>}
  </div>;
}

export function ViewClockPicker({ name, labelId, value, onChange }: PickerProps) {
  const [hours, minutes] = value.split(':');
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <div className="fm-clock-control" role="group" aria-labelledby={labelId}>
    <input type="hidden" name={name} value={isClock(value) ? value : ''} />
    <input id={labelId + '-control'} type="text" inputMode="numeric" maxLength={2} aria-label="Hours (0–23)" placeholder="HH" value={hours}
      onBlur={() => { if (hours.length === 1) onChange(`0${hours}:${minutes ?? ''}`); }}
      onChange={event => onChange(`${event.target.value.replace(/\D/g, '')}:${minutes ?? ''}`)} />
    <span aria-hidden>:</span>
    <input type="text" inputMode="numeric" maxLength={2} aria-label="Minutes (0–59)" placeholder="MM" value={minutes ?? ''}
      onBlur={() => { if (minutes?.length === 1) onChange(`${hours}:0${minutes}`); }}
      onChange={event => onChange(`${hours}:${event.target.value.replace(/\D/g, '')}`)} />
    <button type="button" className="fm-picker-trigger" aria-label="Choose time" aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}><Clock size={16} aria-hidden /></button>
    {anchor && <PopupMenu anchor={anchor} label="Time" singleChoice close={() => setAnchor(null)}
      items={clockChoices.map(clock => ({ key: clock, label: clock, checked: clock === value,
        action: () => { onChange(clock); anchor.focus(); } }))} />}
  </div>;
}
