// Fire host file (one type set). Not wired
// into the app.
//
// The token layer, composed:
//   Colour: Fire's, verbatim per theme and mode (fire/theme-factory/themes/*.ts): all four
//     theme families, light and dark.
//   One type, spacing and shape set for every theme and mode: Fire's own theme's (pitch) typography,
//     geometry, depth, iconography, motion, opacity and material, under Fire's names. Under the default
//     theme this is exactly what Fire's generated CSS emits, so the lifted dock, composer and orb look as
//     they do today; the other themes now take the same values (TYPE_SET_THEME_ID, uniformityFailures).
//   Petals (presentation.ts), under new semantic names only: the ladder's named gaps, radius by use,
//     the app sizes and type, touch, and per mode the paint, glass and elevation recipes in the theme's
//     colours.
//
// emit.ts turns `buildLayer()` into tokens.generated.css. The gates below run before anything is written.

import { CSS_ROLE_ALIASES, cssRoleName } from './fire/css-role-projection.ts';
import { validateThemeFamily } from './fire/theme-factory/compiler.ts';
import { REQUIRED_ROLES, type ThemeFamily, type ThemeMode, type TierName } from './fire/theme-factory/schema.ts';
import { brushLegacyTheme } from './fire/theme-factory/themes/brush-legacy.ts';
import { constellationTheme } from './fire/theme-factory/themes/constellation.ts';
import { meridianTheme } from './fire/theme-factory/themes/meridian.ts';
import { pitchTheme } from './fire/theme-factory/themes/pitch.ts';
import { saintElmoTheme } from './fire/theme-factory/themes/saint-elmo.ts';
import { at, type Paint, parsePaint, solid, stackContrast } from './paint.ts';
import {
  fills,
  type ModeKind,
  modePaints,
  modePresentation,
  type Roles,
  RULE_MINIMUM,
  RULE_STRENGTH,
  selectionPaint,
  semanticGeometry,
  textureDefaults,
  touch,
  touchReduced,
} from './presentation.ts';

/**
 * Every Fire and Saint Elmo colour theme on the web, then fire's own. Fire's settings manifest lists
 * the first four (themeCatalog); the native apps carry three of them. Brush Legacy (brush-legacy) is Brush
 * mini's colours as a theme; theme-catalog.ts adds it to Fire's list for the theme
 * menu and the appearance boot. `name` is what the menu shows; `id` is the attribute.
 */
export const THEMES: readonly ThemeFamily[] = [pitchTheme, saintElmoTheme, constellationTheme, meridianTheme, brushLegacyTheme];

/** Fire's appearanceProjection.defaultThemeId, and what Fire's index.html sets today. */
export const DEFAULT_THEME_ID = 'pitch';
export const MODES: readonly ModeKind[] = ['light', 'dark'];

/**
 * One type, spacing and shape set for every theme and mode ("just pick one, make
 * everything the same"): Fire's own theme (pitch), which is what Fire shows by default. Its
 * typography, geometry, depth, iconography, motion, opacity and material tiers are emitted once, on
 * :root and every themed element. Themes differ only in colour, and in the colour inside shadows and glass.
 */
export const TYPE_SET_THEME_ID = 'pitch';
const UNIFORM_TIERS = [
  'typography',
  'geometry',
  'depth',
  'iconography',
  'motion',
  'opacity',
  'material',
] as const satisfies readonly TierName[];

/**
 * The popup glass material (how opaque, blurred, grainy and saturated it is). Fire's own theme sets it
 * per mode, so it follows Fire's light and dark values, identically in every theme.
 */
export const GLASS_MATERIAL = ['popupFillOpacity', 'popupBlur', 'popupGrainOpacity', 'popupSaturation'] as const;

export interface ThemeBlock {
  id: string;
  name: string;
  /** Roles that are the same in light and dark: emitted once per theme. Empty since the one set. */
  theme: Roles;
  modes: Record<ModeKind, Roles>;
}

export interface Layer {
  /** On :root and every themed element: the one type/spacing/shape set, the new semantic roles, touch. */
  shared: Roles;
  /** Fire's legacy CSS names (css-role-projection.ts: --s1, --settings-page, --cta…), already kebab. */
  fireAliases: Record<string, string>;
  reduced: Roles;
  themes: ThemeBlock[];
}

const str = (tier: Record<string, string | number>): Roles =>
  Object.fromEntries(Object.entries(tier).map(([k, v]) => [k, String(v)]));

const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

const typeSetTheme = (): ThemeFamily => {
  const theme = THEMES.find((t) => t.id === TYPE_SET_THEME_ID);
  if (!theme) throw new Error(`no theme ${TYPE_SET_THEME_ID}`);
  return theme;
};

