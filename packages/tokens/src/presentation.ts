// Fire host file (a soft backdrop and every preview size named). Not wired into the app.
//
// The presentation half of the token layer: Petals' proportions, sizes, radius and elevation, under NEW
// semantic names only. Fire's own names (--radius-sm…3xl, --shadow-control…media, --space-*,
// --composition-*) keep Fire's values per theme (layer.ts), so the lifted dock, composer and orb look
// exactly as they do today. Elevation is Petals' depth exactly: nothing is added to it.
//
// Petals is an earlier design system by the same maker: its ladder and sizes, its radius, shadow, glass,
// gradient and motion, and its floating box sizes are used here. It paints with four primitives (Ink, Gray, Mint, Ground) and flips them per surface (ground, ink,
// mint). Here the same recipes take their paints from the Fire theme mode in force:
//   Petals Ink    → the theme's shadow ink   (Fire `surfaceOverlay` channels: the colour Fire already
//                                              shades with, e.g. under the orb face)
//   Petals Ground → the theme's light        (white on light modes; `textPrimary` on dark modes)
//   Petals Mint   → the theme's `accent`
//   Petals ground surface → Fire light mode;  Petals ink surface → Fire dark mode.
//
// Panes: Fire has no canvas behind it, so panes sit edge to edge, divided by `--hairline`, filled
// with `--glass-sheen, --glass-fill` and given no radius and no shadow. The `float` names are for what
// genuinely floats over a pane (a menu, a popover), never for a pane.

import { codeColours } from './code-colours.ts';
import type { ThemeMode } from './fire/theme-factory/schema.ts';
import { at, css, flatten, mix, nudgeLightness, type Paint, parsePaint, type Rgb, rgbOf, shadow, solid, stackContrast, stepPaint } from './paint.ts';

export type ModeKind = 'light' | 'dark';
export type Roles = Record<string, string>;

// ---------------------------------------------------------------------------------------------------
// Geometry: new names, one set for every theme. Fire's own geometry roles are not touched.

/**
 * Petals' ladder, the steps Fire's `space-*` roles don't already name. Fire's
 * space-1 … space-12 sit on the same ladder at 4, 8, 12, 16, 24, 32 and 48 and keep their own values.
 */
const ladder = {
  spaceTextGap: '0.75rem', // Petals Text gap (12)
  spaceBlockGap: '1.5rem', // Petals Block gap (24)
  spaceColumnGap: '3rem', // Petals Column gap (48)
  spacePageInset: '4.5rem', // Petals Page inset (72)
  spaceSectionPadding: '7rem', // Petals Section padding (112)
} as const;

/**
 * Petals' radius, by what it's for. "Petals' corners stay straight in the drawings.
 * Softness lives on the things you touch." A pane has none.
 */
const radius = {
  radiusRow: '8px', // Petals item: a row of the side panel
  radiusControl: '13px', // Petals sm: a button, a chip, an input in the new shell
  radiusNote: '18px', // Petals md: a note
  radiusFieldNested: '18px', // Petals field-nested: a button inside a field (26 − inset 8)
  radiusCard: '26px', // Petals lg: a card inside a pane
  radiusField: '26px', // Petals field
  radiusFloat: '30px', // Petals xl: a menu or popover over a pane
  radiusPill: '9999px', // Petals pill
  radiusBadge: '6px', // an agent badge (18px)
} as const;

/**
 * The app's sizes from Petals: "professional desktop software … forty
 * minutes of work at a glance".
 */
