// Files dropped on a terminal (terminal-drop.ts), as Orca 1.4.309's desktop types them (terminal-drop-path-writer.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { dropText, isImagePath, shellDroppedPaths, shellQuotePath } from '../src/terminal-drop.ts';

const P = '\x1b[200~';
const E = '\x1b[201~';

test('a plain path is typed bare, any other quoted for the shell, then a space', () => {
  assert.equal(dropText(['/tmp/a/notes.md'], 'posix'), '/tmp/a/notes.md ');
  assert.equal(dropText(['/tmp/my notes.md'], 'posix'), `'/tmp/my notes.md' `);
  assert.equal(dropText(["/tmp/it's.md"], 'posix'), `'/tmp/it'\\''s.md' `);
  assert.equal(dropText(['C:\\Users\\a b\\notes.md'], 'windows'), '"C:\\Users\\a b\\notes.md" ');
  assert.equal(dropText(['/tmp/a.md', '/tmp/b.md'], 'posix'), '/tmp/a.md /tmp/b.md ');
  assert.equal(shellQuotePath('/tmp/x@y:z-1.txt', 'posix'), '/tmp/x@y:z-1.txt');
});

test('an image goes in as a bracketed paste, raw where safe, else backslash-escaped', () => {
  assert.equal(dropText(['/tmp/shot.png'], 'posix'), `${P}/tmp/shot.png${E}`);
  assert.equal(dropText(['/tmp/my shot.PNG'], 'posix'), `${P}/tmp/my\\ shot.PNG${E}`);
  assert.equal(dropText(['/tmp/a.png', '/tmp/b.jpg'], 'posix'), `${P}/tmp/a.png${E}${P}/tmp/b.jpg${E}`);
  assert.equal(dropText(['/tmp/a.png', '/tmp/notes.md'], 'posix'), `${P}/tmp/a.png${E} /tmp/notes.md `);
  assert.equal(dropText(['/tmp/a b.png', '/tmp/c.png'], 'posix'), `${P}/tmp/a\\ b.png${E} ${P}/tmp/c.png${E}`);
  assert.ok(isImagePath('/x/y.webp') && !isImagePath('/x.png/notes') && !isImagePath('/x/heic.heic'));
});

test('never a raw control byte: POSIX gets $\'…\', Windows drops them', () => {
  assert.equal(dropText(['/tmp/a\nb.md'], 'posix'), `$'/tmp/a\\nb.md' `);
  assert.equal(dropText(['/tmp/a\x07.png'], 'posix'), `$'/tmp/a\\x07.png' `);
  assert.equal(dropText(['C:\\a\rb.md'], 'windows'), 'C:\\ab.md ');
});

test('the paths come from the app around the page, or not at all', async () => {
  const file = { name: 'a.md' } as File;
  assert.equal(await shellDroppedPaths([file], undefined), null);
  assert.equal(await shellDroppedPaths([file], { capabilities: [], send: async () => ({}) }), null);
  // Windows and Linux: each File's own path.
  assert.deepEqual(await shellDroppedPaths([file], { capabilities: [], send: async () => ({}), pathsForFiles: () => ['/tmp/a.md'] }), ['/tmp/a.md']);
  assert.equal(await shellDroppedPaths([file], { capabilities: [], send: async () => ({}), pathsForFiles: () => [''] }), null);
  // The Mac: the drag's file URLs, asked for once the drop lands.
  const asked: string[] = [];
  const mac = { capabilities: ['files.droppedPaths'], send: async (m: { type: string }) => { asked.push(m.type); return { paths: ['/tmp/a.md'] }; } };
  assert.deepEqual(await shellDroppedPaths([file], mac), ['/tmp/a.md']);
  assert.deepEqual(asked, ['files.droppedPaths']);
  assert.equal(await shellDroppedPaths([file], { ...mac, send: async () => ({ paths: [] }) }), null);
  assert.equal(await shellDroppedPaths([file], { ...mac, send: async () => { throw new Error('gone'); } }), null);
});
