import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));
const { RangeSlider } = await import('../src/RangeSlider');

test('a reused slider respects its own bounds and step with keyboard and pointer input', () => {
  let value = 1;
  let commits = 0;
  const tree = TestRenderer.create(<RangeSlider label="Scroll speed" min={0.5} max={4} step={0.5} value={value}
    change={next => { value = next; }} commit={() => commits++} />);
  const slider = tree.root.findByProps({ role: 'slider' });
  act(() => slider.props.onKeyDown({ key: 'End', preventDefault() {} }));
  assert.equal(value, 4);
  act(() => slider.props.onKeyDown({ key: 'Home', preventDefault() {} }));
  assert.equal(value, 0.5);
  act(() => slider.props.onPointerDown({ isPrimary: true, button: 0, pointerId: 1, clientX: 150,
    currentTarget: { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 100, width: 100 }) } }));
  assert.equal(value, 2.5);
  act(() => slider.props.onKeyUp());
  assert.equal(commits, 1);
  tree.unmount();
});
