// fire host file: a theme the user makes.
//
// The user says "make a Coca-Cola theme" and their agent writes one (connect/THEMES.md); "make it metallic" and it
// edits it. A made theme is kept per user (<Fire folder>/themes/<id>.json, the engine's /api/themes), beside the
// roster, never changing it, and every door lists it after the roster's five. It stays one look:
//
//   - It is the Theme Factory's own shape (ThemeFamily, fire/theme-factory/schema.ts), colour roles only: `core` and
//     `expressive`, per mode. It names a `base` roster theme; any role it leaves out is the base's (declared, never a
//     silent fallback). Type, spacing, radius, motion and depth are the one set, as for every theme (layer.ts).
//   - It is compiled by the code that writes tokens.generated.css: layer.ts themeBlock (its paint, glass, shadows and
//     backdrop derived from its colours) and css.ts themeCss (the same selectors). So its block has the roster's shape.
//   - The factory's gates run on it (Fire's 4.5:1 pairs, compiler.ts; the glass cases, layer.ts glassContrast). A
//     colour that falls short is moved by the smallest lightness step that passes, hue and saturation kept: Brush
//     Legacy's method (themes/brush-legacy.ts). Nothing is refused; the answer says what moved (nudge, never
//     refuse). The code and terminal colours a theme sets itself are the exception: they stay, and a faint
//     one is reported (code-colours.ts, terminal-colours.ts).
//   - Material (step 6, presentation.ts textureDefaults): a made theme may also set a grain, brushed lines and a sheen
//     over the whole window (@elmo/ui/material.css), and Fire's own edge light, pane tint and dots. Off in the roster.
//
// Pure: no DOM and no Node, so the page compiles with it and the tests run it.

import { validateThemeFamily } from './fire/theme-factory/compiler.ts';
import { REQUIRED_ROLES, type ThemeFamily, type ThemeMode } from './fire/theme-factory/schema.ts';
import { CODE_ROLES, type CodeRole, faintCodeColours } from './code-colours.ts';
import { themeCss } from './css.ts';
import { CONTRAST_MINIMUM, GLASS_MATERIAL, glassContrast, MODES, RULE_MINIMUM, ruleContrast, THEMES, themeBlock } from './layer.ts';
import type { ModeKind, Roles } from './presentation.ts';
import { at, flatten, hexOf, hslToRgb, nudgeLightness, type Paint, parsePaint, type Rgb, stackContrast } from './paint.ts';
import { TERMINAL_ROLES, type TerminalRole } from './terminal-colours.ts';

// ---------------------------------------------------------------------------------------------------
// The shape an agent writes.

/** The material a made theme may set, per mode or for both: what each draws, its default (today's look) and its most. */
export const MATERIAL_ROLES = {
  textureGrain: { most: 0.3, words: 'a fine grain over the whole window' },
  textureBrushed: { most: 0.3, words: 'fine horizontal streaks, as brushed metal' },
  textureSheen: { most: 0.25, words: 'a soft diagonal light across the window' },
  materialEdgeLitOpacity: { most: 0.6, words: "the light from the edges of the pane that has the voice, in the accent" },
  materialEdgeLowOpacity: { most: 0.2, words: 'the tint over the pane in front' },
  // Below Fire's own strength the dots can't be seen; a theme that wants none says 0.
  materialGridDotOpacity: { least: 0.05, most: 0.3, words: 'the dots behind the conversation' },
} as const;
export type MaterialRole = keyof typeof MATERIAL_ROLES;
const TEXTURES = ['textureGrain', 'textureBrushed', 'textureSheen'] as const;

type CoreRole = (typeof REQUIRED_ROLES.core)[number];
type ExpressiveRole = (typeof REQUIRED_ROLES.expressive)[number] | 'workingLight' | CodeRole | TerminalRole;
/** Expressive roles that are colours (the rest is Fire's popup glass, one set for every theme). */
const EXPRESSIVE_COLOURS = [...REQUIRED_ROLES.expressive.filter((role) => !(GLASS_MATERIAL as readonly string[]).includes(role)), 'workingLight', ...CODE_ROLES, ...TERMINAL_ROLES] as const;