const sizes = {
  sizeRow: '2rem', // Row height 32: one row of the sidebar
  sizeControl: '3rem', // Control height 48: a bar, the sidebar head
  sizeRail: '3rem', // the icon rail: Space 8 + a 32px icon button + Space 8 (Petals SideRail)
  sizeSidebar: '16.5rem', // Sidebar width 264
  sizeBotPanel: '21.875rem', // an Orca bot's right panel: Orca 1.4.301's right sidebar width (350, profile defaults)
  sizeTabMin: '9rem', // a tab's minimum: Orca's 144, its name legible beside its mark and its ×; a fuller row scrolls
  sizePaneMin: '20rem', // a pane's minimum on the floor: Orca's centre minimum 320; a fuller window scrolls sideways
  sizePageMin: '13.75rem', // a bot's page's minimum beside its chat: Orca's sidebar minimum 220
  sizeIcon: '1.125rem', // Icon size 18
  sizeIconSmall: '1rem', // Icon small 16, beside UI text
  sizeFloat: '30rem', // Petals' float width 480
  sizeList: '20rem', // Petals' float list width 320
  stroke: '1px', // Petals Stroke: every line
  strokeHeavy: '2px', // a heavy line or a focus ring is twice it
  // Approved in the preview: the shell's controls and marks.
  sizeButton: '2.5rem', // a button or chip in the shell (40)
  sizeButtonSmall: '2rem', // a pill or small button (32): Petals' own button height, row height
  sizeTouch: '2.75rem', // what a finger grabs on a touch screen: Apple's minimum target (44 pt); a sash's hit area there
  sizeFieldButton: 'calc(var(--size-control) - 2 * var(--space-1) - 2 * var(--stroke))', // inside a 48 field (38)
  sizeBadge: '1.125rem', // an agent badge on a row (18)
  sizeDot: '7px', // a status dot
  sizeDotHalo: '3px', // the ring around a working dot
  sizeLogoWidth: '52px', // Fire's wordmark, as top-bar.css sizes it
  sizeLogoHeight: '23px',
  // The transcript's width modes (Orca's chat settings). Comfortable keeps Fire's own
  // reading width (47.5rem), so the default view does not move; Orca's Comfortable is 46rem. Wide is
  // Orca's 60rem (native-chat-appearance-style.ts:173). Full has no limit, so it needs no token.
  sizeChatComfortable: 'var(--composition-reading)',
  sizeChatWide: '60rem',
  // The setup's main action, bigger than a normal button and one
  // width on every setup page so it never moves: its longest label, "Download and continue" in the display face, on one line.
  sizeSetupAction: '20rem',
} as const;

/**
 * Type for the shell, composed from Fire's own type roles (fonts and sizes unchanged), so the layout
 * build sets `font: var(--type-ui)` instead of repeating sizes. Resolved per theme, as Fire's roles are.
 */
const type = {
  typeDisplay: 'var(--font-weight-semibold) var(--font-size-4xl)/var(--line-height-tight) var(--font-display)',
  typeUi: 'var(--font-weight-normal) var(--font-size-base)/var(--line-height-snug) var(--font-sans)', // rows, controls
  typeBody: 'var(--font-weight-normal) var(--body-medium-size)/var(--line-height-normal) var(--body-medium-family), var(--font-sans)', // turns
  typeTitle: 'var(--font-weight-semibold) var(--heading-small-size)/var(--line-height-snug) var(--heading-small-family), var(--font-display)', // a pane's title
  typeHeading: 'var(--font-weight-semibold) var(--heading-large-size)/var(--line-height-tight) var(--heading-large-family), var(--font-display)',
  // A section's heading on a settings page, between the page title (type-heading, 22) and a row's label (type-ui, 14):
  // Orca's settings section, 15px semibold sans. The one size the scale has no step for.
  typeSection: 'var(--font-weight-semibold) 0.9375rem/var(--line-height-snug) var(--font-sans)',
  typeLabel: 'var(--font-weight-semibold) var(--tracked-font-size)/var(--line-height-none) var(--tracked-font-family), var(--font-display)', // section heads
  typeLabelCase: 'uppercase',
  typeLabelTracking: 'var(--letter-spacing-label)',
  typeMeta: 'var(--font-weight-normal) var(--mono-medium-size)/var(--line-height-snug) var(--mono-medium-family), var(--font-mono)', // times, counts, ids
  typeCaption: 'var(--font-weight-normal) var(--font-size-sm)/var(--line-height-snug) var(--font-sans)', // a choice's description (Orca's text-xs muted)
  typeButton: 'var(--font-weight-medium) var(--font-size-base)/var(--line-height-none) var(--font-sans)',
  // Fire's prominent action uses the same display face and tracked case as the site button.
  typeAction: 'var(--font-weight-semibold) var(--font-size-base)/var(--line-height-tight) var(--font-display)',
  typeBadge: 'var(--font-weight-semibold) 0.5625rem/var(--line-height-none) var(--font-mono)', // 9px, the agent badge
  // One pair for an item and what qualifies it (the type of the model and permission overlays,
  // "organized and soft", on the side panel's rows and the pane tabs too): the name, and a quieter tone for
  // its description, time or agent mark. 12px / 1.375, regular, sans; the name in the text colour, the rest
  // in the secondary text colour.
  typeItem: 'var(--font-weight-normal) var(--font-size-sm)/var(--line-height-snug) var(--font-sans)',
  typeItemTone: 'var(--text-primary)',
  typeItemSecondary: 'var(--type-item)',
  typeItemSecondaryTone: 'var(--text-secondary)',
} as const;

