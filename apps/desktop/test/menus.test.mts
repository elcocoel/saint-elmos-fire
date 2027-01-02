// The system's menu on a right-click, its spelling languages and the keys for the text's size (apps/desktop/menus.cjs),
// headless; then the real main.cjs on a stand-in Electron (windows-fixture.cjs).
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const menus = createRequire(import.meta.url)('../menus.cjs');
const origin = 'http://127.0.0.1:18848';

function click(more: object) {
  const did: unknown[][] = [], note = (name: string) => (...args: unknown[]) => { did.push([name, ...args]); };
  const contents = {replaceMisspelling: note('replace'), copyImageAt: note('copy picture'), session: {addWordToSpellCheckerDictionary: note('learn')}};
  const rows = menus.contextRows({x: 4, y: 5, linkURL: '', srcURL: '', mediaType: 'none', hasImageContents: false, selectionText: '', misspelledWord: '',
    dictionarySuggestions: [], isEditable: false, editFlags: {canCopy: true, canPaste: true}, ...more}, contents,
  {origin, copyText: note('copy'), savePicture: note('save')});
  return {rows, did, names: rows.map((row: any) => row.label ?? row.role ?? '-')};
}
const editing = ['undo', 'redo', '-', 'cut', 'copy', 'paste', '-', 'selectAll'];

test('a text box has the system\'s own rows, a misspelled word its suggestions first', () => {
  const plain = click({isEditable: true, editFlags: {canPaste: true}});
  assert.deepEqual(plain.names, editing);
  assert.deepEqual(plain.rows.filter((row: any) => row.enabled).map((row: any) => row.role), ['paste']);
  const wrong = click({isEditable: true, misspelledWord: 'luanch', dictionarySuggestions: ['launch', 'lunch', 'R&D', 'd', 'e', 'f']});
  assert.deepEqual(wrong.names, ['launch', 'lunch', 'R&&D', 'd', 'e', '-', 'Add to Dictionary', '-', ...editing]);
  wrong.rows[2].click(); wrong.rows[6].click();
  assert.deepEqual(wrong.did, [['replace', 'R&D'], ['learn', 'luanch']]);
  assert.deepEqual(click({isEditable: true, misspelledWord: 'qzxv'}).names, ['Add to Dictionary', '-', ...editing]);
});

test('selected words, a link and a picture have theirs; nothing to do is no menu', () => {
  assert.deepEqual(click({selectionText: 'words'}).names, ['copy']);
  for (const nothing of [{}, {selectionText: ' \n'}, {linkURL: origin + '/chat'}, {linkURL: 'javascript:void 0'}, {mediaType: 'image'}])
    assert.deepEqual(click(nothing).names, [], JSON.stringify(nothing));
  const link = click({linkURL: 'https://example.com/a?b=1&c', selectionText: 'words'});
  assert.deepEqual(link.names, ['Copy Link', '-', 'copy']);
  link.rows[0].click();
  assert.deepEqual(link.did, [['copy', 'https://example.com/a?b=1&c']]);
  const picture = click({mediaType: 'image', hasImageContents: true, srcURL: 'blob:' + origin + '/1'});
  assert.deepEqual(picture.names, ['Copy Image', 'Save Image As…']);
  for (const row of picture.rows) row.click();
  assert.deepEqual(picture.did, [['copy picture', 4, 5], ['save', 'blob:' + origin + '/1', '']]);
  const saved = (srcURL: string, altText: string) => {
    const {rows, did} = click({mediaType: 'image', hasImageContents: true, srcURL, altText});
    rows[1].click();
    return did[0][2];
  };
  assert.equal(saved('blob:' + origin + '/1', 'harbour gull.png'), 'harbour gull.png', 'the name Fire shows with it');
  assert.equal(saved('data:image/png;base64,AA', 'A gull over the harbour'), '', 'words about it are no name');
  assert.equal(saved(origin + '/api/files/raw?path=/a/gull.png', 'other.png'), '', 'one with an address brings its own');
});

test('spelling follows the system\'s languages, in their order', () => {
  const have = ['de', 'en-AU', 'en-CA', 'en-GB', 'en-GB-oxendict', 'en-US', 'es', 'es-MX', 'fr', 'nb', 'nl', 'pt-BR', 'pt-PT', 'sr'];
  const spelled = (...wanted: string[]) => menus.spellingLanguages(wanted, have);
  assert.deepEqual(spelled('en-US', 'en', 'c'), ['en-US'], 'Linux names a language twice, and "C"');
  assert.deepEqual(spelled('nl-NL', 'nl', 'en-US', 'en'), ['nl', 'en-US']);
  assert.deepEqual(spelled('en-GB', 'en'), ['en-GB']);
  assert.deepEqual(spelled('en'), ['en-US']);
  assert.deepEqual(spelled('en-NL', 'nl-NL'), ['en-GB', 'nl'], 'English in the Netherlands');
  assert.deepEqual(spelled('pt'), ['pt-BR']);
  assert.deepEqual(spelled('pt-AO', 'es-AR', 'es-MX', 'de_AT', 'sr-Latn-RS'), ['pt-PT', 'es', 'es-MX', 'de', 'sr']);
  assert.deepEqual(spelled('ja-JP', 'zh-Hans-CN', 'POSIX', ''), [], 'no dictionary: Electron keeps its own choice');
});

test('the shell opens the menu at the click, saves only a picture asked for there, and hides the bar its keys need', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-menu-'));
  try {
    fs.mkdirSync(path.join(root, 'resources'), {recursive: true});
    const seen = JSON.parse(execFileSync(process.execPath, [path.join(here, 'windows-fixture.cjs')], {encoding: 'utf8', timeout: 30000,
      env: {PATH: process.env.PATH, HOME: root, WINDOWS_ROOT: root, WINDOWS_SCENARIO: 'menu'}, stdio: ['ignore', 'pipe', 'pipe']}).trim().split('\n').at(-1)!);
    assert.deepEqual(seen, {spelling: ['nl', 'en-US'], bar: false,
      keys: ['resetZoom', 'zoomIn', 'zoomIn', 'zoomIn', 'zoomOut', 'zoomOut', 'togglefullscreen'],
      nothing: null, text: {rows: 12, x: 40, y: 50, own: true}, before: true, asked: true, saves: [false, true, false, true],
      offered: [path.join('/downloads', 'a.png'), path.join('/pictures', 'a.png')]});
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
