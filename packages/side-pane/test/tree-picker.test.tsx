import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { useState, type ReactElement } from 'react';
import { TreePicker } from '../src/TreeView';

type Button = { props: {
  'aria-haspopup'?: string; 'aria-label'?: string; 'aria-expanded'?: boolean; 'aria-checked'?: boolean; role?: string;
  onClick: (event?: { currentTarget: { closest: () => null; focus: () => void } }) => void;
} };
const { act, create } = createRequire(import.meta.url)('react-test-renderer') as {
  act: (update: () => void) => void;
  create: (element: ReactElement) => { root: { findAllByType: (type: string) => Button[] }; unmount: () => void };
};

test('tree picker marks the current choice and returns focus after changing it', () => {
  function Filter() {
    const [value, setValue] = useState('all');
    return <TreePicker label="Filter" value={value} onChange={setValue}
      choices={[{ value: 'all', label: 'All entries' }, { value: 'marked', label: 'Marked entries' }]} />;
  }

  const view = create(<Filter />);
  const trigger = () => view.root.findAllByType('button').find(button => button.props['aria-haspopup'] === 'menu');
  let focused = false;
  try {
    assert.equal(trigger()?.props['aria-label'], 'Filter, All entries');
    act(() => trigger()!.props.onClick({ currentTarget: { closest: () => null, focus: () => { focused = true; } } }));
    const items = view.root.findAllByType('button').filter(button => button.props.role === 'menuitemradio');
    assert.deepEqual(items.map(item => item.props['aria-checked']), [true, false]);
    act(() => items[1].props.onClick());
    assert.equal(trigger()?.props['aria-label'], 'Filter, Marked entries');
    assert.equal(trigger()?.props['aria-expanded'], false);
    assert.equal(focused, true);
  } finally {
    act(() => view.unmount());
  }
});
