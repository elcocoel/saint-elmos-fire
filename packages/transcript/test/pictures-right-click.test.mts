// A right-click on a picture reaches the picture, so the system's own menu offers to copy and save it: a picture in the
// words and the large view both, whose button and canvas around them would otherwise take the click.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rule = (file: string, selector: string) => {
  const css = readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const body = css.split(`${selector} {`)[1]?.split('}')[0];
  assert.ok(body, `${selector} is in ${file}`);
  return body;
};

test('a picture in a chat takes the pointer itself', () => {
  assert.doesNotMatch(rule('../src/orca/native-chat-media.css', '.fm-md-image-img'), /pointer-events/);
  assert.doesNotMatch(rule('../../ui/src/orca/components/editor/pan-zoom-image.css', '.fm-pz-image'), /pointer-events/);
});
