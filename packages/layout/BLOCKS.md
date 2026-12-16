# The building blocks

A window is data: a tree of nodes in a layout file (`src/schema.ts`). The page draws it over the door's own parts, by name (`src/render.tsx`). Nothing in a layout is code. An unknown name, key or value is refused with a plain reason and never run.

## Nodes

| Type | Holds | Keys of its own |
|---|---|---|
| `row` | children side by side | `resizable` (false: no sashes) |
| `column` | children one above the other | `resizable` |
| `stack` | children as tabs, one shown | `active` |
| `block` | one part: `{"content": {"block": <name>}}` | `content.props` |

Every node takes `id`, `title`, `size` (`{"px": n}` or `{"weight": n}`), `min`, `max` and `hidden`. The root's id is `root`.

A row, column or stack may carry `floating`, a list of blocks drawn over it:

- **At an edge:** `{"id", "content", "edge", "align", "peek"?}`, for a block whose spec says `floats: true`.
- **Free:** `{"id", "title"?, "content", "at": {"x", "y", "w", "h"}, "hidden"?}`. Its own place and size in px from the node's top left corner. The user drags it by its head and resizes it by its corner. Free floating exists only where the door turns it on (`allowFreeFloats(true)`); elsewhere a free float is refused with the reason.

Limits: 8 deep, 64 nodes, 16 children to a node, 4096 px.

## What a block declares

A block is one of the door's parts, registered by name before the first layout is checked (`registerBlocks`). Its spec (`BlockSpec`):

| Key | Says |
|---|---|
| `says` | What it is, for an agent; `layout.read` lists it |
| `line` | One line on what it is for, which the wireframe draws under its name (default: the first sentence of `says`) |
| `size` | Its size when the file gives none: `'own'` (the part sizes itself) or a size |
| `props` | Its props: an enum of strings, a number with a min and max, or a boolean |
| `floats` | Whether it may float at an edge |
| `free` | Whether it may float free (default: yes, where the door turns free floating on) |
| `built` | `false`: a candidate with no part yet. It is drawn as a box marked "not built" |

The door gives each built block a part: `render(slot)`, and optionally `own` (its own track), `track` (a track whatever the file says) and `sash` (its own edge). The shared blocks are `rail`, `panel`, `panes` and `usage`.

## How an agent arranges blocks

The file stays as it is. What the user and their agents change is the user's arrangement of the shown layout: a list of edits, kept per door and layout (`src/arrange.ts`, `src/store.ts`). Each command answers what it saw, and `undo` puts it back.

| Command | Does |
|---|---|
| `layout.read` | The layout, the blocks it can place, the arrangement now (each node's size, the free floats, the hidden blocks) |
| `layout.move {id, to, where}` | Moves a node `before`, `after`, `left`, `right`, `above` or `below` another, or into `tab`s with it |
| `layout.resize {id, px \| weight}` | Sizes a node |
| `layout.hide {id}`, `layout.show {id}` | Hides a block or a free float, and brings it back where it was |
| `layout.reset` | Back to the file's arrangement |
| `layout.arrange {on}` | Arrange mode: every block wears a frame to drag, a menu and a close button |
| `layout.switch {name}`, `layout.clone {name, as}` | Shows another layout, or copies one into a file of the user's own |

Where the door turns free arranging on, it also has:

| Command | Does |
|---|---|
| `layout.wireframe {on}` | Every block drawn as a flat box with its name and line, arranged as in arrange mode |
| `layout.float {id, x?, y?, w?, h?}` | Floats a block free, or moves or resizes a free float |
| `layout.dock {id, to, where}` | Puts a free float back beside a node, or into tabs with it |
| `layout.save {as?}` | Writes the arrangement as a layout file of the user's own (a shipped layout's: `<name>-mine`) and shows it |
| `layout.export {as?}` | Writes the arrangement to a file to read (default `<door>-export`); nothing on screen changes |

A saved or exported file has the same shape as a shipped layout, so an agent can read it, edit it and `layout.switch` to it.

## A widget from the blocks

A new widget is a block spec, a part, and its place in a layout. Until its part exists, the spec with `built: false` is enough: the window draws its box, and the user can place it, float it or hide it like any other block.
