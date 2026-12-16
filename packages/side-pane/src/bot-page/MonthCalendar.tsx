// A month grid for picking a day, as Orca 1.4.310 draws it for Pick a time…, in Fire's tokens.
// Ported from Orca 1.4.310 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):
//   src/renderer/src/components/ui/month-calendar.tsx (weeks from Sunday, arrows a day or a week, Home and End to the
//   week's ends, Page Up and Down a month; days outside `min`…`max` can't be picked or reached)
// Changes: Fire's icons (Phosphor) and classes; the names of months and days from the browser's own Intl, as Orca's
// uiDateTimeFormat reads them.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { label } from '@elmo/orca-bots/generated/bot-settings';

const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
const addDays = (day: Date, count: number): Date => new Date(day.getFullYear(), day.getMonth(), day.getDate() + count);
const monthStart = (day: Date): Date => new Date(day.getFullYear(), day.getMonth(), 1);
const dayKey = (day: Date): string => `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`;

/** Moves by whole months, keeping the day of month where the target month has it. */
function addMonths(day: Date, count: number): Date {
  const target = new Date(day.getFullYear(), day.getMonth() + count, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(day.getDate(), last));
}

function clamp(day: Date, min?: Date, max?: Date): Date {
  if (min && day < min) return min;
  return max && day > max ? max : day;
}

/** Weeks of the month starting Sunday, null where a cell falls outside it. */
function monthWeeks(month: Date): (Date | null)[][] {
  const cells: (Date | null)[] = Array.from({ length: month.getDay() }, () => null);
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  for (let date = 1; date <= days; date++) cells.push(new Date(month.getFullYear(), month.getMonth(), date));
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/** Days are local midnights; `min` and `max` bound what can be picked and reached. */
export function MonthCalendar({ selected, onSelect, today, min, max, autoFocus = false }: {
  selected: Date; onSelect: (day: Date) => void; today: Date; min?: Date; max?: Date; autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(selected);
  const [shown, setMonth] = useState(() => monthStart(selected));
  // Bounds can move while open (a day runs out), so never show a month before the first pickable one.
  const month = min && shown < monthStart(min) ? monthStart(min) : shown;
  const grid = useRef<HTMLTableElement>(null);
  const moved = useRef(autoFocus);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${dayKey(focused)}"]`)?.focus();
  }, [focused]);
  const focusDay = (day: Date) => {
    const next = clamp(day, min, max);
    moved.current = true;
    setFocused(next);
    setMonth(monthStart(next));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step: Record<string, () => Date> = {
      ArrowLeft: () => addDays(focused, -1), ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7), ArrowDown: () => addDays(focused, 7),
      Home: () => addDays(focused, -focused.getDay()), End: () => addDays(focused, 6 - focused.getDay()),
      PageUp: () => addMonths(focused, -1), PageDown: () => addMonths(focused, 1),
    };
    const next = step[event.key];
    if (next) {
      event.preventDefault();
      focusDay(next());
    }
  };
  const reachable = (day: Date) => day.getMonth() === month.getMonth() && day.getFullYear() === month.getFullYear()
    && sameDay(day, clamp(day, min, max));
  // The tab stop stays on an enabled day this month shows.
  const tabStop = reachable(focused) ? focused : reachable(selected) ? selected : clamp(month, min, max);
  const caption = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(month);
  const narrow = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
  const long = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
  const fullDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const weekdays = Array.from({ length: 7 }, (_, index) => addDays(month, index - month.getDay()));
  return (
    <div className="fm-month" data-month-calendar="">
      <div className="fm-month-head">
        <span className="fm-month-caption" aria-live="polite">{caption}</span>
        <button type="button" className="fm-bot-button fm-bot-button--ghost" aria-label={label('ui.monthCalendar.previous')}
          data-month-step="previous" disabled={min !== undefined && month <= monthStart(min)} onClick={() => setMonth(addMonths(month, -1))}>
          <CaretLeft aria-hidden="true" />
        </button>
        <button type="button" className="fm-bot-button fm-bot-button--ghost" aria-label={label('ui.monthCalendar.next')}
          data-month-step="next" disabled={max !== undefined && month >= monthStart(max)} onClick={() => setMonth(addMonths(month, 1))}>
          <CaretRight aria-hidden="true" />
        </button>
      </div>
      <table ref={grid} role="grid" aria-label={caption} className="fm-month-grid">
        <thead>
          <tr role="row">
            {weekdays.map((day) => (
              <th key={day.getDay()} scope="col" role="columnheader" abbr={long.format(day)}>{narrow.format(day)}</th>
            ))}
          </tr>
        </thead>
        <tbody onKeyDown={onKeyDown}>
          {monthWeeks(month).map((week, row) => (
            <tr key={row} role="row">
              {week.map((day, column) => {
                if (!day) return <td key={column} role="gridcell" />;
                const picked = sameDay(day, selected);
                const out = (min && day < min) || (max && day > max);
                return (
                  <td key={column} role="gridcell" aria-selected={picked}>
                    <button type="button" className="fm-month-day" data-day={dayKey(day)} data-picked={picked ? '' : undefined}
                      tabIndex={sameDay(day, tabStop) ? 0 : -1} disabled={out} aria-label={fullDate.format(day)}
                      aria-current={sameDay(day, today) ? 'date' : undefined}
                      onFocus={() => setFocused(day)} onClick={() => onSelect(day)}>
                      {day.getDate()}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
