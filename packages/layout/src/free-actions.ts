// fire (new): the layout commands of a door that turns free arranging on (schema.ts allowFreeFloats). A
// door mounts these with its own commands; a door that doesn't (Fire) has none of them, and its window list is as
// it was. What the person does in arrange mode an agent does by the same name:
//   layout.wireframe {on}               every block a flat box with its name and its one line, arranged as in arrange mode
//   layout.float {id, x?, y?, w?, h?}   a block taken out to float free over the window, or a free float moved or sized
//   layout.dock {id, to, where}         a free float put back in the window beside a node, or into tabs with it
//   layout.save {as?}                   the arrangement written as a layout file of the user's own, and shown
//   layout.export {as?}                 the arrangement written to a file to read; nothing on screen changes
// layout.hide and layout.show (the frame's) hide a free float and bring it back where it floated. Each change is the
// person's arrangement (arrange.ts), apart from the file, until it is saved; undo puts it back.
import type { SurfaceAction } from '@elmo/surface/actions';
import { beginChange } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { floatTitle, freeIn, nodeIn, resolveNode, titleOf, WHERE, type Where } from './arrange';
import { boxOf } from './measure';
import { blockSpec, FREE_LEAST, floatsFree, freeFloatsAllowed, type At } from './schema';
import type { LayoutStore } from './store';

const num = (description: string) => ({ type: 'number', description });
const off = () => fail('unavailable', 'Free arranging is off in this window.');

/** Where a block floats when no place is given: a little in from where it was, at most half the window's size. */
function firstPlace(store: LayoutStore, id: string, count: number): At {
  const now = store.get();
  const box = boxOf(now.layout, id);
  const root = boxOf(now.layout, now.layout.id);
  const step = 24 * (count + 1);
  const w = Math.max(FREE_LEAST.w, Math.min(box?.w ?? 360, Math.round((root?.w ?? 960) / 2)));
  const h = Math.max(FREE_LEAST.h, Math.min(box?.h ?? 280, Math.round((root?.h ?? 640) / 2)));
  return { x: (box?.x ?? 0) + step, y: (box?.y ?? 0) + step, w, h };
}

function freeCount(store: LayoutStore): number {
  let count = 0;
  const walk = (node: ReturnType<LayoutStore['get']>['layout']) => {
    if (node.type === 'block') return;
    count += (node.floating ?? []).filter((f) => f.at !== undefined).length;
    node.children.forEach(walk);
  };
  walk(store.get().layout);
  return count;
}