export type MadeMode = Readonly<{
  core?: Readonly<Partial<Record<CoreRole, string>>>;
  expressive?: Readonly<Partial<Record<ExpressiveRole, string>>>;
  material?: Readonly<Partial<Record<MaterialRole, number>>>;
}>;

export type MadeTheme = Readonly<{
  id: string;
  name: string;
  description?: string;
  /** The roster theme it starts from: every role it doesn't give is this theme's. */
  base: string;
  /** The themes it belongs with, in a word or two: the theme picker's heading for them (packages/ui/src/ThemePicker.tsx). */
  group?: string;
  /** Where it came from (a brand, a picture, a feeling), the factory's provenance, in the agent's words. */
  from?: string;
  defaultMode?: ModeKind;
  modes: Readonly<Record<ModeKind, MadeMode>>;
}>;

export type CompiledTheme = Readonly<{
  theme: MadeTheme;
  family: ThemeFamily;
  css: string;
  /** Its entry in the theme menu, in theme-catalog.ts's shape. */
  entry: CatalogEntry;
  /** What moved to pass the gates, in words ("dark accent #f40009 → #d50008, white on it was 4.00:1"). */
  nudged: string[];
  /** What was read differently from what was written, in words. */
  notes: string[];
}>;

export type CatalogEntry = Readonly<{
  id: string;
  name: string;
  description: string;
  nativeColorway: 'CSSOnlyProjection';
  projection: 'css';
  defaultMode: ModeKind;
  swatches: string[];
  /** The heading it stands under in the theme picker; without one, the made themes'. */
  group?: string;
  made: true;
  /** One of the made themes that come with the app, not the person's own. */
  shipped?: boolean;
}>;

export const ROSTER_IDS: readonly string[] = THEMES.map((t) => t.id);
export const DEFAULT_BASE = 'pitch';
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** A theme's id from its name: lower case, dashes; never a roster id (a made "pitch" is "pitch-mine"). */
export function madeThemeId(nameOrId: string): string {
  const slug = nameOrId.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '') || 'my-theme';
  return ROSTER_IDS.includes(slug) ? `${slug}-mine` : slug;
}

export const isMadeThemeId = (id: string) => ID.test(id) && !ROSTER_IDS.includes(id);

// ---------------------------------------------------------------------------------------------------
// Colours: what an agent may write, read into the factory's forms (#rrggbb, or rgb(r g b / a) when translucent).

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

const paintText = (rgb: Rgb, alpha: number) =>
  alpha >= 1 ? hexOf(rgb) : `rgb(${rgb.map((c) => Math.round(c)).join(' ')} / ${Number(alpha.toFixed(3))})`;

/** A colour as an agent may write it (#rgb, #rgba, #rrggbb, #rrggbbaa, rgb()/rgba(), hsl()/hsla()), in the
 *  factory's form; null when it isn't one. */
export function readColour(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  const hex = text.match(/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/);
  if (hex) {
    const digits = hex[1]!.length <= 4 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    const rgb = [0, 2, 4].map((i) => Number.parseInt(digits.slice(i, i + 2), 16)) as unknown as Rgb;
    const alpha = digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1;
    return paintText(rgb, alpha);
  }
  const fn = text.match(/^(rgba?|hsla?)\(\s*([^)]*)\)$/);
  if (!fn) return null;
  const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const num = (part: string, scale: number) => (part.endsWith('%') ? (Number.parseFloat(part) / 100) * scale : Number.parseFloat(part));
  const alpha = parts[3] === undefined ? 1 : clamp(num(parts[3], 1), 0, 1);
  if ([...parts.slice(0, 3)].some((p) => Number.isNaN(Number.parseFloat(p))) || Number.isNaN(alpha)) return null;
  if (fn[1]!.startsWith('rgb')) {
    const rgb = parts.slice(0, 3).map((p) => clamp(Math.round(num(p, 255)), 0, 255)) as unknown as Rgb;
    return paintText(rgb, alpha);
  }
  const h = ((Number.parseFloat(parts[0]!) % 360) + 360) % 360;
  const s = clamp(num(parts[1]!, 1), 0, 1);
  const l = clamp(num(parts[2]!, 1), 0, 1);
  return paintText(hslToRgb(h, s, l), alpha);
}

