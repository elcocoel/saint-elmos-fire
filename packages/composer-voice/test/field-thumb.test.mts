// The composer field's thumb on Windows and Linux (packages/composer-voice/src/field-thumb.ts). Its look and hover are
// proved in the VMs (.gate); here, its length and place, and that it never attaches where the page is not marked.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fieldThumb, ms, thumbSpan } from '../src/field-thumb.ts';

test('the thumb is its share of the draft long, never under the minimum, and as far down as the draft is scrolled', () => {
  assert.equal(thumbSpan({ scrollTop: 0, scrollHeight: 100, clientHeight: 100 }, 24), null, 'everything shows');
  assert.equal(thumbSpan({ scrollTop: 0, scrollHeight: 101, clientHeight: 100 }, 24), null, 'a pixel of rounding');
  assert.deepEqual(thumbSpan({ scrollTop: 0, scrollHeight: 400, clientHeight: 200 }, 24), { length: 100, offset: 0 });
  assert.deepEqual(thumbSpan({ scrollTop: 200, scrollHeight: 400, clientHeight: 200 }, 24), { length: 100, offset: 100 });
  assert.deepEqual(thumbSpan({ scrollTop: 100, scrollHeight: 400, clientHeight: 200 }, 24), { length: 100, offset: 50 });
  assert.deepEqual(thumbSpan({ scrollTop: 9900, scrollHeight: 10000, clientHeight: 100 }, 24), { length: 24, offset: 76 });
  assert.deepEqual(thumbSpan({ scrollTop: 99999, scrollHeight: 10000, clientHeight: 100 }, 24), { length: 24, offset: 76 }, 'never past the end');
});

test('the linger token reads in either unit: the build writes 900ms as .9s', () => {
  for (const [value, want] of [['900ms', 900], ['.9s', 900], [' 0.9s ', 900], ['1s', 1000], ['120ms', 120], ['', 0], ['none', 0]] as const)
    assert.equal(ms(value), want, value);
});

test('nothing attaches where the page is not marked classic (the Mac, a phone, no browser)', () => {
  assert.equal(fieldThumb({} as HTMLTextAreaElement, {} as HTMLElement), null);
});

test('its stylesheet names only tokens, and hides the field\'s own bar only under the mark', () => {
  const css = readFileSync('packages/composer-voice/src/field-thumb.css', 'utf8');
  const tokens = readFileSync('packages/tokens/src/tokens.generated.css', 'utf8');
  const defined = new Set([...tokens.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(defined.has(name), `undefined token ${name}`);
  assert.match(css, /:root\[data-scrollbars='classic'\] \.fm-main \.se-composer-textarea \{ scrollbar-width: none; \}/);
  assert.equal([...css.matchAll(/scrollbar-width/g)].length, 1);
});
