// fire host file: the roster's theme catalog for every door.
//
// Fire's settings manifest (lifted, never edited) lists Fire's four themes. fire's roster adds its
// own after them: Brush Legacy, Brush mini's colours (tokens: fire/theme-factory/themes/brush-legacy.ts,
// emitted into tokens.generated.css like the others).
//
// The shared Vite preset (packages/composer-voice/vite-preset.ts) and the tsconfig paths point the lifted
// specifier '@/settings/manifest/constellation-settings.manifest.json' here, exactly that one name, so
// the theme menu (CompanionShell), the appearance controller and each door's appearance boot read this
// catalog. The original is imported below by its relative path, which the alias doesn't match.
import fireManifest from '../../composer-voice/lift/src/settings/manifest/constellation-settings.manifest.json';

/** The roster's themes that Fire's manifest doesn't list, in the manifest's own entry shape. */
export const ROSTER_THEMES = [
  {
    id: 'brush-legacy',
    name: 'Brush Legacy',
    description: "Brush mini's own colours: graphite and white, amber accent, green, orange and red status.",
    nativeColorway: 'CSSOnlyProjection',
    projection: 'css' as const,
    defaultMode: 'dark' as const,
    swatches: ['#0C0C0E', '#151518', '#F0A830', '#ECECF0', '#3CCF91', '#F05252'],
  },
];

const settingsManifest = { ...fireManifest, themeCatalog: [...fireManifest.themeCatalog, ...ROSTER_THEMES] };

export default settingsManifest;