// ---------------------------------------------------------------------------------------------------
// Reading what the agent wrote: never a refusal. Whatever can't be read is said, and the base's value stays.

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function baseOf(value: unknown, notes: string[]): ThemeFamily {
  const wanted = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const found = THEMES.find((t) => t.id === wanted || t.name.toLowerCase() === wanted)
    ?? (wanted ? THEMES.find((t) => t.name.toLowerCase().includes(wanted) || t.id.includes(wanted)) : undefined);
  if (!found && wanted) notes.push(`There is no roster theme “${String(value)}” to start from, so it starts from ${themeName(DEFAULT_BASE)}.`);
  return found ?? THEMES.find((t) => t.id === DEFAULT_BASE)!;
}

const themeName = (id: string) => THEMES.find((t) => t.id === id)?.name ?? id;

function readMode(value: unknown, kind: ModeKind, notes: string[]): MadeMode {
  if (value === undefined) return {};
  if (!isObject(value)) {
    notes.push(`${kind} is not an object of roles; the base's ${kind} mode is used.`);
    return {};
  }
  const core: Record<string, string> = {};
  const expressive: Record<string, string> = {};
  const material: Record<string, number> = {};
  const colours = (tier: 'core' | 'expressive', roles: readonly string[], into: Record<string, string>) => {
    const given = value[tier];
    if (given === undefined) return;
    if (!isObject(given)) return void notes.push(`${kind}.${tier} is not an object of roles.`);
    for (const [role, raw] of Object.entries(given)) {
      if (!roles.includes(role)) {
        notes.push((GLASS_MATERIAL as readonly string[]).includes(role)
          ? `${kind}.${tier}.${role} is Fire's popup glass, one set for every theme, so it stays.`
          : `${kind}.${tier}.${role} is not a role here, so it was left out.`);
        continue;
      }
      const colour = readColour(raw);
      if (colour) into[role] = colour;
      else notes.push(`${kind}.${tier}.${role} “${String(raw)}” is not a colour I can read (hex, rgb or hsl), so the base's stays.`);
    }
  };
  colours('core', REQUIRED_ROLES.core, core);
  colours('expressive', EXPRESSIVE_COLOURS, expressive);
  readMaterial(value.material, `${kind}.material`, material, notes);
  for (const key of Object.keys(value)) {
    if (!['core', 'expressive', 'material'].includes(key)) {
      notes.push(`${kind}.${key} is not something a theme can set yet (one type, spacing and shape set for every theme), so it was left out.`);
    }
  }
  return { core, expressive, material };
}

function readMaterial(value: unknown, where: string, into: Record<string, number>, notes: string[]) {
  if (value === undefined) return;
  if (!isObject(value)) return void notes.push(`${where} is not an object of numbers.`);
  for (const [role, raw] of Object.entries(value)) {
    const spec: { least?: number; most: number } | undefined = MATERIAL_ROLES[role as MaterialRole];
    if (!spec) {
      notes.push(`${where}.${role} is not a material role (${Object.keys(MATERIAL_ROLES).join(', ')}), so it was left out.`);
      continue;
    }
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
    if (!Number.isFinite(n)) {
      notes.push(`${where}.${role} “${String(raw)}” is not a number, so it was left out.`);
      continue;
    }
    const kept = n > 0 ? clamp(n, spec.least ?? 0, spec.most) : 0;
    if (kept > n && n > 0) notes.push(`${where}.${role} ${n} is too faint to see; it is ${kept}.`);
    else if (kept !== n) notes.push(`${where}.${role} ${n} is past what reads well; it is ${kept}.`);
    into[role] = kept;
  }
}

