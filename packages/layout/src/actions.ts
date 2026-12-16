// fire: what an agent can do with the window's layout, through Agent
// Agency (connect/AGENCY.md, connect/LAYOUTS.md). Herdr's names verbatim: layout.switch {name},
// layout.clone {name, as}; layout.read is ours. Each answers what was observed (`said`), and a change can be undone with
// the door's `undo`: the layout before comes back, and a copy a clone made goes if nobody has edited it since.
// The person's arrangement of the shown layout (arrange.ts: what the sashes, arrange mode and these
// commands change, apart from the file): layout.read shows it (each node's size now, the file's, its px on screen, the
// closed blocks), layout.move moves a node, layout.reset gives the file back, layout.arrange turns arrange mode on or
// off. layout.show, layout.hide, layout.toggle and layout.resize take any node too (the frame's commands,
// side-pane/frame-commands.ts, node-commands.ts). undo puts the arrangement back as it was.
import { useSyncExternalStore } from 'react';
import type { SurfaceAction } from '@elmo/surface/actions';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { closedBlocks, describe, nodeIn, resolveNode, titleOf, WHERE, type Where } from './arrange';
import { measure } from './measure';
import { blockNames, blockSpec, freeFloatsAllowed, parseLayout, reasonLine } from './schema';
import { BACK_KEY, BACK_KEY_WORDS, SHIPPED_FILES, type FrameSnap, type LayoutStore, type Shown } from './store';

export type FrameHooks = {
  store: LayoutStore;
  /** The door's name in a sentence ("Fire"). */
  label: string;
  /** Record one change for the door's undo, with the frame as it was. */
  remember: (label: string, frame: FrameSnap) => void;
  /** The screen now (the door's view.read), for an answer. */
  view: () => unknown;
};

/** The shown layout, for view.read. */
export function frameView(store: LayoutStore) {
  const now = store.get();
  const closed = closedBlocks(now.layout).map((b) => b.id);
  return {
    layout: now.name, from: now.source === 'personal' ? 'yours' : 'shipped', problem: now.error, backKey: BACK_KEY,
    arranged: now.edits.length > 0, ...(closed.length ? { closed } : {}), ...(now.arranging ? { arranging: true } : {}),
  };
}