/**
 * One overlay language (the model and permission overlays are "THE token set for every popup
 * in the app, forever, not hand-rolled"). Every popup, menu, sheet, card and tooltip draws from these and the
 * primitives in packages/ui/src/overlay.css. Values are the pickers' own (Orca's menu density in our tokens).
 */
const overlay = {
  overlaySurface: 'var(--surface-card)', // the popup's fill
  overlayEdge: 'var(--edge)', // its hairline
  overlayRadius: 'var(--radius-control)', // 13px
  overlayShadow: 'var(--shadow-float)',
  overlayPadding: 'var(--space-1)', // around a list of items
  overlayPanelPadding: 'var(--space-4)', // around a card's content (the context card's p-4)
  overlayGap: 'var(--space-1)', // between items
  overlayRowHeight: 'calc(var(--space-6) + var(--space-1))', // 28px, a menu row
  overlayControlHeight: 'var(--space-6)', // 24px, a control inside an overlay (Orca's xs)
  overlayItemPadding: 'var(--space-1) var(--space-2)', // 4px 8px
  overlayItemRadius: 'var(--radius-row)', // 8px
  overlayItemHover: 'var(--tint)',
  overlayItemSelected: 'var(--row-fill)',
  overlayLabel: 'var(--font-weight-medium) var(--font-size-sm)/var(--line-height-snug) var(--font-sans)', // a section's label
  overlayLabelTone: 'var(--text-secondary)',
  overlayDivider: 'var(--stroke) solid var(--edge)',
  overlayWidthMenu: '18rem', // Orca's w-72
  overlayWidthPanel: '24rem', // Orca's w-96
  overlayWidthWindow: '32rem', // a window's width
  // A tab or a chat carried under the pointer: Orca 1.4.301's tab drag preview is opaque, and its sidebar row's is
  // 0.96, a touch of the page through it while every word stays readable.
  overlayCarriedOpacity: '0.96',
  overlayBackdrop: 'var(--surface-overlay)', // the one backdrop under every window, the theme's own scrim
  // One z-order for every notice, menu and window: a line over the page, a window over lines, a menu
  // over the window that opened it.
  layerLine: '300',
  layerWindow: '400',
  layerMenu: '500',
} as const;

/**
 * One rhythm for every repeated layout outside the transcript (which keeps its own pair). A container sets
 * these once, as `gap` or a sibling rule of its own; its children carry no outer margins, so a new kind of
 * child lands on the rhythm without a rule of its own (tools/check-spacing.mjs, spacing_rhythm_e2e.mjs).
 * Ruled lists (the side panel, Settings rows, tables) keep 0 and a fixed row pitch.
 */
const rhythm = {
  rhythmLabel: 'var(--space-1)', // a label or title to what it names (4)
  rhythmItem: 'var(--space-1)', // items of an unruled list or menu (4)
  rhythmGroup: 'var(--space-3)', // groups in a popover, dialog, card or panel; a heading to its content (12)
  rhythmSection: 'var(--space-6)', // sections of a page (24)
  rhythmPage: 'var(--space-8)', // a page's head to its first section (32)
} as const;

