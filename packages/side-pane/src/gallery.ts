import { humanText, readField, type ListEntity, type ListWithDetailsDescription } from './list-with-details';

type Layout = {
  featured?: { rank: string; label: string; artwork?: string };
  shelves?: { field: string; order?: readonly string[]; limit?: number; seeAll?: string };
};

export type GalleryDescription = Omit<ListWithDetailsDescription, 'kind'> & {
  kind: 'gallery';
  gallery: Layout & {
    card: { source?: string; image?: string; badges?: ListWithDetailsDescription['detail']['badges'] };
    pageSize?: number;
    columns?: number;
    sideIndex?: boolean;
    introduction?: string;
    remote?: { sourceFacet?: string; categoryFacet?: string };
    installed?: {
      label: string; browse: string; collections: ListWithDetailsDescription['collections'];
      actions: ListWithDetailsDescription['actions'];
      detail: ListWithDetailsDescription['detail']; states: ListWithDetailsDescription['states']; tabs?: readonly string[];
    };
  };
};

export function arrangeGallery(rows: readonly ListEntity[], layout: Layout, narrowed: boolean) {
  const rank = (row: ListEntity) => {
    const rank = readField(row.entity, layout.featured?.rank);
    return typeof rank === 'number' && rank > 0 ? rank : Infinity;
  };
  const featured = layout.featured && !narrowed
    ? rows.filter(row => Number.isFinite(rank(row))).sort((left, right) => rank(left) - rank(right))
    : [];
  const heroes = new Set(featured);
  const grouped = new Map<string, ListEntity[]>();
  for (const row of rows) {
    if (heroes.has(row)) continue;
    const label = humanText(readField(row.entity, layout.shelves?.field)) ?? '';
    const shelf = grouped.get(label);
    if (shelf) shelf.push(row);
    else grouped.set(label, [row]);
  }
  const shelfRank = (label: string) => {
    const position = layout.shelves?.order?.indexOf(label) ?? -1;
    return position < 0 ? Infinity : position;
  };
  const shelves = Array.from(grouped, ([label, rows]) => ({ label, rows }))
    .sort((left, right) => shelfRank(left.label) - shelfRank(right.label));
  return { featured, shelves };
}

/** Media supplied by the home, with same-origin data restricted to image data used by img elements. */
export function galleryImage(value: unknown) {
  if (typeof value !== 'string') return undefined;
  if (/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
}
