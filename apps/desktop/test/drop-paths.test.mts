// Files dropped on a terminal in the Windows and Linux app: the page gets no path for a dropped file, so the preload
// hands each File's own path over (webUtils.getPathForFile) and the terminal types them, quoted, as Orca's desktop
// does (packages/side-pane/src/terminal-drop.ts). The real preload, with a stand-in Electron.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const Module = require('node:module') as {_load: (request: string, ...rest: unknown[]) => unknown};
const preload = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'preload.cjs');

function load(origin: string) {
  const exposed: Record<string, unknown> = {};
  const asked: unknown[] = [];
  const electron = {
    contextBridge: {exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api; }},
    ipcRenderer: {invoke: async () => null, on() {}, send() {}, sendSync: () => null},
    webUtils: {getPathForFile: (file: {name: string}) => { asked.push(file); return `/home/user/${file.name}`; }},
  };
  const real = Module._load;
  const scope = globalThis as Record<string, unknown>;
  const saved = {argv: process.argv, location: scope.location, window: scope.window, frame: (process as {isMainFrame?: boolean}).isMainFrame};
  Module._load = (request: string, ...rest: unknown[]) => request === 'electron' ? electron : real(request, ...rest);
  process.argv = [...process.argv, '--fire-origin=http://127.0.0.1:8848', '--fire-caps=["versions"]'];
  scope.location = {origin};
  scope.window = {addEventListener() {}, dispatchEvent() {}};
  (process as {isMainFrame?: boolean}).isMainFrame = true;
  try {
    delete require.cache[preload];
    require(preload);
  } finally {
    Module._load = real;
    process.argv = saved.argv;
    scope.location = saved.location;
    scope.window = saved.window;
    (process as {isMainFrame?: boolean}).isMainFrame = saved.frame;
  }
  return {shell: exposed.fireShell as {pathsForFiles?: (files: unknown[]) => string[]} | undefined, asked};
}

test('the page asks for the dropped files\' paths and gets each one\'s own', () => {
  const {shell, asked} = load('http://127.0.0.1:8848');
  const files = [{name: 'notes.md'}, {name: 'shot.png'}];
  assert.deepEqual(shell?.pathsForFiles?.(files), ['/home/user/notes.md', '/home/user/shot.png']);
  assert.deepEqual(asked, files);
});

test('another origin gets no shell at all', () => {
  assert.equal(load('http://127.0.0.1:9999').shell, undefined);
});