/**
 * The scroll thumb drawn where a system's own bars stand in the page and take room (Windows, Linux: the composer's field,
 * field-thumb.ts), in the Mac's manner: it takes no room, shows while there is more to scroll and the pointer is near the
 * edge or the field was just scrolled, and goes a moment after. Px, as script reads them.
 */
const scrollThumb = {
  scrollThumbWidth: '7px', // the Mac's overlay thumb
  scrollThumbWidthHeld: '9px', // under the pointer or held
  scrollThumbMin: '24px', // the shortest it gets, however long the draft
  scrollThumbInset: '2px', // from the field's edge
  scrollThumbReach: '48px', // how near the edge the pointer brings it
  scrollThumbLinger: '900ms', // how long it stays once the pointer leaves or the scrolling stops
} as const;

export const semanticGeometry: Roles = { ...ladder, ...radius, ...sizes, ...type, ...overlay, ...rhythm, ...scrollThumb };

// ---------------------------------------------------------------------------------------------------
// Touch: how a control in the new shell answers a finger. New names, so
// nothing Fire animates changes speed.

/** A damped spring as a CSS `linear()` easing (Petals', verbatim). */
export function springEasing(damping = 0.58, frequency = 9, samples = 28): string {
  const damped = frequency * Math.sqrt(1 - damping * damping);
  const at = (t: number) =>
    1 -
    Math.exp(-damping * frequency * t) *
      (Math.cos(damped * t) + ((damping * frequency) / damped) * Math.sin(damped * t));
  const points = Array.from({ length: samples + 1 }, (_, i) =>
    i === samples ? 1 : Number(at(i / samples).toFixed(3)),
  );
  return `linear(${points.join(', ')})`;
}

export const touch: Roles = {
  touchDuration: '.18s', // Petals dur.quick: press, hover fill
  touchDurationSettle: '.42s', // Petals dur.slow: lift shadow fading in
  touchDurationSpring: '.64s', // Petals dur.spring
  touchEase: 'cubic-bezier(.2, .72, .24, 1)', // Petals ease.move
  touchEaseColor: 'ease', // Petals ease.color
  touchEaseSpring: springEasing(), // Petals ease.spring
  touchLift: '-1px', // Petals move.lift: a control rises under the pointer
  touchLiftCard: '-6px', // Petals move.lift-box
  touchPress: '1px', // Petals move.press
  touchPressScale: '.985', // Petals move.press-scale
};

/** What `prefers-reduced-motion` sets instead (Petals v2 `reduced`). */
/**
 * The window's material layer: a grain, brushed
 * lines and a sheen of light laid over the whole window by @elmo/ui/material.css, and a theme's own edge light, tint
 * and dots (Fire's material roles). These defaults draw nothing (the layer is `none`), so every roster theme looks
 * exactly as before; a theme the user makes may turn them up (made-themes.ts).
 */
export const textureDefaults: Roles = {
  textureLayer: 'none', // the layer's display: none (off) or block
  textureGrain: '0', // fine grain, felt more than seen (opacity, soft light)
  textureBrushed: '0', // fine horizontal streaks, as brushed metal (opacity, soft light)
  textureSheen: '0', // a soft diagonal light across the window (the highlight's alpha)
};

export const touchReduced: Roles = {
  touchDuration: '0s',
  touchDurationSettle: '0s',
  touchDurationSpring: '0s',
  touchLift: '0px',
  touchLiftCard: '0px',
  touchPress: '0px',
  touchPressScale: '1',
};

// ---------------------------------------------------------------------------------------------------
// Paint, glass and elevation: per theme mode, from its own colours.