/** The shown layout, kept current in React. */
export function useShownLayout(store: LayoutStore): Shown {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

const nameArg = { type: 'string', description: 'A layout’s name, from layout.read (e.g. "fire").' };

export function layoutActions(hooks: FrameHooks): SurfaceAction[] {
  const { store, label } = hooks;
  const guide = (folder: string) => [
    `A layout is the whole ${label} window as a tree of nodes, in Herdr's words: "row" and "column" (children side by side or stacked), "stack" (one child, "active"), and "block" (one of ${label}'s parts: {"content": {"block": <name>}}).`,
    'Any node takes "id", "size" ({"px": n} or {"weight": n}; a block left unsized keeps its own size), "min" and "max" (px), "hidden" (true leaves it out) and "title". A row, column or stack may carry "floating": [{"id", "content", "edge", "align", "peek"?}].',
    `Shipped layouts never change: layout.clone copies one into ${folder || 'the layouts folder'} and shows the copy. Edit the copy's file: ${label} redraws it within two seconds, or call layout.switch with its name to apply it now and hear what happened.`,
    `A file that can't be drawn never is: the last good version stays on screen, and the reason is in layout.read and in <name>.error beside the file. Unknown blocks, props or keys are refused, never run. ${BACK_KEY_WORDS} always brings back ${store.home}. undo puts back the layout before the last change.`,
    `Without touching any file, the user's own arrangement of the shown layout (what they drag) is yours too: "arranged" in this answer shows each node's size now, the file's and its px on screen. layout.resize {id, px | weight} sizes a node, layout.hide {id} closes a block and layout.show {id} brings it back (or shows a tab), layout.move {id, to, where} moves one (before, after, left, right, above, below, or tab: into tabs with "to"), layout.reset gives the file's arrangement back. Each can be undone.`,
  ].join(' ');

  return [
    action('layout.read', `The window's layout: which one ${label} shows, every layout there is (shipped and the user's own, with their files), one layout's JSON (the shown one unless "name" says which), the blocks a layout can place, and how to change it. Read it before changing the layout.`, {
      name: nameArg,
    }, [], async (args) => {
      const now = store.get();
      const shipped = store.shipped();
      const { folder, layouts } = await store.list();
      const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : now.name;
      let layout: unknown = null;
      let file: string | null = null;
      let problem: string | null = name === now.name ? now.error : null;
      if (shipped.includes(name)) {
        layout = SHIPPED_FILES[name];
      } else {
        let read: Awaited<ReturnType<LayoutStore['readFile']>>;
        try {
          read = await store.readFile(name);
        } catch (error) {
          return fail('layout_unavailable', `The layouts can't be read now: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!read) return fail('layout_unavailable', `No layout is called “${name}”.`, { layouts: [...shipped, ...layouts.map((l) => l.name)] });
        file = read.file;
        const checked = parseLayout(read.text);
        if (checked.ok) layout = JSON.parse(read.text);
        else {
          problem = reasonLine(checked);
          layout = read.text;
        }
      }
      const arranged = name === now.name ? {
        changed: now.edits.length > 0,
        tree: describe(now.layout, now.file, measure(now.layout)),
        closed: closedBlocks(now.layout),
        arranging: now.arranging,
      } : undefined;
      return ok({
        shown: now.name,
        from: now.source === 'personal' ? 'yours' : 'shipped',
        ...(arranged ? { arranged } : {}),
        ...(now.error ? { shownProblem: `${now.name}'s file can't be drawn, so the last good version is on screen: ${now.error}` } : {}),
        layouts: [
          ...shipped.map((n) => ({ name: n, shipped: true })),
          ...layouts.filter((l) => !shipped.includes(l.name)).map((l) => ({ name: l.name, file: l.file, ...(l.error ? { problem: l.error } : {}) })),
        ],
        name,
        file,
        problem,
        layout,
        folder,
        blocks: Object.fromEntries(blockNames().map((block) => [block, blockSpec(block)!.says])),
        guide: guide(folder),
      });
    }),

    action('layout.switch', `Show another layout in ${label}: a shipped one ("${store.home}") or one of the user's own, read from its file now and checked first. A broken file is refused with the reason and nothing on screen changes. Switching to the layout already shown redraws it from its file now. undo brings back the layout before.`, {
      name: nameArg,
    }, ['name'], async (args) => {
      const name = String(args.name).trim();
      const before = store.snapshot();
      const answer = await store.switchTo(name);
      if (!answer.ok) return fail(answer.code, `${answer.reason} ${label} still shows ${store.get().name}.`, { problem: answer.code === 'layout_broken' ? answer.reason : undefined, frame: frameView(store) });
      const moved = answer.changed && before.shown !== name;
      if (moved) hooks.remember(`switching to ${name}`, before);
      const said = !answer.changed
        ? (answer.file ? `${label} already shows “${name}”, as its file says now.` : `${label} already shows ${name}.`)
        : moved ? `${label} shows the layout “${name}” now.` : `${label} redrew “${name}” from its file.`;
      return ok({ said, ...(moved ? { undo: 'undo' } : {}), frame: frameView(store), view: hooks.view() });
    }),

    action('layout.clone', `Copy a layout to a new file of the user's own and show the copy (Herdr's layout.clone): "as" names it (default <name>-copy; a name already used is refused). The copy looks the same until its file is edited. undo brings back the layout before and removes the copy if nobody has edited it.`, {
      name: nameArg,
      as: { type: 'string', description: 'The copy’s name: lower case letters, digits and dashes (e.g. "panel-right").' },
    }, ['name'], async (args) => {
      const name = String(args.name).trim();
      const as = typeof args.as === 'string' && args.as.trim() ? args.as.trim() : undefined;
      const before = store.snapshot();
      const answer = await store.clone(name, as);
      if (!answer.ok) return fail(answer.code, answer.reason, { frame: frameView(store) });
      hooks.remember(`the copy ${answer.name}`, { ...before, made: [{ name: answer.name, version: answer.version }] });
      return ok({
        said: `“${answer.name}” is a copy of ${name}, now on screen; it looks the same until its file changes.`,
        file: answer.file,
        next: `Edit ${answer.file}: ${label} redraws it within two seconds, or call layout.switch {"name": "${answer.name}"} to apply it now and hear what happened.`,
        undo: 'undo',
        frame: frameView(store),
        view: hooks.view(),
      });
    }),

    action('layout.move', `Move a part of the ${label} window somewhere else, as dragging it in arrange mode does: "id" is the node (or its block's name) from layout.read, "to" the node it goes beside, and "where" before or after it among its siblings, left, right, above or below it (a new row or column takes both when theirs runs the other way), or tab (the two become tabs of one stack; a tab already in a stack joins it). Only the user's arrangement changes, never the layout's file. undo puts it back.`, {
      id: { type: 'string', description: 'The node to move: its id from layout.read, or its block (e.g. "ticket").' },
      to: { type: 'string', description: 'The node it goes beside: an id or a block.' },
      where: { type: 'string', enum: [...WHERE], description: 'before, after, left, right, above, below, or tab.' },
    }, ['id', 'to', 'where'], (args) => {
      const now = store.get();
      const id = resolveNode(now.layout, String(args.id).trim());
      const to = resolveNode(now.layout, String(args.to).trim());
      const where = String(args.where) as Where;
      if (!WHERE.includes(where)) return fail('invalid_arguments', `where is one of ${WHERE.join(', ')}.`);
      if (!id || !to) return fail('layout_node_unavailable', `${now.name} has no node called “${!id ? args.id : args.to}”.`, { frame: frameView(store) });
      const before = store.snapshot();
      const done = store.edit([{ op: 'move', id, to, where }]);
      if (!done.ok) return fail(done.code, `${done.reason} Nothing moved.`, { frame: frameView(store) });
      const title = titleOf(nodeIn(now.layout, id)!.node);
      const other = titleOf(nodeIn(now.layout, to)!.node);
      if (!done.changed) return ok({ said: `${title} is already there.`, frame: frameView(store) });
      hooks.remember(`moving ${title}`, before);
      const said = where === 'tab' ? `${title} is a tab beside ${other} now.`
        : where === 'before' || where === 'after' ? `${title} is ${where} ${other} now.`
        : `${title} is ${where === 'left' || where === 'right' ? `to the ${where} of` : where} ${other} now.`;
      return ok({ said, undo: 'undo', frame: frameView(store), view: hooks.view() });
    }),

    action('layout.reset', `The shown layout as its file says: every size the user dragged, every block moved, closed or put in tabs goes back to the file's (Fire keeps the user's arrangement per layout, apart from the file; this drops it). undo brings the arrangement back.`, {}, [], () => {
      const before = store.snapshot();
      if (!store.resetArrangement()) return ok({ said: `${label}'s window is already as its layout says.`, frame: frameView(store) });
      hooks.remember('resetting the window', before);
      return ok({ said: `${label}'s window is back to its layout's sizes and places.`, undo: 'undo', frame: frameView(store), view: hooks.view() });
    }),

    // Arrange mode is a door's own, as the wireframe is: only a door that turns free arranging on
    // (schema.ts allowFreeFloats) has it. Any other door keeps its sashes and the frame's commands.
    ...(!freeFloatsAllowed() ? [] : [action('layout.arrange', `Arrange mode, as the Appearance menu's Arrange does: each block gets a frame with its name, a menu and a close button, and can be dragged onto another (its edge: beside it; its middle: tabs with it); a bar lists the closed blocks, Reset and Done. "on" false (or Escape, or Done) ends it. Changes nothing by itself.`, {
      on: { type: 'boolean', description: 'true: on (the default); false: off.' },
    }, [], (args) => {
      const on = args.on === undefined ? true : args.on === true;
      const was = store.get().arranging;
      store.setArranging(on);
      return ok({ said: on ? (was ? 'Arrange mode is already on.' : 'Arrange mode is on: drag a block onto another, or use its menu.') : (was ? 'Arrange mode is off.' : 'Arrange mode is already off.') });
    })]),
  ];
}