/** What the agent wrote, read into a MadeTheme. Anything that can't be read is left at the base's, and said. */
export function readMadeTheme(input: unknown): { theme: MadeTheme; notes: string[] } {
  const notes: string[] = [];
  const raw = isObject(input) ? input : {};
  if (!isObject(input)) notes.push('The theme was not an object, so it is the base theme under a new name.');
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : 'My theme';
  if (name === 'My theme' && raw.name === undefined) notes.push('It had no name, so it is called “My theme”.');
  const idGiven = typeof raw.id === 'string' && raw.id.trim() ? raw.id : name;
  const id = madeThemeId(idGiven);
  if (typeof raw.id === 'string' && raw.id !== id) notes.push(`Its id is “${id}”.`);
  const base = baseOf(raw.base, notes);
  const modesIn = isObject(raw.modes) ? raw.modes : raw; // `light`/`dark` at the top are read too
  const both: Record<string, number> = {};
  readMaterial(raw.material, 'material', both, notes);
  const read = (kind: ModeKind): MadeMode => {
    const mode = readMode(modesIn[kind], kind, notes);
    return { ...mode, material: { ...both, ...mode.material } };
  };
  const defaultMode = raw.defaultMode === 'light' || raw.defaultMode === 'dark' ? raw.defaultMode : undefined;
  return {
    theme: {
      id,
      name,
      ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim().slice(0, 300) } : {}),
      base: base.id,
      ...(typeof raw.group === 'string' && raw.group.trim() ? { group: raw.group.trim().slice(0, 40) } : {}),
      ...(typeof raw.from === 'string' && raw.from.trim() ? { from: raw.from.trim().slice(0, 300) } : {}),
      ...(defaultMode ? { defaultMode } : {}),
      modes: { light: read('light'), dark: read('dark') },
    },
    notes,
  };
}

// ---------------------------------------------------------------------------------------------------
// The family: the base's every role, then the made theme's colours and material.

function familyOf(theme: MadeTheme): ThemeFamily {
  const base = THEMES.find((t) => t.id === theme.base) ?? THEMES.find((t) => t.id === DEFAULT_BASE)!;
  const mode = (kind: ModeKind): ThemeMode => {
    const from = base.modes[kind];
    const made = theme.modes[kind];
    const material = { ...from.material };
    for (const role of ['materialEdgeLitOpacity', 'materialEdgeLowOpacity', 'materialGridDotOpacity'] as const) {
      if (made.material?.[role] !== undefined) material[role] = made.material[role]!;
    }
    return {
      ...from,
      core: { ...from.core, ...made.core } as ThemeMode['core'],
      expressive: { ...from.expressive, ...made.expressive } as ThemeMode['expressive'],
      material,
    };
  };
  return { id: theme.id, name: theme.name, modes: { light: mode('light'), dark: mode('dark') }, icons: base.icons };
}

// ---------------------------------------------------------------------------------------------------
// The gates, and the nudge.

/** Fire's text pairs (compiler.ts CONTRAST_PAIRS and EXPRESSIVE_CONTRAST_PAIRS, the lifted validator's own list). */
const PAIRS: readonly (readonly ['core' | 'expressive', string, string])[] = [
  ['core', 'foreground', 'background'],
  ['core', 'textPrimary', 'background'],
  ['core', 'textPrimary', 'surfaceCard'],
  ['core', 'textSecondary', 'background'],
  ['core', 'textSecondary', 'surfaceCard'],
  ['core', 'textTertiary', 'background'],
  ['core', 'textTertiary', 'surfaceCard'],
  ['core', 'accentText', 'background'],
  ['core', 'accentText', 'surfaceCard'],
  ['core', 'accentForeground', 'accent'],
  ['core', 'actionPrimaryForeground', 'actionPrimary'],
  ['core', 'avatarForeground', 'avatarSurface'],
  ['expressive', 'codeBlockText', 'codeBlockBg'],
];

const tierOf = (family: ThemeFamily, kind: ModeKind, tier: 'core' | 'expressive') =>
  family.modes[kind][tier] as unknown as Record<string, string | number>;

