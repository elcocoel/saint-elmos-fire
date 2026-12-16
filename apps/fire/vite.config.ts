// Fire door's web build (host file).
//
// Fire builds this tree with Next; Fire builds the same files with Vite. Everything shared by the
// doors (the `@` alias, Fire's two NEXT_PUBLIC values, the public folder, Tailwind and PostCSS) lives in
// the preset, so every door builds the lifted tree the same way. Root: apps/fire (index.html, src/main.tsx).
//
// The file viewers (@elmo/files) load only when a file tab opens. Their workers (Monaco's
// editor worker, pdf.js's) are ES modules, and pdf.js's character maps, standard fonts and wasm decoders are copied to
// pdfjs/ in the build, where its loader asks for them (Orca serves them from its renderer the same way).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { elmoVite } from '../../packages/composer-voice/vite-preset.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const PDFJS = path.resolve(here, '../../node_modules/pdfjs-dist');

/** pdf.js's cmaps/, standard_fonts/ and wasm/, emitted under pdfjs/ in the build. */
function pdfjsAssets(): Plugin {
  return {
    name: 'elmo-pdfjs-assets',
    apply: 'build',
    generateBundle() {
      for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
        const from = path.join(PDFJS, folder);
        if (!fs.existsSync(from)) continue;
        for (const name of fs.readdirSync(from)) {
          const file = path.join(from, name);
          if (fs.statSync(file).isFile()) this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${name}`, source: fs.readFileSync(file) });
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const config = elmoVite({ app: here, mode });
  return {
    ...config,
    plugins: [...(config.plugins ?? []), pdfjsAssets()],
    worker: { format: 'es' },
    build: {
      ...config.build,
      rollupOptions: { input: { index: path.join(here, 'index.html'), hud: path.join(here, 'hud.html') } },
    },
  };
});