/** Fire's (pitch) non-colour tiers. They are the same in its light and dark modes; this checks it. */
export function typeSet(): Roles {
  const { modes } = typeSetTheme();
  const roles: Roles = {};
  for (const tier of UNIFORM_TIERS) {
    if (!same(modes.light[tier], modes.dark[tier])) {
      throw new Error(`${TYPE_SET_THEME_ID}.${tier} differs between light and dark; the one set needs one value`);
    }
    Object.assign(roles, str(modes.light[tier]));
  }
  return roles;
}

/** One theme's block: its colour roles per mode, Fire's glass material, and the paint, glass and elevation derived from
 *  its colours. Exported for made-themes.ts, which builds a theme the user makes the same way. */
export function themeBlock(theme: ThemeFamily): ThemeBlock {
  const source = typeSetTheme();
  const modes: Record<ModeKind, Roles> = { light: {}, dark: {} };
  for (const kind of MODES) {
    const mode: ThemeMode = theme.modes[kind];
    Object.assign(modes[kind], str(mode.core), str(mode.expressive));
    for (const role of GLASS_MATERIAL) modes[kind][role] = String(source.modes[kind].expressive[role]);
    Object.assign(modes[kind], modePresentation(mode, kind));
  }
  return { id: theme.id, name: theme.name, theme: {}, modes };
}

export function buildLayer(): Layer {
  return {
    shared: { ...typeSet(), ...semanticGeometry, ...touch, ...textureDefaults },
    fireAliases: Object.fromEntries(
      Object.entries(CSS_ROLE_ALIASES).flatMap(([role, names]) => names.map((n) => [n, role])),
    ),
    reduced: touchReduced,
    themes: THEMES.map(themeBlock),
  };
}

// ---------------------------------------------------------------------------------------------------
// Gates. Each returns the failures; emit.ts refuses to write while any remain.

/** Fire's own validator, unchanged: every role present in both modes, and its 4.5:1 text pairs. */
export const fireFailures = () =>
  THEMES.flatMap((theme) => validateThemeFamily(theme).map((e) => `${theme.id}: ${e}`));

/** A drop-in for Fire's generated CSS: every role Fire's schema requires is still emitted. */
export function completenessFailures(layer: Layer = buildLayer()): string[] {
  const failures: string[] = [];
  for (const block of layer.themes) {
    for (const kind of MODES) {
      const have = new Set([...Object.keys(layer.shared), ...Object.keys(block.theme), ...Object.keys(block.modes[kind])]);
      for (const [tier, roles] of Object.entries(REQUIRED_ROLES)) {
        for (const role of roles) {
          if (!have.has(role)) failures.push(`${block.id}.${kind}: ${tier}.${role} is not emitted`);
        }
      }
    }
  }
  return failures;
}

/**
 * Fire's values stay Fire's: no Petals role may take a name Fire emits (its schema roles in every tier,
 * their -rgb channels, and its legacy aliases). This is what keeps the lifted dock exactly as it is.
 */
export function collisionFailures(layer: Layer = buildLayer()): string[] {
  const fire = new Set<string>();
  for (const roles of Object.values(REQUIRED_ROLES)) {
    for (const role of roles) fire.add(cssRoleName(role)).add(`${cssRoleName(role)}-rgb`);
  }
  for (const alias of Object.keys(layer.fireAliases)) fire.add(`--${alias}`);
  const ours = new Set([
    ...Object.keys(layer.shared).filter((role) => !(role in typeSet())),
    ...THEMES.flatMap((t) => MODES.flatMap((k) => Object.keys(modePresentation(t.modes[k], k)))),
  ]);
  return [...ours]
    .filter((role) => fire.has(cssRoleName(role)))
    .map((role) => `${cssRoleName(role)} is one of Fire's names; a Petals role must use a new one`);
}

/** A value with its colours taken out: what must match between themes and modes. */
const COLOUR_LITERAL = /color-mix\((?:[^()]|\([^()]*\))*\)|#[\da-f]{3,8}\b|rgba?\([^)]*\)|\btransparent\b/gi;
export const shapeOf = (value: string) => value.replace(COLOUR_LITERAL, 'C');

/**
 * One set: every token is the same in every theme and mode once its colours are taken out. Fonts,
 * sizes, weights, line heights, letter spacing, spacing, radius, motion, shadow geometry, gradient stops:
 * all must match. Only the popup glass material may differ, by mode, and then identically in every theme.
 */
export function uniformityFailures(layer: Layer = buildLayer()): string[] {
  const failures: string[] = [];
  const full = (block: ThemeBlock, kind: ModeKind): Roles => ({ ...layer.shared, ...block.theme, ...block.modes[kind] });
  const reference = layer.themes.find((t) => t.id === TYPE_SET_THEME_ID);
  if (!reference) return [`no ${TYPE_SET_THEME_ID} theme`];
  const base = full(reference, 'light');
  for (const block of layer.themes) {
    for (const kind of MODES) {
      const roles = full(block, kind);
      const modeReference = full(reference, kind);
      for (const role of new Set([...Object.keys(base), ...Object.keys(roles)])) {
        const value = roles[role];
        if (value === undefined || base[role] === undefined) {
          failures.push(`${block.id}.${kind}: ${role} is missing on one side`);
        } else if ((GLASS_MATERIAL as readonly string[]).includes(role)) {
          if (value !== modeReference[role]) failures.push(`${block.id}.${kind}: ${role} is ${value}, not ${modeReference[role]} as in every theme's ${kind} mode`);
        } else if (shapeOf(value) !== shapeOf(base[role] as string)) {
          failures.push(`${block.id}.${kind}: ${role} differs in more than colour (${value})`);
        }
      }
    }
  }
  return failures;
}