/** The three paints Petals' recipes are written in, read from a Fire theme mode. */
export interface ModePaints {
  /** Petals Ink: what a shadow is made of. */
  ink: Rgb;
  /** Petals Ground: what a highlight is made of. */
  hi: Rgb;
  /** Petals Mint: the theme's accent. */
  accent: Rgb;
  background: Rgb;
  card: Rgb;
  elevated: Rgb;
  text: Rgb;
}

const WHITE: Rgb = [255, 255, 255];

export function modePaints(mode: ThemeMode, kind: ModeKind): ModePaints {
  const c = mode.core;
  return {
    ink: rgbOf(c.surfaceOverlay),
    hi: kind === 'light' ? WHITE : rgbOf(c.textPrimary),
    accent: rgbOf(c.accent),
    background: rgbOf(c.background),
    card: rgbOf(c.surfaceCard),
    elevated: rgbOf(c.surfaceElevated),
    text: rgbOf(c.textPrimary),
  };
}

/**
 * What the user selects (text, the terminal's cells, the editor's lines): the band the voice lights while it speaks
 * (`accentSubtle`), one step stronger, so a selection reads as the user's own and still shows where it crosses a lit
 * phrase; the words keep their colour. The step is twice the band, as far as the words still read at 4.5:1 on the page
 * and on a card (main and secondary text); never weaker than the band. A theme whose `accentSubtle` is opaque gets its
 * accent at 30%.
 */
export function selectionPaint(mode: ThemeMode): Paint {
  const c = mode.core;
  const band = parsePaint(c.accentSubtle);
  if (band.alpha >= 1) return at(rgbOf(c.accent), 0.3);
  const reads = (alpha: number) =>
    [c.textPrimary, c.textSecondary].every((word) =>
      [c.background, c.surfaceCard].every((ground) =>
        stackContrast(parsePaint(word), [solid(rgbOf(ground)), at(band.rgb, alpha)]) >= SELECTION_CONTRAST));
  let alpha = band.alpha;
  for (let step = Math.round(band.alpha * 100) + 1; step <= Math.round(band.alpha * 200); step += 1) {
    if (!reads(step / 100)) break;
    alpha = step / 100;
  }
  return at(band.rgb, alpha);
}

/** layer.ts CONTRAST_MINIMUM (not imported: layer.ts imports this file). */
const SELECTION_CONTRAST = 4.5;

/** Fire's faintest rule: border-subtle at this strength, at least this contrast on everything it lies on. */
export const RULE_STRENGTH = 0.5;
export const RULE_MINIMUM = 1.1;

/** What the faint rule lies on: the composer's card, the page, and the pane in front (orca-theme.css: the page under the
 *  text colour at material-edge-low-opacity). The line around a workspace group runs along all three. */
export function ruleGrounds(mode: ThemeMode): Record<'card' | 'page' | 'pane', Rgb> {
  const page = rgbOf(mode.core.background);
  return {
    card: rgbOf(mode.core.surfaceCard),
    page,
    pane: mix(page, rgbOf(mode.core.textPrimary), Number(mode.material.materialEdgeLowOpacity)),
  };
}

/** The faint rule, over the composer: border-subtle at half strength, moved by the smallest lightness step where it would not read on one of its grounds. */
export function faintRule(mode: ThemeMode): Paint {
  const grounds = Object.values(ruleGrounds(mode));
  const half = (value: string): Paint => { const rule = parsePaint(value); return at(rule.rgb, rule.alpha * RULE_STRENGTH); };
  const reads = (value: string) => grounds.every((ground) => stackContrast(half(value), [solid(ground)]) >= RULE_MINIMUM);
  const given = String(mode.core.borderSubtle);
  return half(reads(given) ? given : nudgeLightness(given, reads)?.value ?? given);
}

/** The line around a workspace group: the accent in dark modes, its darker text tone in light ones, where the accent
 *  itself hardly shows on the page. A quarter softer, into the page, and solid. */
export function groupLine(mode: ThemeMode, kind: ModeKind): Rgb {
  return mix(rgbOf(mode.core.background), rgbOf(kind === 'light' ? mode.core.accentText : mode.core.accent), 0.75);
}

