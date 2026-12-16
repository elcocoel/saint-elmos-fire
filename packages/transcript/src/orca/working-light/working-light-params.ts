// The working light's settings: a reference page's own and the
// controls added on a second pass (grain strength, turbulence speed, blur, depth, fade, attack). The defaults
// are tuned on the melded glow. The light is an edge-to-edge roll whose LEDs always
// meld: the cone's spread and the wedge went (they drew the rays and the fan) and a gentle centre lift took the wedge's place. Its accent is not here: the light takes the theme's colour.
// With `?tune` in the address the tuning overlay can change them; its values are kept in localStorage and apply only
// while `?tune` is there, so without it the app always draws the defaults.

export const WORKING_LIGHT_DEFAULTS = {
  activity: 6, // how often emitters flash
  reach: 0.27, // how high the light rises (share of its box)
  bright: 0.2,
  grain: 0.45, // how much of the surface is frosted
  grainStrength: 0.8, // how strong the frosting's speckle is (1 = the reference's; more goes past it)
  count: 330, // LEDs along the bottom, edge to edge (they always meld; more makes the flicker finer)
  chain: 0.995, // chance a flash sets off the next light
  turbulence: 0, // the liquid: how strongly it refracts the glow and draws its lines of light
  turbulenceSpeed: 2.9, // how fast the medium moves (0 = still; 1 = the reference's drift)
  below: 0.08, // how far below the pane's edge the emitters sit (share of the light's height)
  centre: 0.75, // centre lift: how much brighter and taller the light is in the middle than at the ends (0 = even)
  blur: 3, // how soft the light field is: a wider gather, smoothed upward too
  z: 1, // depth: 0 = the emitters right against the medium (tight, bright, little scattering), 1 = far behind it
  fade: 6000, // ms: switching on and off, eased; activity ramps with it
  attack: 600, // ms: how fast each flash rises (0 = at once, the reference)
} as const;

export type WorkingLightParams = { -readonly [K in keyof typeof WORKING_LIGHT_DEFAULTS]: number };
export type WorkingLightParam = keyof WorkingLightParams;

/** The sliders: [name, min, max, step], each default near the middle of its range where the user asked for room. */
export const WORKING_LIGHT_RANGES: readonly (readonly [WorkingLightParam, number, number, number])[] = [
  ['activity', 0.1, 6, 0.05], ['reach', 0.02, 0.4, 0.01], ['bright', 0.1, 2, 0.05],
  ['grain', 0, 1, 0.05], ['grainStrength', 0, 3, 0.05], ['chain', 0, 0.995, 0.005], ['turbulence', 0, 5, 0.05],
  ['turbulenceSpeed', 0, 8, 0.1], ['below', 0, 1, 0.01], ['centre', 0, 1, 0.01], ['count', 40, 600, 10],
  ['blur', 0, 3, 0.05], ['z', 0, 1, 0.01], ['fade', 100, 6000, 50], ['attack', 0, 600, 5],
];

const STORE = 'fire.working-light.tune';

/** True when the address asks for the tuning overlay (`?tune`). */
export function tuning(): boolean {
  try {
    return typeof location !== 'undefined' && new URLSearchParams(location.search).has('tune');
  } catch {
    return false;
  }
}

function stored(): Partial<WorkingLightParams> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    const out: Partial<WorkingLightParams> = {};
    for (const [key] of WORKING_LIGHT_RANGES) if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) out[key] = raw[key] as number;
    return out;
  } catch {
    return {};
  }
}

let current: WorkingLightParams = { ...WORKING_LIGHT_DEFAULTS, ...(tuning() ? stored() : {}) };
const listeners = new Set<(changed: WorkingLightParam | null) => void>();

export function workingLightParams(): WorkingLightParams {
  return current;
}

/** Change one setting (the tuning overlay); every light picks it up on its next frame. */
export function setWorkingLightParam(key: WorkingLightParam, value: number): void {
  current = { ...current, [key]: value };
  try { localStorage.setItem(STORE, JSON.stringify(current)); } catch { /* private mode: the value still applies */ }
  for (const listener of listeners) listener(key);
}

/** Back to the defaults (the overlay's Reset). */
export function resetWorkingLightParams(): void {
  current = { ...WORKING_LIGHT_DEFAULTS };
  try { localStorage.removeItem(STORE); } catch { /* nothing kept */ }
  for (const listener of listeners) listener(null);
}

export function onWorkingLightParams(listener: (changed: WorkingLightParam | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
