// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export type CssRoleValue = string | number;

export const CSS_ROLE_ALIASES = Object.freeze({
  background: Object.freeze(['settings-page']),
  surfaceCard: Object.freeze(['settings-shell', 'settings-card', 'settings-control']),
  surfaceMuted: Object.freeze(['settings-nav', 'settings-card-soft']),
  borderSubtle: Object.freeze(['settings-border']),
  border: Object.freeze(['settings-border-strong']),
  textPrimary: Object.freeze(['settings-text', 'settings-control-text']),
  textSecondary: Object.freeze(['settings-muted']),
  textTertiary: Object.freeze(['settings-faint']),
  accent: Object.freeze(['settings-accent']),
  accentSubtle: Object.freeze(['settings-accent-soft']),
  actionPrimary: Object.freeze(['cta']),
  actionPrimaryForeground: Object.freeze(['cta-text']),
  actionPrimaryHover: Object.freeze(['cta-hover']),
  statusError: Object.freeze(['status-danger']),
  space1: Object.freeze(['s1']),
  space2: Object.freeze(['s2']),
  space3: Object.freeze(['s3']),
  space4: Object.freeze(['s4']),
  space5: Object.freeze(['s5']),
  space6: Object.freeze(['s6']),
  space8: Object.freeze(['s8']),
  space10: Object.freeze(['s10']),
  space12: Object.freeze(['s12']),
  radius2xl: Object.freeze(['radius-xxl']),
  easeDefault: Object.freeze(['standard-ease']),
} satisfies Record<string, readonly string[]>);

export function cssRoleName(role: string): string {
  return `--${role
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Za-z])(\d)/g, '$1-$2')
    .toLowerCase()}`;
}

export function cssRoleAliases(role: string): readonly string[] {
  return CSS_ROLE_ALIASES[role as keyof typeof CSS_ROLE_ALIASES] ?? [];
}

export function compileCssRoleAliasBindings(): readonly string[] {
  return Object.entries(CSS_ROLE_ALIASES).flatMap(([role, aliases]) => (
    aliases.map((alias) => `--${alias}: var(${cssRoleName(role)});`)
  ));
}
