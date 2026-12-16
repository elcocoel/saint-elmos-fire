// Bundle the check into one file that runs on plain Node 22: packages/saint-elmo-contract/check.mjs.
//
//   node --max-old-space-size=1024 packages/saint-elmo-contract/check/build.mjs
//
// AHP's TypeScript library (@microsoft/agent-host-protocol 1.1.0, MIT) is bundled in. It is found in the repo's
// node_modules once pinned in the root lockfile, or in AHP_LIB (a folder holding node_modules) until then. esbuild
// comes with Vite.

import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const repo = path.resolve(pkg, '../..');
const nodePaths = [process.env.AHP_LIB && path.join(process.env.AHP_LIB, 'node_modules'), path.join(repo, 'node_modules')].filter(Boolean);
const ahp = nodePaths.map(p => path.join(p, '@microsoft/agent-host-protocol/package.json')).find(p => fs.existsSync(p));
if (!ahp) {
  console.error('@microsoft/agent-host-protocol is not installed (set AHP_LIB, or pin it in the root lockfile)');
  process.exit(2);
}
const ahpVersion = JSON.parse(fs.readFileSync(ahp, 'utf8')).version;
if (ahpVersion !== '1.1.0') {
  console.error(`@microsoft/agent-host-protocol is ${ahpVersion}; the check is built on 1.1.0`);
  process.exit(2);
}

const banner = `// The Fire check (saint-elmo/1.0 on AHP 1.1.0). Built from packages/saint-elmo-contract/check/ by build.mjs;
// do not edit by hand. Runs on plain Node 22: node check.mjs <home id> [--homes <folder>].
//
// Bundles @microsoft/agent-host-protocol ${ahpVersion} (https://github.com/microsoft/agent-host-protocol):
// MIT License, Copyright (c) Microsoft Corporation. Permission is hereby granted, free of charge, to any person
// obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software
// without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so,
// subject to the following conditions: The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.`;

await build({
  absWorkingDir: pkg, // module comments name paths relative to the package, wherever the build runs
  entryPoints: [path.join(here, 'main.ts')],
  outfile: path.join(pkg, 'check.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  nodePaths,
  banner: { js: banner },
  legalComments: 'none',
  logLevel: 'warning',
  charset: 'utf8',
});
// The library's module comments name wherever it was installed (the repo, or AHP_LIB): make them the same everywhere.
const out = path.join(pkg, 'check.mjs');
fs.writeFileSync(out, fs.readFileSync(out, 'utf8').replace(/^\/\/ .*?node_modules\//gm, '// node_modules/'));
const size = fs.statSync(out).size;
console.log(`built packages/saint-elmo-contract/check.mjs (${size} bytes, AHP library ${ahpVersion})`);
