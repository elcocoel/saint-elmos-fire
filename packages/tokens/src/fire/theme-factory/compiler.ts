// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import {
  REQUIRED_ROLES,
  SEMANTIC_ICON_ROLES,
  type CssValue,
  type ThemeFamily,
  type ThemeMode,
  type TierName,
} from "./schema.ts";
import { cssRoleAliases, cssRoleName } from "../css-role-projection.ts";

function rgbChannels(value: CssValue): string | undefined {
  if (typeof value !== "string") return undefined;
  const hex = value.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (hex) {
    return hex.slice(1).map((channel) => Number.parseInt(channel, 16)).join(" ");
  }
  return value.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)/)?.slice(1).join(" ");
}

type Rgb = readonly [number, number, number];

function opaqueRgb(value: CssValue): Rgb | undefined {
  if (typeof value !== "string") return undefined;
  const hex = value.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (hex) {
    return hex.slice(1).map((channel) => Number.parseInt(channel, 16)) as unknown as Rgb;
  }
  const rgb = value.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\)$/);
  if (!rgb) return undefined;
  const channels = rgb.slice(1).map(Number);
  if (channels.some((channel) => channel < 0 || channel > 255)) return undefined;
  return channels as unknown as Rgb;
}

function relativeLuminance(rgb: Rgb): number {
  const [red, green, blue] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: Rgb, background: Rgb): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const CONTRAST_PAIRS = [
  ["foreground", "background"],
  ["textPrimary", "background"],
  ["textPrimary", "surfaceCard"],
  ["textSecondary", "background"],
  ["textSecondary", "surfaceCard"],
  ["textTertiary", "background"],
  ["textTertiary", "surfaceCard"],
  ["accentText", "background"],
  ["accentText", "surfaceCard"],
  ["accentForeground", "accent"],
  ["actionPrimaryForeground", "actionPrimary"],
  ["avatarForeground", "avatarSurface"],
] as const;

const EXPRESSIVE_CONTRAST_PAIRS = [
  ["codeBlockText", "codeBlockBg"],
] as const;

function validateMode(
  modeName: "light" | "dark",
  mode: ThemeMode,
): string[] {
  const errors: string[] = [];

  for (const [tierName, required] of Object.entries(REQUIRED_ROLES)) {
    const tier = mode[tierName as TierName] as Record<string, CssValue>;
    for (const role of required) {
      if (tier?.[role] === undefined) {
        errors.push(`${modeName}.${tierName}.${role} is required`);
      }
    }
  }

  for (const [foregroundRole, backgroundRole] of CONTRAST_PAIRS) {
    const foregroundValue = mode.core[foregroundRole];
    const backgroundValue = mode.core[backgroundRole];
    if (foregroundValue === undefined || backgroundValue === undefined) continue;
    const foreground = opaqueRgb(foregroundValue);
    const background = opaqueRgb(backgroundValue);
    if (!foreground || !background) {
      errors.push(
        `${modeName}.core.${foregroundRole} on ${backgroundRole} must use opaque #RRGGBB or rgb(R G B) colors`,
      );
      continue;
    }
    const ratio = contrastRatio(foreground, background);
    if (ratio < 4.5) {
      errors.push(
        `${modeName}.core.${foregroundRole} on ${backgroundRole} contrast ${ratio.toFixed(2)} is below 4.50`,
      );
    }
  }

  for (const [foregroundRole, backgroundRole] of EXPRESSIVE_CONTRAST_PAIRS) {
    const foregroundValue = mode.expressive[foregroundRole];
    const backgroundValue = mode.expressive[backgroundRole];
    if (foregroundValue === undefined || backgroundValue === undefined) continue;
    const foreground = opaqueRgb(foregroundValue);
    const background = opaqueRgb(backgroundValue);
    if (!foreground || !background) {
      errors.push(
        `${modeName}.expressive.${foregroundRole} on ${backgroundRole} must use opaque #RRGGBB or rgb(R G B) colors`,
      );
      continue;
    }
    const ratio = contrastRatio(foreground, background);
    if (ratio < 4.5) {
      errors.push(
        `${modeName}.expressive.${foregroundRole} on ${backgroundRole} contrast ${ratio.toFixed(2)} is below 4.50`,
      );
    }
  }

  return errors;
}

export function validateThemeFamily(theme: ThemeFamily): string[] {
  const errors = [
    ...validateMode("light", theme.modes.light),
    ...validateMode("dark", theme.modes.dark),
  ];

  for (const role of SEMANTIC_ICON_ROLES) {
    if (!theme.icons?.semantic?.[role]) {
      errors.push(`icons.semantic.${role} is required`);
    }
  }

  for (const tierName of Object.keys(REQUIRED_ROLES) as TierName[]) {
    const light = new Set(Object.keys(theme.modes.light[tierName]));
    const dark = new Set(Object.keys(theme.modes.dark[tierName]));
    const required = new Set<string>(REQUIRED_ROLES[tierName]);
    for (const role of [...light].filter((name) => !required.has(name) && !dark.has(name)).sort()) {
      errors.push(`${tierName} role parity failed: ${role} exists only in light`);
    }
    for (const role of [...dark].filter((name) => !required.has(name) && !light.has(name)).sort()) {
      errors.push(`${tierName} role parity failed: ${role} exists only in dark`);
    }
  }

  return errors;
}

export function compileThemeMode(selector: string, mode: ThemeMode): string {
  const lines = [`${selector} {`];

  for (const tierName of Object.keys(REQUIRED_ROLES) as TierName[]) {
    lines.push(`  /* ${tierName} */`);
    for (const [role, value] of Object.entries(mode[tierName])) {
      lines.push(`  ${cssRoleName(role)}: ${value};`);
      const rgb = rgbChannels(value);
      if (rgb) lines.push(`  ${cssRoleName(role)}-rgb: ${rgb};`);
      for (const alias of cssRoleAliases(role)) {
        lines.push(`  --${alias}: var(${cssRoleName(role)});`);
      }
    }
  }

  lines.push("}");
  return lines.join("\n");
}

export function compileThemeFamily(theme: ThemeFamily): string {
  const errors = validateThemeFamily(theme);
  if (errors.length > 0) {
    throw new Error(`Theme ${theme.id} is invalid:\n${errors.join("\n")}`);
  }

  const base = `html[data-constellation-theme='${theme.id}']`;
  const light = compileThemeMode(
    `${base}[data-constellation-mode='light']`,
    theme.modes.light,
  );
  const dark = compileThemeMode(
    `${base}[data-constellation-mode='dark']`,
    theme.modes.dark,
  );
  const systemLight = compileThemeMode(
    `${base}[data-constellation-mode='system']`,
    theme.modes.light,
  );
  const systemDark = compileThemeMode(
    `${base}[data-constellation-mode='system']`,
    theme.modes.dark,
  );

  return `/* GENERATED from TypeScript Theme Factory authority — DO NOT EDIT.
   Theme: ${theme.name} (${theme.id}). CSS is the only consumer projection. */
${light}
${dark}
@media (prefers-color-scheme: light) {
${systemLight}
}
@media (prefers-color-scheme: dark) {
${systemDark}
}
`;
}
