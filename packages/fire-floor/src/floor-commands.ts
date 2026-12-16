// Fire (new; the window as data): the panes' commands that have keys but had no name an
// agent could call: Go to File, Open Markdown, Close File Tabs, and a pane's zoom (Herdr's pane.zoom; the pane's own
// expand button and its key). The floor (CompanionFloor's FloorConversation) hands its state in through `host`, read
// at call time; its key and buttons change the same state the same way.
import { useEffect, type MutableRefObject } from 'react';
import { surfaceActions } from '@elmo/surface/actions';
import { beginChange, provideView } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import type { CallContext } from '@elmo/surface/actions';
import { shortcutsEnabled } from '@elmo/ui/shortcuts';

export type FloorHost = {
  /** A chat whose workspace files can be searched (the focused pane's). */
  fileChat: string | null;
  picker: 'paths' | 'markdown' | null;
  setPicker: (mode: 'paths' | 'markdown' | null) => void;
  fileTabs: number;
  closeAllFiles: () => void;
  /** The panes, in view.read's order (1 is the first); the zoomed one, the focused one. */
  panes: readonly string[];
  zoomed: string | null;
  focused: string | null;
  setZoom: (pane: string | null) => void;
  /** Messages queued in the composer: the zoom key leaves the chord to their steer then. */
  queued: number;
  /** Moves a pane's tab in front into a new pane beside it; false when the pane has one tab. */
  splitActive: (pane: string, direction: 'right' | 'down') => boolean;
  /** Focuses the next (1) or previous (-1) pane; false with one pane. */
  focusStep: (pane: string, step: number) => boolean;
};

/** The pane a call is for: the one the key was pressed in, else the focused one. */
function paneOf(h: FloorHost, context: CallContext): string | null {
  const at = context.key?.target?.closest?.('[data-tab-group-id]')?.getAttribute('data-tab-group-id');
  return at && h.panes.includes(at) ? at : h.focused;
}

export function useFloorCommands(host: MutableRefObject<FloorHost>) {
  useEffect(() => {
    const now = () => host.current;
    const picker = (name: string, mode: 'paths' | 'markdown', words: string) =>
      action(name, `${words} for the focused chat's workspace, as its key does; the user picks from it. undo closes it.`, {}, [], (_args, context) => {
        const h = now();
        if (!h.fileChat) return fail('unavailable', 'No chat with workspace files is in front.');
        const was = h.picker;
        const done = beginChange(context);
        h.setPicker(mode);
        done(mode === 'paths' ? 'Go to File' : 'Open Markdown', () => now().setPicker(was));
        return ok({ said: mode === 'paths' ? 'Go to File is open.' : 'Open Markdown is open.', undo: 'undo' });
      });
    const offs = [
      surfaceActions.register(picker('files.quickOpen', 'paths', 'Open Go to File (find a file by name)')),
      surfaceActions.register(picker('files.openMarkdown', 'markdown', 'Open the Markdown picker (open a Markdown file)')),
      surfaceActions.register(action('files.closeAll', "Close the file tabs of the focused chat's workspace (pinned ones stay), as Close File Tabs does. undo opens them again.", {}, [], (_args, context) => {
        const h = now();
        if (!h.fileTabs) return fail('unavailable', 'No file tabs are open.');
        const done = beginChange(context, { panes: true });
        h.closeAllFiles();
        done('closing the file tabs');
        return ok({ said: 'The file tabs are closed.', undo: 'undo' });
      })),
      surfaceActions.register(action('pane.zoom', "Show only one pane (Herdr's pane.zoom; the pane's expand button and its key), or all again: pane is its number from view.read (default: the focused one); zooming the zoomed pane shows all. undo puts it back.", {
        pane: { type: ['string', 'number'], description: 'A pane number from view.read (1 is the first), or "focused".' },
      }, [], (args, context) => {
        const h = now();
        if (h.panes.length < 2) return fail('unavailable', 'There is one pane; nothing to zoom.');
        if (context.key && (!shortcutsEnabled || h.queued)) return fail('unavailable', 'The key steers the queued message.');
        let pane = paneOf(h, context);
        if (args.pane !== undefined && args.pane !== 'focused') {
          const n = Number(args.pane);
          pane = Number.isInteger(n) && n >= 1 && n <= h.panes.length ? h.panes[n - 1]! : null;
          if (!pane) return fail('pane_unavailable', `There is no pane ${String(args.pane)}; there are ${h.panes.length} panes.`);
        }
        if (!pane) return fail('pane_unavailable', 'No pane is focused.');
        const was = h.zoomed;
        const next = was === pane ? null : pane;
        const done = beginChange(context);
        h.setZoom(next);
        done(next ? 'zooming a pane' : 'showing every pane', () => now().setZoom(was));
        return ok({ said: next ? `Only pane ${h.panes.indexOf(next) + 1} is shown.` : 'Every pane is shown.', undo: 'undo' });
      })),
      surfaceActions.register(action('pane.split', "Move the focused pane's tab in front into a new pane beside it, right or down (Herdr's pane.split; Split Pane Right and Down). The pane needs two tabs. undo puts the panes back.", {
        direction: { type: 'string', enum: ['right', 'down'], description: 'Where the new pane goes.' },
      }, ['direction'], (args, context) => {
        const h = now();
        const pane = paneOf(h, context);
        if (!pane || (context.key && !shortcutsEnabled)) return fail('unavailable', 'No pane is focused.');
        const done = beginChange(context, { panes: true });
        if (!h.splitActive(pane, args.direction === 'down' ? 'down' : 'right')) return fail('unavailable', 'The pane has one tab; there is nothing to move beside it.');
        done(`splitting ${args.direction === 'down' ? 'down' : 'right'}`);
        return ok({ said: `The tab is in a new pane ${args.direction === 'down' ? 'below' : 'to the right'}.`, undo: 'undo' });
      })),
      ...([['pane.next', 1, 'next'], ['pane.prev', -1, 'previous']] as const).map(([name, step, words]) =>
        surfaceActions.register(action(name, `Focus the ${words} pane (Focus ${words === 'next' ? 'Next' : 'Previous'} Pane): its chat gets the voice and typing. undo puts the focus back.`, {}, [], (_args, context) => {
          const h = now();
          const pane = paneOf(h, context);
          if (!pane || (context.key && !shortcutsEnabled)) return fail('unavailable', 'No pane is focused.');
          const done = beginChange(context, { panes: true });
          if (!h.focusStep(pane, step)) return fail('unavailable', 'There is one pane.');
          done(`the ${words} pane`);
          return ok({ said: `The ${words} pane is focused.`, undo: 'undo' });
        }))),
      provideView('floor', () => {
        const h = now();
        return { zoomedPane: h.zoomed ? h.panes.indexOf(h.zoomed) + 1 : null, filePicker: h.picker };
      }),
    ];
    return () => { for (const off of offs) off(); };
  }, [host]);
}
