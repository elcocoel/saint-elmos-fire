import type { PointerEvent } from 'react';
import './range-slider.css';

const steps: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 };

/** Fire's notification slider, shared wherever Settings needs the same control. */
export function RangeSlider({ label, value, min = 0, max = 100, step = 1, disabled = false, valueText, change, commit = () => {} }: {
  label: string; value: number; min?: number; max?: number; step?: number; disabled?: boolean; valueText?: string;
  change: (value: number) => void; commit?: () => void;
}) {
  const bound = (next: number) => Math.max(min, Math.min(max, Number((min + Math.round((next - min) / step) * step).toFixed(6))));
  function move(event: PointerEvent<HTMLButtonElement>) {
    const track = event.currentTarget.getBoundingClientRect();
    change(bound(min + (max - min) * (event.clientX - track.left) / track.width));
  }

  return <button type="button" role="slider" className="fm-volume-slider" aria-label={label}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={valueText} disabled={disabled}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      move(event);
    }}
    onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event); }}
    onLostPointerCapture={commit} onBlur={commit}
    onKeyDown={event => {
      const next = event.key === 'Home' ? min : event.key === 'End' ? max : value + step * steps[event.key];
      if (!Number.isFinite(next)) return;
      event.preventDefault();
      change(bound(next));
    }} onKeyUp={commit}>
    <span className="fm-volume-track"><span style={{ width: (100 * (value - min) / (max - min)) + '%' }} /></span>
  </button>;
}