type Layer = readonly [string, Paint];

/** Petals' shadow recipes, exactly: ground for light modes and ink for dark ones. */
function petalsShadows(kind: ModeKind, p: ModePaints): Record<string, readonly Layer[]> {
  const ink = (a: number) => at(p.ink, a);
  const hi = (a: number) => at(p.hi, a);
  const accent = (a: number) => at(p.accent, a);
  if (kind === 'light') {
    return {
      shadowChip: [['0 1px 2px', ink(0.06)], ['0 6px 16px', ink(0.05)], ['inset 0 1px 0', hi(0.9)]],
      shadowChipLift: [['0 2px 4px', ink(0.04)], ['0 8px 18px', ink(0.05)]],
      shadowChipPress: [['0 0 1px', ink(0.14)], ['inset 0 1px 2px', ink(0.1)]],
      shadowAction: [['0 1px 2px', ink(0.24)], ['0 10px 24px', ink(0.14)], ['inset 0 1px 0', hi(0.12)]],
      shadowActionLift: [['0 2px 4px', ink(0.08)], ['0 12px 26px', ink(0.07)]],
      shadowActionPress: [['0 0 1px', ink(0.4)], ['inset 0 1px 3px', ink(0.7)]],
      shadowCard: [['0 1px 2px', ink(0.06)], ['0 22px 62px', ink(0.07)], ['inset 0 1px 0', hi(0.9)]],
      shadowCardLift: [['0 2px 4px', ink(0.05)], ['0 34px 84px', ink(0.14)]],
      // A menu or popover over a pane: the card at rest with its lift's long shadow under it.
      shadowFloat: [
        ['0 1px 2px', ink(0.06)],
        ['0 22px 62px', ink(0.07)],
        ['0 34px 84px', ink(0.14)],
        ['inset 0 1px 0', hi(0.9)],
      ],
      shadowWell: [
        ['inset 0 1px 3px', ink(0.1)],
        ['inset 0 8px 18px -10px', ink(0.14)],
        ['0 1px 0', hi(0.8)],
        ['0 18px 48px', ink(0.05)],
      ],
      shadowWellLift: [['0 2px 6px', ink(0.05)], ['0 26px 64px', ink(0.12)]],
      shadowRing: [['0 0 0 1px', ink(0.55)], ['0 0 0 5px', accent(0.42)]],
      shadowWellRing: [['0 0 0 4px', accent(0.32)], ['0 0 42px 2px', accent(0.46)]],
    };
  }
  return {
    shadowChip: [['0 1px 2px', ink(0.5)], ['inset 0 1px 0', hi(0.14)]],
    shadowChipLift: [['0 2px 4px', ink(0.4)], ['0 8px 18px', ink(0.3)]],
    shadowChipPress: [['0 0 1px', ink(0.5)], ['inset 0 1px 2px', hi(0.1)]],
    shadowAction: [['0 1px 2px', ink(0.6)], ['inset 0 1px 0', hi(0.2)]],
    shadowActionLift: [['0 2px 4px', ink(0.4)], ['0 12px 26px', ink(0.3)]],
    shadowActionPress: [['0 0 1px', ink(0.6)], ['inset 0 1px 3px', ink(0.3)]],
    shadowCard: [['0 1px 2px', ink(0.5)], ['inset 0 1px 0', hi(0.12)]],
    shadowCardLift: [['0 2px 4px', ink(0.5)], ['0 28px 80px', accent(0.16)]],
    shadowFloat: [['0 1px 2px', ink(0.5)], ['0 28px 80px', accent(0.16)], ['inset 0 1px 0', hi(0.12)]],
    shadowWell: [['inset 0 1px 3px', ink(0.1)], ['inset 0 8px 18px -10px', ink(0.14)]],
    shadowWellLift: [['0 2px 6px', ink(0.4)], ['0 26px 64px', ink(0.3)]],
    shadowRing: [['0 0 0 1px', hi(0.8)], ['0 0 0 5px', accent(0.42)]],
    shadowWellRing: [['0 0 0 4px', accent(0.32)], ['0 0 42px 2px', accent(0.46)]],
  };
}

