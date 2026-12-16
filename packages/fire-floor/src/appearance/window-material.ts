export const materialChoices = [
  { value: 'off', label: 'Opaque' },
  { value: 'translucent', label: 'Translucent' },
  { value: 'blur', label: 'Blurred' },
] as const;
export type Material = typeof materialChoices[number]['value'];
type MaterialState = { mode: Material; effective: Material };
const method = 'window.material';

function isMaterial(raw: unknown): raw is Material {
  return materialChoices.some(choice => choice.value === raw);
}
export function materialSupported() {
  return window.fireShell?.capabilities.includes(method) === true;
}
function materialState(raw: unknown): MaterialState | undefined {
  const value = raw as Record<string, unknown> | undefined;
  if (isMaterial(value?.mode) && isMaterial(value?.effective)) return { mode: value.mode, effective: value.effective };
}
export async function readWindowMaterial() {
  if (!materialSupported()) return undefined;
  try { return materialState(await window.fireShell?.send({ type: method })); }
  catch { return undefined; }
}
export async function writeWindowMaterial(mode: Material) {
  if (!materialSupported()) return undefined;
  try { return materialState(await window.fireShell?.send({ type: method, mode, confirmed: true })); }
  catch { return undefined; }
}
export function applyWindowMaterial(raw: unknown, reduceEffects: boolean) {
  const state = materialState(raw);
  document.documentElement.toggleAttribute('data-fire-window-material',
    !!state && state.effective !== 'off' && !reduceEffects);
}
