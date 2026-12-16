import { useEffect, useRef, useState } from 'react';
import { RangeSlider } from '@elmo/ui/RangeSlider';
import type { SettingField } from './settings-form';
import { numberText, rangeOf } from './settings-range';

type NumberField = Extract<SettingField, { kind: 'number' }>;

/** A number with a known range: Fire's slider (Orca's Scroll speed), its value, both ends, and Reset to the app's
 *  default. */
export function SettingsRange({ field, value, enabled, labelledBy, describedBy, edit }: {
  field: NumberField; value: number | undefined; enabled: boolean; labelledBy: string; describedBy?: string;
  edit: (value: number, trigger: HTMLElement) => void;
}) {
  const range = rangeOf(field)!;
  const fallback = typeof field.default === 'number' ? field.default : range.minimum;
  const [draft, setDraft] = useState<number>();
  const slider = useRef<HTMLSpanElement>(null);
  const current = draft ?? value ?? fallback;
  useEffect(() => { setDraft(undefined); }, [value]);
  const differs = typeof field.default === 'number' && value !== undefined && value !== field.default;
  return <div className="fm-settings-range" aria-labelledby={labelledBy} aria-describedby={describedBy} role="group">
    <div className="fm-settings-range-head">
      <output>{numberText(field, current)}</output>
      {enabled && differs && <button type="button" className="fm-overlay-control" aria-label={`Reset ${field.label}`}
        // The app's default, written as a value: every app takes it, where not every app takes a cleared key.
        onClick={event => { if (typeof field.default === 'number') edit(field.default, event.currentTarget); }}>Reset</button>}
    </div>
    <span className="fm-settings-range-track" ref={slider}>
      <span>{numberText(field, range.minimum)}</span>
      <RangeSlider label={field.label} min={range.minimum} max={range.maximum} step={range.step} value={current}
        valueText={numberText(field, current)} disabled={!enabled} change={setDraft} commit={() => {
          const trigger = slider.current?.querySelector('button');
          if (draft !== undefined && draft !== value && trigger) edit(draft, trigger);
        }} />
      <span>{numberText(field, range.maximum)}</span>
    </span>
  </div>;
}
