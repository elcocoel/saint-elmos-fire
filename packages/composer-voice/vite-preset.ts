// fire host file: the one Vite setup every door
// uses to build Fire's lifted web tree, so Fire and later doors build it the same way.
//
// - `@/`  -> the lifted tree's src/ (Fire's tsconfig `paths`; the lifted files import each other this way).
//   One exact name comes first: the settings manifest -> packages/tokens/src/theme-catalog.ts (the roster).
// - `@elmo/<package>/…` -> packages/<package>/src/… (how one package imports another; inside a package, relative).
// - The two NEXT_PUBLIC_* values are "": Fire's proxy posture (same-origin `/api/ws`, plain socket —
//   lib/voice/edge-ws.ts, conversation-session.ts).
// - The public folder is the lifted one (Fire's fonts, brand, service marks, correlator).
// - Tailwind runs with the lifted tailwind.config.ts, its `content` widened from `./src/**` (relative to
//   the old web root) to the same sources at their new homes: the lifted src, packages/*/src and the
//   door's own src. Autoprefixer as in the lifted postcss.config.mjs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import { normalizePath, type Plugin, type UserConfig } from 'vite';
import liftedTailwind from './lift/tailwind.config.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** The lifted Fire web tree (its LIFT-MANIFEST.tsv root). */
export const LIFT = path.join(ROOT, 'packages/composer-voice/lift');
const SOURCES = '**/*.{ts,tsx,mdx}';

// Keep the lifted component verbatim. Give just its barrel export and its own layout and
// frame imports Fire's desktop defaults. Direct imports in the adapters still read the originals.
function desktopWindows(): Plugin {
  const ui = normalizePath(path.join(LIFT, 'src/shared/web-ui'));
  const adapter = path.join(ROOT, 'packages/ui/src/FireWindow.tsx');
  return {
    name: 'fire-desktop-windows',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer === `${ui}/index.ts` && source === './FloatingSurface') return adapter;
      if (importer === `${ui}/FloatingSurface.tsx`
          && (source === './InteractiveSurface' || source === './use-persistent-surface-layout')) return adapter;
    },
  };
}

// `preflight: false` leaves Tailwind's page-wide reset out of the build; that door scopes it to Fire's chat
// floor itself. The default builds every door exactly as before.
export function elmoVite({ app, mode, preflight = true }: { app: string; mode: string; preflight?: boolean }): UserConfig {
  return {
    plugins: [desktopWindows(), react()],
    resolve: {
      alias: [
        // The roster's theme catalog (Fire's four themes, then fire's): exactly the lifted manifest's
        // name, so every door's theme menu and appearance boot read it (packages/tokens/src/theme-catalog.ts).
        { find: /^@\/settings\/manifest\/constellation-settings\.manifest\.json$/, replacement: path.join(ROOT, 'packages/tokens/src/theme-catalog.ts') },
        // This xterm release ships both builds. Vite 6's lowering of the ESM build's enum assignment
        // in requestMode leaves an unbound variable when a TUI queries DEC modes. Its UMD build avoids that transform.
        { find: /^@xterm\/xterm$/, replacement: path.join(ROOT, 'node_modules/@xterm/xterm/lib/xterm.js') },
        { find: '@', replacement: path.join(LIFT, 'src') },
        { find: /^@elmo\/([^/]+)\//, replacement: `${path.join(ROOT, 'packages')}/$1/src/` },
      ],
    },
    publicDir: path.join(LIFT, 'public'),
    define: {
      'process.env.NEXT_PUBLIC_BABEL_WSS_ORIGIN': JSON.stringify(''),
      'process.env.NEXT_PUBLIC_SE_RUNTIME_CAPABILITY': JSON.stringify(''),
      'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
    },
    css: {
      postcss: {
        plugins: [
          tailwindcss({
            ...liftedTailwind,
            content: [
              path.join(LIFT, 'src', SOURCES),
              path.join(ROOT, 'packages/*/src', SOURCES),
              path.join(app, 'src', SOURCES),
            ],
            ...(preflight ? {} : { corePlugins: { preflight: false } }),
          }),
          autoprefixer(),
        ],
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
}
