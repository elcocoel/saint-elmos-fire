// fire host file (An earlier app's colours become one more theme in
// the roster, switchable in every door). Not lifted: Fire has no such theme.
//
// Colour only. Type, spacing, sizing, radius, motion and depth come from the same foundations as
// pitch (Fire), as for every theme (layer.ts: TYPE_SET_THEME_ID and its uniformity gate).
//
// The colours are Brush mini's own, dark and light, taken as they are. Each role below names the old variable it
// comes from. Roles Brush mini never had reuse one of its own colours, and say which: those are
// marked "no old value".
//
// Six of Brush mini's colours fell under the token gate's 4.5:1 (emit.ts) and are nudged: each
// moved by the smallest HSL-lightness step (hue and saturation kept) that passes on every surface it
// sits on, glass included, and is marked "nudged" with its old value. Every other colour is Brush mini's.
import type { ThemeFamily, ThemeMode } from "../schema.ts";
import {
  standardDepth,
  standardGeometry,
  standardIconography,
  standardMotion,
  standardOpacity,
  standardMaterial,
  standardSemanticIcons,
  pitchTypography,
} from "./foundations.ts";

const dark: ThemeMode = {
  core: {
    background: "#0c0c0e", // --bg
    foreground: "#ececf0", // --text
    surfaceCard: "#151518", // --surface
    surfaceMuted: "#1c1c20", // --surface-2
    surfaceSunken: "#0c0c0e", // no old value: --bg, which Brush mini drew its wells with (.ver-body, .raw)
    surfaceOverlay: "rgb(12 12 14 / 0.70)", // no old value: --minimap-mask
    surfaceElevated: "#1c1c20", // no old value: --surface-2
    textPrimary: "#ececf0", // --text
    textSecondary: "#a5a5ae", // --text-2 #a3a3ad, nudged: 4.42:1 on the nav glass over words
    textTertiary: "#7e7e8a", // --text-3 #6c6c77, nudged: 3.51:1 on surfaceCard
    textInverted: "#0c0c0e", // --bg, Brush mini's text on its accent (.ver.on, .gate-pill)
    accent: "#f0a830", // --accent
    accentForeground: "#0c0c0e", // --bg on --accent
    accentText: "#f0a830", // --accent, which Brush mini also wrote words in
    accentHover: "#f0a830", // no old value: --accent
    accentSubtle: "rgb(240 168 48 / 0.12)", // --accent-soft
    accentMuted: "#f0a830", // no old value: --accent
    actionPrimary: "#f0a830", // no old value: --accent
    actionPrimaryForeground: "#0c0c0e", // no old value: --bg
    actionPrimaryHover: "#f0a830", // no old value: --accent
    avatarSurface: "#f0a830", // no old value: --accent
    avatarForeground: "#0c0c0e", // no old value: --bg
    avatarBorder: "#f0a830", // no old value: --accent
    statusSuccess: "#3ccf91", // --st-done
    statusProgress: "#f0a830", // --st-progress
    statusWarning: "#ff8a3d", // --st-redo, Brush mini's warning colour
    statusError: "#f05252", // --st-blocked
    statusMandate: "#f0a830", // --accent, the mandate edge and the brief
    healthOkSurface: "rgb(60 207 145 / 0.12)", // --st-done at 12%, as Brush mini's ready banner
    healthOkBorder: "rgb(60 207 145 / 0.35)", // --st-done at 35%, the same banner's edge
    healthOkText: "#3ccf91", // --st-done
    healthOkSolid: "#3ccf91", // --st-done
    healthWarnSurface: "rgb(255 138 61 / 0.12)", // --st-redo, the ready banner's recipe
    healthWarnBorder: "rgb(255 138 61 / 0.35)",
    healthWarnText: "#ff8a3d",
    healthWarnSolid: "#ff8a3d",
    healthErrorSurface: "rgb(240 82 82 / 0.12)", // --st-blocked, the ready banner's recipe
    healthErrorBorder: "rgb(240 82 82 / 0.35)",
    healthErrorText: "#f05252",
    healthErrorSolid: "#f05252",
    destructive: "#f05252", // --st-blocked
    border: "#3a3a43", // --border-strong (Fire's pair: border-subtle, then border)
    borderSubtle: "#2a2a31", // --border
    borderFocus: "#7cc4ff", // --focus
    input: "#2a2a31", // --border, the picker's and buttons' edge
    ring: "#7cc4ff", // --focus
  },
  expressive: {
    glassBg: "rgb(21 21 24 / 0.92)", // --surface at 92%, the radar's fill
    glassBorder: "#2a2a31", // --border, the radar's edge
    brandBase: "#f0a830", // --accent, Brush mini's diamond mark
    brandInk: "#0c0c0e", // --bg
    brandEmboss: "#ececf0", // --text
    chart1: "#f0a830", // no old value: Brush mini's statuses, in pitch's chart order
    chart2: "#3ccf91",
    chart3: "#7cc4ff",
    chart4: "#ff8a3d",
    chart5: "#f05252",
    codeBlockBg: "#1c1c20", // --surface-2, Brush mini's code and pre fill
    codeBlockText: "#a3a3ad", // --text-2, the markdown's text
    popupFillOpacity: 0.88, // pitch's (layer.ts GLASS_MATERIAL: every theme takes Fire's)
    popupBlur: "28px",
    popupGrainOpacity: 0.028,
    popupSaturation: 0.82,
  },
  typography: pitchTypography,
  geometry: standardGeometry,
  depth: standardDepth,
  iconography: standardIconography,
  motion: standardMotion,
  opacity: standardOpacity,
  material: standardMaterial,
};

