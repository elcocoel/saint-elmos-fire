// fire (new): the page's arranger, what the renderer (render.tsx: sashes, arrange mode, a stack's tabs)
// and the frame's commands (layout.resize, layout.hide, layout.show) change the person's arrangement through. A page is
// one door, so it has one: the door's layout store (store.ts) registers itself when it is made, and a frame drawn
// without one (Fire's own frame before a store) draws its sashes still but keeps nothing.
import type { Edit } from './arrange';
import type { Layout } from './schema';

export type Arranged = {
  readonly name: string;
  /** The layout on screen: the file with the person's edits on it. */
  readonly layout: Layout;
  /** The file's own layout. */
  readonly file: Layout;
  readonly edits: readonly Edit[];
  /** Arrange mode: each block can be dragged, closed and given a menu. */
  readonly arranging: boolean;
  /** Wireframe mode (where the door turns it on): every block drawn as a flat box with its name and its
   *  one line, arranged as in arrange mode. */
  readonly wireframe?: boolean;
};

export type EditAnswer = { readonly ok: true; readonly changed: boolean } | { readonly ok: false; readonly code: string; readonly reason: string };

export type Arranger = {
  get(): Arranged;
  subscribe(listener: () => void): () => void;
  /** Edits on the shown layout, checked first: all of them or none. Kept per door and layout, apart from the file. */
  edit(edits: readonly Edit[]): EditAnswer;
  /** Put back a list of edits as it was (undo). */
  setEdits(edits: readonly Edit[]): void;
  /** Back to the file: every size, place and closed block as the file says. */
  resetArrangement(): boolean;
  setArranging(on: boolean): void;
  /** Wireframe mode on or off (a door without it leaves this out). */
  setWireframe?(on: boolean): void;
};

let page: Arranger | null = null;

/** The door's layout store, once made (store.ts layoutStore). */
export function setPageArranger(next: Arranger | null): void {
  page = next;
}

export function pageArranger(): Arranger | null {
  return page;
}
