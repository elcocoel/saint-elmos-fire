---
name: fire-layouts
description: Change where things are in the Fire window when your user asks ("put the panel on the right", "hide the usage strip"). The window is a layout file, in Herdr's layout vocabulary; you copy Fire's own and edit the copy, safely, while the app runs.
---

# Change the window's layout

Your user says "put the panel on the right", and you do it. The whole window is a **layout**: a small JSON file saying which part goes where. Fire's own layout never changes. You copy it, edit the copy, and Fire shows the copy. "Undo" puts Fire's own back. Define the `fire` command for your shell in [AGENCY.md](AGENCY.md) first.

```bash
fire /api/surface '{"operation":"invoke","action":"layout.read","arguments":{}}'
fire /api/surface '{"operation":"invoke","action":"layout.clone","arguments":{"name":"fire","as":"panel-right"}}'
# edit the file it names (…/layouts/panel-right.json), then:
fire /api/surface '{"operation":"invoke","action":"layout.switch","arguments":{"name":"panel-right"}}'
```

- `layout.read` says which layout is on screen, lists every layout with its file, shows one layout's JSON (`name`), and lists the parts a layout can place.
- `layout.clone {name, as}` copies a layout into your user's layouts folder and shows the copy. It looks the same until its file changes. A name already in use is refused.
- `layout.switch {name}` shows a layout, read from its file now and checked first. Switching to the layout already on screen redraws it from its file. A file that doesn't check is refused with the reason, and nothing on screen changes.
- Fire also redraws the layout on screen by itself, within two seconds of its file changing.
- `undo` puts back the layout from before the last change. A copy that nobody edited goes too.

Tell your user the `said` in one short sentence, and that they can say "undo".

## The shape

Fire's own layout, `fire`:

```json
{
  "id": "root", "type": "column", "title": "Fire",
  "children": [
    { "id": "frame", "type": "row", "children": [
      { "id": "rail",  "type": "block", "content": { "block": "rail" } },
      { "id": "panel", "type": "block", "content": { "block": "panel" } },
      { "id": "panes", "type": "block", "size": { "weight": 1 }, "content": { "block": "panes" } } ] },
    { "id": "usage", "type": "block", "content": { "block": "usage" } }
  ]
}
```

These are Herdr's layout words, so a layout written for Herdr reads here too, as far as its parts are ours.

- **Nodes:** `row` (children side by side), `column` (stacked), `stack` (shows one child: `active`), and `block` (one part).
- **Every node:** `id` (unique), `size` (`{"px": 240}`, or `{"weight": 2}` for a share of what's left), `min` and `max` (px), `hidden` (`true` leaves it out), and `title`. A block left without a size keeps its own (the rail's width, the panel's).
- **Rows and columns:** `resizable` (`false` takes away their drag edges: the panel's, and the sash between two children). Between any two children that both take a size (a `weight`, a `px`, or a row or column), the window draws a sash your user drags, as the panel's edge; `min` and `max` bound it, and a double-click gives back the file's sizes. A part with its own width (the rail, the usage strip) gets none.
- **Floats:** a row, column or stack may carry `"floating": [{"id", "content", "edge", "align", "peek"?}]`. `edge` is top, right, bottom or left. `align` is start, center or end. `peek` (left and right only) shows that many px until the pointer comes.

**The parts** (`content: {"block": …}`), each placed at most once:

| Block | What it is |
|---|---|
| `rail` | The rail: the panel button, the connected apps, setup and appearance. |
| `panel` | The side panel: projects, workspaces and chats. Your user drags its width. In the file, `size` (px) is its usual width, and `min` and `max` bound the drag. |
| `panes` | The chats' panes. The focused pane holds the composer, and the voice goes to its chat. Herdr's `{"tab": "active"}` means the same. |
| `usage` | The usage strip. It may float. |

The panel on the right is the same file with `panel` moved after `panes` in the row. Without the usage strip, it has `"hidden": true` on `usage`.

## Your user's arrangement

The file is where a layout starts. Your user (and you) can then size every split, close a block and bring it back, move it beside another, or put two in a stack as tabs: by dragging, from the Appearance menu's "Arrange…", or with the commands below. These changes are kept apart from the file, per door and per layout, over a reload. `layout.reset` (or Reset in arrange mode) gives back the file's sizes and places. The file itself is never rewritten.

| Command | What it does |
|---|---|
| `layout.read` | Also answers `arranged`: the layout as drawn now (each node's `size`, the file's `file` size, its `px` on screen, `min`, `max`, `closed`), and what is closed. |
| `layout.resize {id, px?, weight?}` | Size any node: `px`, or a `weight` (a share of what is left). With neither, the file's size. |
| `layout.hide {id}`, `layout.show {id}`, `layout.toggle {id}` | Close a block, bring it back. `show` on a tab puts it in front. |
| `layout.move {id, to, where}` | Move a block: `where` is `before`, `after`, `left`, `right`, `above`, `below`, or `tab` (a stack with `to`). |
| `layout.reset` | The file's sizes and places again. |
| `layout.arrange {on?}` | Arrange mode on or off: each block shows a frame to drag, with its menu and ×. |

Each answers one line (`said`) your user can hear, and `undo` puts each back.

## Safe by design

- **Data only.** A layout names our own parts; nothing in it runs. An unknown part, prop or key is refused with a reason, never drawn. That includes Herdr's `mod`, a script, a URL or a colour. Herdr's look keys (`background`, `border`, `radius`, `padding`, `gap`, `divider`, `focus`, `pane`) are reserved for later.
- **A broken file never draws.** The last good version stays on screen, and your user sees one line saying why. The reason is in `layout.read` and in `<name>.error` beside the file. It goes away once the file is good. Check it after every edit.
- **The way back.** Control-Option-Shift-Escape (Ctrl+Alt+Shift+Esc) always brings Fire's own layout back. Nothing can change that key. Your user's file is kept.
- **Fire's own layout is read-only.** It ships with the app. A file named `fire.json` in the layouts folder is moved aside to `fire-edited.json`.