const light: ThemeMode = {
  core: {
    background: "#f6f5f2", // --bg
    foreground: "#18181b", // --text
    surfaceCard: "#ffffff", // --surface
    surfaceMuted: "#f0efeb", // --surface-2
    surfaceSunken: "#f6f5f2", // no old value: --bg (the wells)
    surfaceOverlay: "rgb(246 245 242 / 0.70)", // no old value: --minimap-mask
    surfaceElevated: "#ffffff", // no old value: --surface
    textPrimary: "#18181b", // --text
    textSecondary: "#52525b", // --text-2
    textTertiary: "#6b6b74", // --text-3 #8b8b94, nudged: 2.94:1 on the backdrop's accent corner
    textInverted: "#f6f5f2", // --bg on --accent
    accent: "#955d00", // --accent #c27a00, nudged: --bg on it was 3.17:1 (2.96:1 with the action's gloss);
    // the words can't pass by getting lighter (white on #c27a00 is 3.45:1), so the fill darkens
    accentForeground: "#f6f5f2", // --bg on --accent
    accentText: "#9e6400", // --accent #c27a00 as words, nudged: 3.17:1 on --bg
    accentHover: "#c27a00", // no old value: --accent
    accentSubtle: "rgb(194 122 0 / 0.10)", // --accent-soft
    accentMuted: "#c27a00", // no old value: --accent
    actionPrimary: "#955d00", // no old value: --accent, nudged with it
    actionPrimaryForeground: "#f6f5f2", // no old value: --bg
    actionPrimaryHover: "#c27a00", // no old value: --accent
    avatarSurface: "#955d00", // no old value: --accent, nudged with it
    avatarForeground: "#f6f5f2", // no old value: --bg
    avatarBorder: "#c27a00", // no old value: --accent
    statusSuccess: "#1f9d68", // --st-done
    statusProgress: "#d48b00", // --st-progress
    statusWarning: "#e06a14", // --st-redo
    statusError: "#d93636", // --st-blocked
    statusMandate: "#c27a00", // --accent
    healthOkSurface: "rgb(31 157 104 / 0.12)", // --st-done, the ready banner's recipe
    healthOkBorder: "rgb(31 157 104 / 0.35)",
    healthOkText: "#1f9d68",
    healthOkSolid: "#1f9d68",
    healthWarnSurface: "rgb(224 106 20 / 0.12)", // --st-redo
    healthWarnBorder: "rgb(224 106 20 / 0.35)",
    healthWarnText: "#e06a14",
    healthWarnSolid: "#e06a14",
    healthErrorSurface: "rgb(217 54 54 / 0.12)", // --st-blocked
    healthErrorBorder: "rgb(217 54 54 / 0.35)",
    healthErrorText: "#d93636",
    healthErrorSolid: "#d93636",
    destructive: "#d93636", // --st-blocked
    border: "#c4c1b9", // --border-strong
    borderSubtle: "#dcdad4", // --border
    borderFocus: "#1f7ae0", // --focus
    input: "#dcdad4", // --border
    ring: "#1f7ae0", // --focus
  },
  expressive: {
    glassBg: "rgb(255 255 255 / 0.92)", // --surface at 92%
    glassBorder: "#dcdad4", // --border
    brandBase: "#c27a00", // --accent
    brandInk: "#f6f5f2", // --bg
    brandEmboss: "#18181b", // --text
    chart1: "#c27a00", // no old value: its statuses, in pitch's chart order
    chart2: "#1f9d68",
    chart3: "#1f7ae0",
    chart4: "#e06a14",
    chart5: "#d93636",
    codeBlockBg: "#f0efeb", // --surface-2
    codeBlockText: "#52525b", // --text-2
    popupFillOpacity: 0.86, // pitch's
    popupBlur: "24px",
    popupGrainOpacity: 0.026,
    popupSaturation: 0.86,
  },
  typography: pitchTypography,
  geometry: standardGeometry,
  depth: standardDepth,
  iconography: standardIconography,
  motion: standardMotion,
  opacity: standardOpacity,
  material: standardMaterial,
};

export const brushLegacyTheme = {
  id: "brush-legacy",
  name: "Brush Legacy",
  modes: { light, dark },
  icons: {
    semantic: standardSemanticIcons,
    serviceFrame: "soft-square",
  },
} satisfies ThemeFamily;
