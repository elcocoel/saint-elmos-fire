// The working light's tuning overlay: only with `?tune` in the address. The reference's sliders over the real app,
// their values kept in localStorage, and "Copy values" so the user can send their picks. Without `?tune` nothing here
// runs and the app looks exactly like the app.
import {
  WORKING_LIGHT_RANGES, resetWorkingLightParams, setWorkingLightParam, tuning, workingLightParams,
} from './working-light-params';

let mounted = false;

/** The sliders' names, as words (Copy values keeps the setting names). */
const LABELS: Record<string, string> = {
  grainStrength: 'grain strength', turbulenceSpeed: 'turbulence speed', z: 'depth (z)', fade: 'fade (ms)', attack: 'attack (ms)',
  centre: 'centre lift',
};

/** Mount the overlay once per page, if the address asks for it. */
export function mountWorkingLightTuner(): void {
  if (mounted || !tuning() || typeof document === 'undefined') return;
  mounted = true;
  const panel = document.createElement('div');
  panel.className = 'fm-working-light-tuner';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', 'Working light tuning');
  const title = document.createElement('div');
  title.className = 'fm-working-light-tuner-title';
  title.textContent = 'Working light';
  panel.append(title);
  const inputs = new Map<string, [HTMLInputElement, HTMLOutputElement]>();
  for (const [key, min, max, step] of WORKING_LIGHT_RANGES) {
    const row = document.createElement('label');
    const name = document.createElement('span');
    name.textContent = LABELS[key] ?? key;
    const range = Object.assign(document.createElement('input'), { type: 'range', min: String(min), max: String(max), step: String(step) });
    const out = document.createElement('output');
    range.oninput = () => {
      setWorkingLightParam(key, Number(range.value));
      out.value = range.value;
    };
    row.append(name, range, out);
    panel.append(row);
    inputs.set(key, [range, out]);
  }
  const sync = () => {
    const P = workingLightParams();
    for (const [key, [range, out]] of inputs) { range.value = String(P[key as keyof typeof P]); out.value = range.value; }
  };
  sync();
  const actions = document.createElement('div');
  actions.className = 'fm-working-light-tuner-actions';
  const copy = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Copy values' });
  const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Reset' });
  const note = document.createElement('span');
  copy.onclick = async () => {
    const P = workingLightParams();
    const text = JSON.stringify(Object.fromEntries(WORKING_LIGHT_RANGES.map(([key]) => [key, P[key]])));
    try {
      await navigator.clipboard.writeText(text);
      note.textContent = 'Copied';
    } catch {
      // no clipboard here: show the values, selected, to copy by hand
      note.textContent = text;
      getSelection()?.selectAllChildren(note);
    }
  };
  reset.onclick = () => { resetWorkingLightParams(); sync(); note.textContent = ''; };
  actions.append(copy, reset, note);
  panel.append(actions);
  document.body.append(panel);
}
