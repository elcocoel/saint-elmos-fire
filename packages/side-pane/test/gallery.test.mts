import assert from 'node:assert/strict';
import test from 'node:test';
import type { ListEntity } from '../src/list-with-details';
import { arrangeGallery } from '../src/gallery';

const row = (id: string, shelf: string, rank?: number): ListEntity => ({
  ref: { home: 'home', kind: 'capability', id }, entity: { shelf, rank },
});

test('featured cards follow their rank and leave the ordered browse shelves', () => {
  const rows = [row('second', 'Tools', 2), row('other', 'Research'), row('one', 'Tools', 1), row('tool', 'Tools')];
  const layout = { featured: { rank: 'rank', label: 'Discover' }, shelves: { field: 'shelf', order: ['Tools'], limit: 4, seeAll: 'See all' } };
  const { featured, shelves } = arrangeGallery(rows, layout, false);
  assert.deepEqual(featured.map(row => row.ref.id), ['one', 'second']);
  assert.deepEqual(shelves.map(shelf => [shelf.label, ...shelf.rows.map(row => row.ref.id)]), [
    ['Tools', 'tool'], ['Research', 'other'],
  ]);
  const filtered = arrangeGallery(rows, layout, true);
  assert.deepEqual(filtered.featured, []);
  assert.equal(filtered.shelves.find(shelf => shelf.label === 'Tools')?.rows.length, 3);
});
