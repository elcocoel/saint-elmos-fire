// The pages at the left of Settings are drawn anew with every page: the list stays where the user had it.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { SettingsPage } from '../src/settings/parts.tsx';

test('a page far down the list opens with the list where it was, and another list starts at its top', () => {
  const asides: { textContent: string; scrollTop: number }[] = [];
  let list = 'Accounts Permissions', shown = 0;
  const current = { scrollIntoView: () => { shown += 1; } };
  const page = (name: string) => <SettingsPage key={name} title={name} navigation={<nav />}>text</SettingsPage>;
  let renderer!: { update(element: unknown): void; unmount(): void };
  act(() => {
    renderer = TestRenderer.create(page('Accounts'), { createNodeMock: (element: { type: string }) => {
      if (element.type !== 'aside') return { querySelector: () => null, setAttribute() {}, removeAttribute() {} };
      const aside = { textContent: list, scrollTop: 0, querySelector: () => current };
      asides.push(aside);
      return aside;
    } });
  });
  asides[0].scrollTop = 420;
  act(() => renderer.update(page('Permissions')));
  assert.equal(asides[1].scrollTop, 420);
  assert.equal(shown, 2);
  list = 'Another app';
  act(() => renderer.update(page('Model')));
  assert.equal(asides[2].scrollTop, 0);
  act(() => renderer.unmount());
});