export function freeLayoutActions({ store, label }: { store: LayoutStore; label: string }): SurfaceAction[] {
  return [
    action('layout.wireframe', `Wireframe mode in ${label}'s window: every block drawn as a flat box with its name and one line on what it is for, and candidates with nothing behind them yet marked "not built", arranged as in arrange mode (drag a box beside, above or below another, or into tabs; float it; hide it). "on" false shows the real blocks again, arranged the same. Changes nothing by itself.`, {
      on: { type: 'boolean', description: 'true: on (the default); false: off.' },
    }, [], (args) => {
      if (!freeFloatsAllowed()) return off();
      const on = args.on === undefined ? true : args.on === true;
      const was = !!store.get().wireframe;
      if (on) store.setArranging(true);
      store.setWireframe(on);
      return ok({ said: on ? (was ? 'Wireframe mode is already on.' : 'Wireframe mode is on: every block is a box to arrange.') : (was ? 'Wireframe mode is off: the real blocks, arranged the same.' : 'Wireframe mode is already off.') });
    }),

    action('layout.float', `Float a block free over ${label}'s window, as a trading desk's floating panes: its own place and size in px from the window's top left corner, dragged by its head and resized by its corner. On a block in the window it comes out of its place (x, y, w, h left out: a little in from where it was); on a block already floating it moves or resizes it (what is left out stays). layout.dock puts it back; layout.hide hides it. undo puts it back.`, {
      id: { type: 'string', description: 'The block: its node id from layout.read, or its block (e.g. "ticket").' },
      x: num('px from the left'), y: num('px from the top'), w: num('width in px'), h: num('height in px'),
    }, ['id'], (args, context) => {
      if (!freeFloatsAllowed()) return off();
      const now = store.get();
      const id = resolveNode(now.layout, String(args.id).trim());
      if (!id) return fail('layout_node_unavailable', `${now.name} has no block called “${args.id}”.`);
      const given = (key: 'x' | 'y' | 'w' | 'h') => (args[key] === undefined ? undefined : Number(args[key]));
      if ((['x', 'y', 'w', 'h'] as const).some((key) => given(key) !== undefined && !Number.isFinite(given(key)!))) return fail('invalid_arguments', 'x, y, w and h are numbers of px.');
      const free = freeIn(now.layout, id);
      const docked = nodeIn(now.layout, id)?.node;
      if (!free && docked?.type !== 'block') return fail('layout_refused', `${id} is a ${docked?.type ?? 'node'}; only a block floats free.`);
      const block = free ? free.float.content.block : docked!.type === 'block' ? docked!.content.block : '';
      if (!floatsFree(block)) return fail('layout_refused', `${blockSpec(block) && docked ? titleOf(docked) : block} doesn't float free.`);
      const base = free ? free.float.at : firstPlace(store, id, freeCount(store));
      const at: At = { x: given('x') ?? base.x, y: given('y') ?? base.y, w: given('w') ?? base.w, h: given('h') ?? base.h };
      const before = now.edits;
      const done = beginChange(context);
      const answer = store.edit([{ op: 'float', id, at }]);
      if (!answer.ok) return fail(answer.code, `${answer.reason} Nothing moved.`);
      const title = free ? floatTitle(free.float) : titleOf(docked!);
      if (!answer.changed) return ok({ said: `${title} already floats there.` });
      done(`floating ${title}`, () => store.setEdits(before));
      const placed = freeIn(store.get().layout, id)?.float.at ?? at;
      return ok({ said: free ? `${title} floats at ${placed.x}, ${placed.y}, ${placed.w} by ${placed.h} px.` : `${title} floats free over the window; layout.dock puts it back.`, undo: 'undo', node: id, at: placed });
    }),

    action('layout.dock', `Put a free float back in ${label}'s window, as dropping it on a block in arrange mode does: "to" is the node it goes beside, "where" before, after, left, right, above or below it, or tab (into tabs with it). undo floats it again.`, {
      id: { type: 'string', description: 'The free float: its id or its block.' },
      to: { type: 'string', description: 'The node it goes beside: an id or a block.' },
      where: { type: 'string', enum: [...WHERE], description: 'before, after, left, right, above, below, or tab.' },
    }, ['id', 'to', 'where'], (args, context) => {
      if (!freeFloatsAllowed()) return off();
      const now = store.get();
      const free = freeIn(now.layout, String(args.id).trim());
      if (!free) return fail('layout_node_unavailable', `Nothing called “${args.id}” floats free; layout.move moves a block in the window.`);
      const to = resolveNode(now.layout, String(args.to).trim());
      const where = String(args.where) as Where;
      if (!WHERE.includes(where)) return fail('invalid_arguments', `where is one of ${WHERE.join(', ')}.`);
      if (!to || !nodeIn(now.layout, to)) return fail('layout_node_unavailable', `${now.name} has no node called “${args.to}” in the window.`);
      const before = now.edits;
      const done = beginChange(context);
      const answer = store.edit([{ op: 'move', id: free.float.id, to, where }]);
      if (!answer.ok) return fail(answer.code, `${answer.reason} It still floats.`);
      const title = floatTitle(free.float);
      const other = titleOf(nodeIn(now.layout, to)!.node);
      done(`docking ${title}`, () => store.setEdits(before));
      const said = where === 'tab' ? `${title} is a tab beside ${other} now.`
        : where === 'before' || where === 'after' ? `${title} is ${where} ${other} now.`
        : `${title} is ${where === 'left' || where === 'right' ? `to the ${where} of` : where} ${other} now.`;
      return ok({ said, undo: 'undo', node: free.float.id });
    }),

    action('layout.save', `Save the arrangement on screen as a layout of the user's own: the same data as a shipped layout, with every move, size, float and hidden block in it, written to the shown layout's own file (a shipped one: <name>-mine, or "as") and shown. undo shows the layout before.`, {
      as: { type: 'string', description: 'The file’s name: lower case letters, digits and dashes.' },
    }, [], async (args, context) => {
      if (!freeFloatsAllowed()) return off();
      const as = typeof args.as === 'string' && args.as.trim() ? args.as.trim() : undefined;
      const done = beginChange(context);
      const answer = await store.saveArranged(as);
      if (!answer.ok) return fail(answer.code, answer.reason);
      done(`saving ${answer.name}`, () => store.restore(answer.was));
      return ok({ said: `Saved as “${answer.name}”, now on screen.`, name: answer.name, file: answer.file, undo: 'undo' });
    }),

    action('layout.export', `Write the arrangement on screen to a layout file to read (default <door>-export, or "as"), the same data layout.save writes; nothing on screen changes. Answers the file and the layout.`, {
      as: { type: 'string', description: 'The file’s name: lower case letters, digits and dashes.' },
    }, [], async (args) => {
      if (!freeFloatsAllowed()) return off();
      const as = typeof args.as === 'string' && args.as.trim() ? args.as.trim() : undefined;
      const answer = await store.exportArranged(as);
      if (!answer.ok) return fail(answer.code, answer.reason);
      return ok({ said: `Exported to ${answer.file}.`, name: answer.name, file: answer.file, layout: answer.layout });
    }),
  ];
}