/** The opaque and translucent fills the recipes put words on. Kept apart so the contrast gate reads them. */
export interface Fills {
  glassFill: readonly [Paint, Paint];
  glassFloat: readonly [Paint, Paint];
  glassField: readonly [Paint, Paint];
  glassNav: Paint;
  rowFill: Paint;
  tint: Paint;
  /** The sidebar's workspace families: the band behind one, and the selected row on it. */
  familyBand: Paint;
  familySelected: Paint;
  gloss: Paint;
  /** The backdrop's soft diagonal: its lit corner and its accent corner. */
  backdropLit: Paint;
  backdropAccent: Paint;
}

/** Steps of lightness (paint.ts lightness): the band off the panel's card, and by night the selected row off the band. */
export const FAMILY_BAND_STEP = 6;
export const FAMILY_SELECTED_STEP = 8;

export function fills(kind: ModeKind, mode: ThemeMode, p: ModePaints): Fills {
  const sunken = rgbOf(mode.core.surfaceSunken);
  // A fixed alpha looks twice as strong on a dark card as on a light one, so the band is measured: the same step off the
  // card in every theme. The selected row lifts off the band: the lightest surface by day, one more step by night.
  const familyBand = stepPaint(p.text, p.card, FAMILY_BAND_STEP);
  if (kind === 'light') {
    return {
      familyBand,
      familySelected: solid(p.elevated),
      // Petals: glass(ground .96, ground .76), FLOAT ground [.97, .92], field glass(ground 1, ground .9).
      glassFill: [at(p.elevated, 0.96), at(p.card, 0.76)],
      glassFloat: [at(p.elevated, 0.97), at(p.elevated, 0.92)],
      glassField: [at(p.elevated, 1), at(p.elevated, 0.9)],
      glassNav: at(p.elevated, 0.88), // Petals nav ground .82; .88 keeps Fire's secondary words over text
      // Petals row-fill: its band, halfway to Ground. Here: the theme's lightest surface.
      rowFill: solid(p.elevated),
      tint: at(p.text, 0.05),
      gloss: at(p.hi, 0.05), // Petals GLOSS.ground
      backdropLit: at(p.elevated, 0.55),
      backdropAccent: at(p.accent, 0.05),
    };
  }
  // Petals' ink glass is ground at 3% → 1% over an ink band; a Fire dark pane has to read against its
  // background, so the dark glass is the theme's own elevated and card surfaces, translucent.
  const well = mix(p.background, p.ink, 0.35);
  return {
    familyBand,
    familySelected: stepPaint(p.text, flatten([solid(p.card), familyBand]), FAMILY_SELECTED_STEP),
    glassFill: [at(p.elevated, 0.84), at(p.card, 0.7)],
    glassFloat: [at(p.elevated, 0.94), at(p.card, 0.86)],
    glassField: [at(well, 0.92), at(mix(well, sunken, 0.3), 0.8)],
    glassNav: at(p.card, 0.82),
    rowFill: solid(mix(p.card, p.elevated, 0.5)),
    tint: at(p.text, 0.07),
    gloss: at(p.hi, 0.08), // Petals GLOSS.ink
    backdropLit: at(p.elevated, 0.35),
    backdropAccent: at(p.accent, 0.05),
  };
}

const gradient = (angle: string, [from, to]: readonly [Paint, Paint]) =>
  `linear-gradient(${angle}, ${css(from)}, ${css(to)})`;

/** A theme drawn small (the theme picker's tiny window): the surface of its sidebar and of its composer, the first of its
 *  own that isn't the background it lies on. */
function miniature({ core }: ThemeMode): Roles {
  const apart = (...roles: ThemeMode['core']['background'][]): string => String(roles.find((role) => css(parsePaint(role)) !== css(parsePaint(core.background))) ?? roles.at(-1)!);
  return {
    miniatureSide: apart(core.surfaceElevated, core.surfaceCard),
    miniatureField: apart(core.surfaceCard, core.surfaceElevated, core.surfaceSunken),
  };
}

