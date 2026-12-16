// The colours of code, one role per job, drawn alike in the chat (@elmo/composer-voice/code-colours.css) and in the
// file viewer (@elmo/files, monaco-code-rules.ts). A theme may set any of them among its `expressive` roles, and its
// value is kept exactly. A role it leaves out is taken from a colour the theme already has, moved only as far in
// lightness as it needs to read at 4.5:1 on the background, which is what code sits on.

import type { ThemeMode } from './fire/theme-factory/schema.ts';
import { flatten, hexOf, nudgeLightness, parsePaint, rgbOf, solid, stackContrast } from './paint.ts';

/** Each role, and the colour it takes when the theme doesn't set it. */
const CODE_DEFAULTS = {
  codeText: (mode) => mode.core.textPrimary,
  codeComment: (mode) => mode.core.textTertiary,
  codeKeyword: (mode) => mode.core.statusError,
  codeString: (mode) => mode.core.statusSuccess,
  codeNumber: (mode) => mode.core.statusWarning,
  codeFunction: (mode) => mode.core.statusMandate,
  codeType: (mode) => mode.expressive.chart3,
  codeProperty: (mode) => mode.core.textSecondary,
} as const satisfies Record<string, (mode: ThemeMode) => string | number>;

export type CodeRole = keyof typeof CODE_DEFAULTS;
export const CODE_ROLES = Object.keys(CODE_DEFAULTS) as CodeRole[];

/** layer.ts CONTRAST_MINIMUM (not imported: layer.ts imports this file, through presentation.ts). */
const CODE_CONTRAST = 4.5;

/** How well a colour reads as code in this mode. */
const codeContrast = (mode: ThemeMode, value: string | number) =>
  stackContrast(parsePaint(value), [solid(rgbOf(mode.core.background))]);

/** The code colours a mode sets itself that are fainter than 4.5:1. They are reported, never changed. */
export const faintCodeColours = (mode: ThemeMode) =>
  CODE_ROLES.flatMap((role) => {
    const value = (mode.expressive as Partial<Record<CodeRole, string>>)[role];
    const ratio = value === undefined ? Infinity : codeContrast(mode, value);
    return ratio < CODE_CONTRAST ? [{ role, value, ratio }] : [];
  });

/** Every code colour of a mode: the theme's own, or the one made from its other colours. */
export function codeColours(mode: ThemeMode): Record<CodeRole, string> {
  const own = mode.expressive as Partial<Record<CodeRole, string>>;
  const reads = (value: string) => codeContrast(mode, value) >= CODE_CONTRAST;
  return Object.fromEntries(CODE_ROLES.map((role) => {
    if (own[role] !== undefined) return [role, own[role]];
    const value = hexOf(flatten([solid(rgbOf(mode.core.background)), parsePaint(CODE_DEFAULTS[role](mode))]));
    return [role, reads(value) ? value : nudgeLightness(value, reads)?.value ?? value];
  })) as Record<CodeRole, string>;
}
