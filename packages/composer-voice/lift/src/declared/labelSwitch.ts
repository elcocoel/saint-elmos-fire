// A resolved action-label switch. Binding lookup remains the interpreter's job;
// this twin owns only the shared truthiness + fallback rule once values resolve.

export type ResolvedLabelAction = {
  label?: unknown;
  labelSwitch?: {
    when?: unknown;
    onTrue?: unknown;
    onFalse?: unknown;
  };
};

function passesWhen(value: unknown): boolean {
  if (value == null || value === false || value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function display(value: unknown): string {
  if (value == null || typeof value === 'object') return '';
  return String(value);
}

export function resolveActionLabel(action: ResolvedLabelAction, fallback: string): string {
  const switched = action.labelSwitch;
  const selected = switched
    ? (passesWhen(switched.when) ? switched.onTrue : switched.onFalse)
    : undefined;
  return display(selected) || display(action.label) || fallback;
}