/** The pairs Fire's validator reads must be opaque: a translucent one is laid on its mode's background. */
function opaquePairs(family: ThemeFamily, notes: string[]) {
  for (const kind of MODES) {
    const bg = parsePaint(family.modes[kind].core.background);
    for (const [tier, fg, back] of PAIRS) {
      for (const role of [fg, back]) {
        const roles = tierOf(family, kind, tier);
        const paint = parsePaint(roles[role]!);
        if (paint.alpha < 1) {
          const solidValue = hexOf(flatten([{ ...bg, alpha: 1 }, paint]));
          notes.push(`${kind}.${tier}.${role} was see-through; text sits on it, so it is ${solidValue} (it laid on the background).`);
          roles[role] = solidValue;
        }
      }
    }
  }
}

type Failure = { kind: ModeKind; tier: 'core' | 'expressive'; role: string; against?: string; ratio: number; what: string };

function pairFailures(family: ThemeFamily): Failure[] {
  const out: Failure[] = [];
  for (const kind of MODES) {
    for (const [tier, fg, back] of PAIRS) {
      const roles = tierOf(family, kind, tier);
      const ratio = stackContrast(parsePaint(roles[fg]!), [parsePaint(roles[back]!)]);
      if (ratio < CONTRAST_MINIMUM) out.push({ kind, tier, role: fg, against: back, ratio, what: `${fg} on ${back}` });
    }
  }
  return out;
}

function glassFailuresOf(family: ThemeFamily): Failure[] {
  return glassContrast([family])
    .filter((c) => c.ratio < CONTRAST_MINIMUM)
    .map((c) => {
      const role = c.name.split(' ')[0]!;
      // The action's words sit on its fill (and its gloss): the fill may move, as for Fire's pair.
      return { kind: c.mode, tier: 'core' as const, role, ...(role === 'actionPrimaryForeground' ? { against: 'actionPrimary' } : {}), ratio: c.ratio, what: c.name };
    });
}

/** The faint rule (layer.ts ruleContrast): only the rule's colour moves, never the card it lies on. */
function ruleFailuresOf(family: ThemeFamily): Failure[] {
  return ruleContrast([family])
    .filter((c) => c.ratio < RULE_MINIMUM)
    .map((c) => ({ kind: c.mode, tier: 'core' as const, role: 'borderSubtle', ratio: c.ratio, what: c.name }));
}

/** The sheen lies over the words: the main text must still read through it at its brightest. */
function sheenFailures(family: ThemeFamily, theme: MadeTheme): Failure[] {
  const out: Failure[] = [];
  for (const kind of MODES) {
    const sheen = theme.modes[kind].material?.textureSheen ?? 0;
    if (!sheen) continue;
    const core = family.modes[kind].core;
    const light = at(lightOf(family, kind), sheen);
    for (const text of ['textPrimary', 'textSecondary'] as const) {
      for (const back of ['background', 'surfaceCard'] as const) {
        const bg = parsePaint(core[back]);
        const fg = parsePaint(core[text]);
        const ratio = stackContrastOver(fg, bg, light);
        if (ratio < CONTRAST_MINIMUM) out.push({ kind, tier: 'core', role: 'textureSheen', ratio, what: `${text} on ${back} under the sheen` });
      }
    }
  }
  return out;
}

/** Text on a background, both under a translucent light. */
function stackContrastOver(text: Paint, background: Paint, over: Paint): number {
  const withText = flatten([background, text, over]);
  const without = flatten([background, over]);
  return stackContrast({ rgb: withText, alpha: 1 }, [{ rgb: without, alpha: 1 }]);
}

/** The sheen's light: white in a light mode, the theme's text colour in a dark one (presentation.ts's `hi`). */
const lightOf = (family: ThemeFamily, kind: ModeKind): Rgb =>
  kind === 'light' ? [255, 255, 255] : parsePaint(family.modes[kind].core.textPrimary).rgb;

/** The page's own surfaces: words on them move, never the surface (it carries everything else). */
const SURFACES = new Set(['background', 'surfaceCard']);