/** Everything a theme mode gets from this file: paint, glass and elevation, all under new names. */
export function modePresentation(mode: ThemeMode, kind: ModeKind): Roles {
  const p = modePaints(mode, kind);
  const f = fills(kind, mode, p);
  const light = kind === 'light';
  const text = (a: number) => css(at(p.text, a));

  const paint: Roles = {
    // Petals edge / edge-strong / hairline (v2 `paint`): translucent, so they sit right on glass.
    edge: text(light ? 0.1 : 0.14),
    edgeStrong: text(light ? 0.32 : 0.36),
    hairline: text(light ? 0.14 : 0.16),
    ruleFaint: css(faintRule(mode)),
    groupLine: css(solid(groupLine(mode, kind))),
    tint: css(f.tint),
    rowFill: css(f.rowFill),
    familyBand: css(f.familyBand),
    familySelected: css(f.familySelected),
    textSelection: css(selectionPaint(mode)),
    shadowInk: css(solid(p.ink)),
    ...codeColours(mode),
    ...miniature(mode),
  };

  const glass: Roles = {
    glassFill: gradient('145deg', f.glassFill),
    glassFloat: gradient('145deg', f.glassFloat),
    glassField: gradient('180deg', f.glassField),
    glassNav: css(f.glassNav),
    glassBlur: 'blur(18px) saturate(1.08)', // Petals glass.blur
    // A soft light along the top of a pane.
    glassSheen: `linear-gradient(180deg, ${css(at(p.hi, light ? 0.55 : 0.07))}, ${css(at(p.hi, 0))} 42%)`,
    glow: `radial-gradient(circle at 100% 0%, ${css(at(p.accent, light ? 0.2 : 0.07))}, transparent 46%)`,
    // One shape in both modes (one set): Petals fades its ink-band gloss out by 70%; here both by 62%.
    gloss: `linear-gradient(180deg, ${css(f.gloss)}, transparent 62%)`,
  };

  // The page under the panes and behind the conversation: Fire's dot matrix (a 20px tile, primary ink
  // at the theme's grid-dot opacity, as surfaces.css draws it) over a soft diagonal, in
  // place of a radial accent light, which was too strong.
  const dots = `radial-gradient(circle, ${css(at(p.text, Number(mode.material.materialGridDotOpacity)))} 0.9px, transparent 1.4px) 0 0 / 20px 20px`;
  const tint = `linear-gradient(135deg, ${css(f.backdropLit)} 0%, ${css(at(f.backdropLit.rgb, 0))} 45%, ${css(f.backdropAccent)} 100%)`;
  const backdrop: Roles = {
    textureDots: dots,
    backdropTint: tint,
    backdrop: `${dots}, ${tint}, ${css(solid(p.background))}`,
  };

  // One shape in every theme and mode (one set): each shadow lists the union of Petals' ground
  // and ink-band layers, light's first, and a mode leaves a layer it doesn't have transparent. So light
  // and dark draw exactly Petals' two recipes, while only colour differs between them.
  const lightRecipes = petalsShadows('light', p);
  const darkRecipes = petalsShadows('dark', p);
  const ownRecipes = light ? lightRecipes : darkRecipes;
  const elevation: Roles = Object.fromEntries(
    Object.keys(lightRecipes).map((name) => {
      const lightLayers = lightRecipes[name] ?? [];
      const darkLayers = darkRecipes[name] ?? [];
      const geometries = [
        ...lightLayers.map(([g]) => g),
        ...darkLayers.map(([g]) => g).filter((g) => !lightLayers.some(([l]) => l === g)),
      ];
      const own = new Map(ownRecipes[name] ?? []);
      return [name, shadow(...geometries.map((g) => [g, own.get(g) ?? at(p.ink, 0)] as const))];
    }),
  );

  return { ...paint, ...glass, ...backdrop, ...elevation };
}
