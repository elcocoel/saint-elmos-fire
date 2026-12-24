// One metric, one format, wherever Fire shows it: an app's own usage page, Stats & Usage and its days. The bridges send a
// value and its unit (engine/saint_elmo_kit/usage.py, METRICS); time reads as a turn's does, money as the strip's does.
import { formatToolDuration } from '@elmo/transcript/orca/shared/native-chat-tool-run';
import { formatCurrencyAmount } from './orca/shared/currency-format';

const CENT = 0.01;

export function formatMeasure(value: number, unit?: string): string {
  if (unit === 'ms') return formatToolDuration(value) ?? '';
  if (unit === 'USD') return value > 0 && value < CENT ? `<${formatCurrencyAmount(CENT, unit)}` : formatCurrencyAmount(value, unit);
  if (unit === '%') return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
  // "1 day", "2 days": a counted unit is sent as its plural.
  return [value.toLocaleString(), value === 1 ? unit?.replace(/s$/, '') : unit].filter(Boolean).join(' ');
}