function failuresOf(family: ThemeFamily, theme: MadeTheme) {
  return [...pairFailures(family), ...glassFailuresOf(family), ...sheenFailures(family, theme), ...ruleFailuresOf(family)];
}

/** Every failing pair fixed by the smallest move: the text first, then (when the text can't move far enough, as white
 *  on a bright red) its background; the sheen is turned down. Returns what moved. */
function nudge(family: ThemeFamily, theme: MadeTheme): { theme: MadeTheme; nudged: string[] } {
  const nudged: string[] = [];
  const moved = new Map<string, { from: string; to: string; why: string }>();
  let made = theme;
  for (let round = 0; round < 40; round += 1) {
    const failing = failuresOf(family, made);
    if (!failing.length) break;
    const f = failing[0]!;
    const still = () => failuresOf(family, made).some((g) => g.kind === f.kind && g.what === f.what);
    if (f.role === 'textureSheen') {
      const material = { ...made.modes[f.kind].material };
      const was = material.textureSheen ?? 0;
      let next = was;
      while (next > 0) {
        next = Math.max(0, Math.round((next - 0.01) * 100) / 100);
        made = { ...made, modes: { ...made.modes, [f.kind]: { ...made.modes[f.kind], material: { ...material, textureSheen: next } } } };
        if (!still()) break;
      }
      nudged.push(`${f.kind} sheen ${was} → ${next}: ${f.what} was ${f.ratio.toFixed(2)}:1`);
      continue;
    }
    const roles = tierOf(family, f.kind, f.tier);
    const move = (role: string) => {
      const before = String(roles[role]);
      const found = nudgeLightness(before, (candidate) => {
        roles[role] = candidate;
        const ok = !still();
        roles[role] = before;
        return ok;
      });
      return found ? { role, before, ...found } : null;
    };
    // Words on a fill (white on a red button): whichever of the two moves less, the words on a tie, as Brush Legacy's
    // accent was darkened when its words couldn't pass by getting lighter. Words on the page's surfaces: the words.
    const options = [move(f.role), f.against && !SURFACES.has(f.against) ? move(f.against) : null]
      .filter((o): o is NonNullable<typeof o> => !!o)
      .sort((a, b) => a.step - b.step);
    const best = options[0];
    if (!best) {
      nudged.push(`${f.kind} ${f.what} stays at ${f.ratio.toFixed(2)}:1: no lightness step passes`);
      break;
    }
    roles[best.role] = best.value;
    const key = `${f.kind} ${best.role}`;
    const was = moved.get(key);
    moved.set(key, { from: was?.from ?? best.before, to: best.value, why: was?.why ?? `${f.what} was ${f.ratio.toFixed(2)}:1` });
  }
  // One line per colour that moved: where it started, where it ended, and the first reason.
  for (const [key, { from, to, why }] of moved) nudged.push(`${key} ${from} → ${to}: ${why}`);
  return { theme: made, nudged };
}

// ---------------------------------------------------------------------------------------------------
// The compile: the gates' result, the block, the CSS, the menu entry.

const num = (n: number) => String(Number(n.toFixed(3)));

/** The material roles a mode's block carries (presentation.ts textureDefaults, Fire's material roles), as CSS values. */
function materialRoles(family: ThemeFamily, theme: MadeTheme, kind: ModeKind): Roles {
  const m = theme.modes[kind].material ?? {};
  const textures = Object.fromEntries(TEXTURES.map((role) => [role, num(m[role] ?? 0)]));
  const on = TEXTURES.some((role) => (m[role] ?? 0) > 0);
  const fire = family.modes[kind].material;
  return {
    textureLayer: on ? 'block' : 'none',
    ...textures,
    textureLight: hexOf(lightOf(family, kind)),
    materialEdgeLitOpacity: num(Number(fire.materialEdgeLitOpacity)),
    materialEdgeLowOpacity: num(Number(fire.materialEdgeLowOpacity)),
    materialGridDotOpacity: num(Number(fire.materialGridDotOpacity)),
  };
}