export interface ContrastCase {
  theme: string;
  mode: ModeKind;
  name: string;
  ratio: number;
}

export const CONTRAST_MINIMUM = 4.5;

/**
 * Words on what this layer really puts behind them, at the weakest stop of a gradient, as Petals'
 * version gate does (versions/version.ts stackContrast). Fire's own pairs are checked by fireFailures.
 */
export function glassContrast(themes: readonly ThemeFamily[] = THEMES): ContrastCase[] {
  const out: ContrastCase[] = [];
  for (const theme of themes) {
    for (const kind of MODES) {
      const mode = theme.modes[kind];
      const p = modePaints(mode, kind);
      const f = fills(kind, mode, p);
      const bg = solid(p.background);
      const word = (role: keyof ThemeMode['core']) => parsePaint(mode.core[role]);
      const check = (name: string, text: Paint, over: readonly Paint[]) =>
        out.push({ theme: theme.id, mode: kind, name, ratio: stackContrast(text, over) });
      for (const role of ['textPrimary', 'textSecondary', 'textTertiary'] as const) {
        check(`${role} on the backdrop's lit corner`, word(role), [bg, f.backdropLit]);
        check(`${role} on the backdrop's accent corner`, word(role), [bg, f.backdropAccent]);
        check(`${role} on a glass pane`, word(role), [bg, f.glassFill[1]]);
        check(`${role} on a field`, word(role), [bg, f.glassField[1]]);
      }
      for (const role of ['textPrimary', 'textSecondary'] as const) {
        check(`${role} on a float over words`, word(role), [bg, solid(p.text), f.glassFloat[1]]);
        check(`${role} on a current row`, word(role), [bg, f.rowFill]);
        check(`${role} on a hovered row`, word(role), [bg, f.tint]);
        check(`${role} on a family band`, word(role), [solid(p.card), f.familyBand]);
        check(`${role} on a family's current row`, word(role), [solid(p.card), f.familyBand, f.familySelected]);
        check(`${role} on the nav glass over words`, word(role), [bg, solid(p.text), f.glassNav]);
        check(`${role} selected`, word(role), [bg, selectionPaint(mode)]);
        check(`${role} selected on a card`, word(role), [solid(p.card), selectionPaint(mode)]);
      }
      check('actionPrimaryForeground on an action with its gloss', word('actionPrimaryForeground'), [
        word('actionPrimary'),
        at(f.gloss.rgb, f.gloss.alpha),
      ]);
    }
  }
  return out;
}

/**
 * The faintest rule Fire draws (too faint, it is gone in some themes): the status strip's rule over the composer, --border-subtle at half
 * strength on the dock's card. Faint by design, but it must read: at least RULE_MINIMUM against the card. The focused
 * workspace group's outline is the same rule on other grounds too; presentation.ts faintRule keeps both readable there. Every roster theme met it when this was set (the weakest, pitch light, at
 * 1.11:1); a made theme that falls short has its border-subtle moved by the smallest lightness step (made-themes.ts).
 */
export { RULE_MINIMUM, RULE_STRENGTH };

export function ruleContrast(themes: readonly ThemeFamily[] = THEMES): ContrastCase[] {
  const out: ContrastCase[] = [];
  for (const theme of themes) {
    for (const kind of MODES) {
      const core = theme.modes[kind].core;
      const card = solid(parsePaint(core.surfaceCard).rgb);
      const rule = parsePaint(core.borderSubtle);
      out.push({ theme: theme.id, mode: kind, name: 'the faint rule (borderSubtle at half) on surfaceCard',
        ratio: stackContrast({ rgb: rule.rgb, alpha: rule.alpha * RULE_STRENGTH }, [card]) });
    }
  }
  return out;
}

export const ruleFailures = () =>
  ruleContrast()
    .filter((c) => c.ratio < RULE_MINIMUM)
    .map((c) => `${c.theme}.${c.mode}: ${c.name} is ${c.ratio.toFixed(3)}:1, under ${RULE_MINIMUM}:1`);

export const glassFailures = () =>
  glassContrast()
    .filter((c) => c.ratio < CONTRAST_MINIMUM)
    .map((c) => `${c.theme}.${c.mode}: ${c.name} is ${c.ratio.toFixed(2)}:1, under ${CONTRAST_MINIMUM}:1`);
