// fire: the first-run preview's build. The door's own config
// (vite.config.ts), with two pages: index.html (the door, unchanged) and first-run.html (the door plus the first-run
// overlay). Build it into its own folder and serve that folder from a test engine; it never replaces a door's build:
//   npx vite build --config vite.first-run.config.ts --outDir <folder>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type ConfigEnv, type UserConfig } from 'vite';
import door from './vite.config.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig((env: ConfigEnv) => {
  const config = (typeof door === 'function' ? door(env) : door) as UserConfig;
  return {
    ...config,
    build: {
      ...config.build,
      rollupOptions: {
        ...config.build?.rollupOptions,
        input: { index: path.join(here, 'index.html'), 'first-run': path.join(here, 'first-run.html') },
      },
    },
  };
});
