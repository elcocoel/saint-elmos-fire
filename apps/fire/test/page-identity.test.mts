// Fire's door names itself as the brand reads, "Fire" (Fire's logo with "mini"
// beside it), and its tab carries Fire's mark: the lifted wordmark's own paths, no new artwork. The wordmark is drawn
// black, which a dark tab bar would swallow, so the icon takes Fire's text colour per scheme (pitch's --text-primary,
// light and dark), as the page's own mark does (.brand-fire: the wordmark as a mask in --settings-text).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const read = (rel: string) => readFile(new URL(rel, import.meta.url), 'utf8');
const pathsOf = (svg: string) => [...svg.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map((m) => m[1]);

test('the page is "Fire" and links Fire\'s mark as its icon', async () => {
  const html = await read('../index.html');
  assert.match(html, /<title>Fire<\/title>/);
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\.\/fire-mark\.svg" \/>/);
  assert.doesNotMatch(html, /href="data:,"/);
});

test("the icon is the lifted wordmark's own paths, in Fire's text colour for each scheme", async () => {
  const mark = await read('../fire-mark.svg');
  const wordmark = await read('../../../packages/composer-voice/lift/public/brand/fire-wordmark.svg');
  assert.ok(pathsOf(wordmark).length > 0);
  assert.deepEqual(pathsOf(mark), pathsOf(wordmark), 'same artwork');
  assert.match(mark, /viewBox="0 0 1068 471"/);
  // An SVG icon is parsed as XML, where a comment may not hold "--".
  for (const comment of mark.matchAll(/<!--([\s\S]*?)-->/g)) assert.ok(!comment[1]!.includes('--'), 'no "--" inside a comment');
  const tokens = await read('../../../packages/tokens/src/tokens.generated.css');
  const textIn = (mode: string) => {
    const at = tokens.indexOf(`html[data-constellation-theme='pitch'][data-constellation-mode='${mode}']`);
    return tokens.slice(at).match(/--text-primary:\s*(#[0-9a-f]{6})/i)![1]!.toLowerCase();
  };
  assert.match(mark, new RegExp(`path\\s*\\{\\s*fill:\\s*${textIn('light')}`));
  assert.match(mark, new RegExp(`@media \\(prefers-color-scheme: dark\\)\\s*\\{\\s*path\\s*\\{\\s*fill:\\s*${textIn('dark')}`));
});
