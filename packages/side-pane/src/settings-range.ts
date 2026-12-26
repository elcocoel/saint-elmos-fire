import type { SettingField } from './settings-form';

/** At most this many steps between the ends: a wider range (Orca's 1–4096 terminals) stays a number field, as Orca
 *  draws it. */
const MAX_STEPS = 100;

export function rangeOf(field: SettingField) {
  if (field.kind !== 'number' || field.minimum === undefined || field.maximum === undefined || field.maximum <= field.minimum) return;
  const { minimum, maximum } = field;
  const step = field.percent ? Math.max(0.01, (maximum - minimum) / 100) : field.integer ? 1 : (maximum - minimum) / MAX_STEPS;
  return (maximum - minimum) / step <= MAX_STEPS ? { minimum, maximum, step } : undefined;
}

/** A number in the unit the app means: a fraction as a percent (Gemini's 0.5 as 50%), else the number and its unit. */
export function numberText(field: SettingField, value: number) {
  if (field.kind === 'number' && field.percent) return `${Math.round(value * 100)}%`;
  const text = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
  return field.unit ? `${text} ${field.unit}` : text;
}