const safeComment = (text: string) => text.replace(/\*\//g, '* /').replace(/[{}\r\n]+/g, ' ');

/** What the agent wrote → the theme the window draws: read, built on its base, gated and nudged, compiled. */
export function compileMadeTheme(input: unknown): CompiledTheme {
  const { theme: read, notes } = readMadeTheme(input);
  const family = familyOf(read);
  opaquePairs(family, notes);
  const { theme, nudged } = nudge(family, read);
  // What was nudged is kept in the theme as saved, so the file says what the window draws.
  const saved: MadeTheme = {
    ...theme,
    modes: Object.fromEntries(MODES.map((kind) => {
      const core = family.modes[kind].core as unknown as Record<string, string>;
      const expressive = family.modes[kind].expressive as unknown as Record<string, string>;
      const given = theme.modes[kind];
      const changed = (tier: Record<string, string>, base: Record<string, string | number>) =>
        Object.fromEntries(Object.entries(tier).filter(([role, value]) => String(base[role]) !== value || role in (given.core ?? {}) || role in (given.expressive ?? {})));
      const base = THEMES.find((t) => t.id === theme.base)!.modes[kind];
      const coreOut = changed(core, base.core as unknown as Record<string, string>);
      const expressiveOut = Object.fromEntries(Object.entries(changed(expressive, base.expressive as unknown as Record<string, string>))
        .filter(([role]) => (EXPRESSIVE_COLOURS as readonly string[]).includes(role)));
      return [kind, {
        ...(Object.keys(coreOut).length ? { core: coreOut } : {}),
        ...(Object.keys(expressiveOut).length ? { expressive: expressiveOut } : {}),
        ...(given.material && Object.keys(given.material).length ? { material: given.material } : {}),
      }];
    })) as unknown as MadeTheme['modes'],
  };
  for (const kind of MODES) {
    for (const { role, value, ratio } of faintCodeColours(family.modes[kind])) {
      notes.push(`${kind}.expressive.${role} ${value} is ${ratio.toFixed(2)}:1 on the background, under ${CONTRAST_MINIMUM}:1. It stays as written.`);
    }
    const { terminalForeground: words, terminalBackground: ground = family.modes[kind].core.surfaceCard } = saved.modes[kind].expressive ?? {};
    const ratio = words ? stackContrast(parsePaint(words), [parsePaint(ground)]) : CONTRAST_MINIMUM;
    if (ratio < CONTRAST_MINIMUM) {
      notes.push(`${kind}.expressive.terminalForeground ${words} is ${ratio.toFixed(2)}:1 on the terminal's background, under ${CONTRAST_MINIMUM}:1. It stays as written.`);
    }
  }
  // An optional role (workingLight, the code and terminal colours) may be set in one mode only, so the parity check is left out.
  const factory = validateThemeFamily(family).filter((error) => !error.includes('role parity failed'));
  for (const error of factory) nudged.push(`the factory's check still says: ${error}`);
  const block = themeBlock(family);
  for (const kind of MODES) Object.assign(block.modes[kind], materialRoles(family, saved, kind));
  const css = themeCss({ ...block, name: safeComment(saved.name) }).join('\n\n');
  const defaultMode = saved.defaultMode ?? 'dark';
  const core = family.modes[defaultMode].core;
  const entry: CatalogEntry = {
    id: saved.id,
    name: saved.name,
    description: saved.description ?? `Made${saved.from ? ` from ${saved.from}` : ''}, on ${themeName(saved.base)}.`,
    nativeColorway: 'CSSOnlyProjection',
    projection: 'css',
    defaultMode,
    swatches: [core.background, core.surfaceCard, core.accent, core.textPrimary, core.statusSuccess, core.statusError]
      .map((c) => hexOf(parsePaint(c).rgb)),
    ...(saved.group ? { group: saved.group } : {}),
    made: true,
  };
  return { theme: saved, family, css: `/* A theme the user made: ${safeComment(saved.name)} (${saved.id}), on ${saved.base}. */\n${css}`, entry, nudged, notes };
}
