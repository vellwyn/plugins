# Canvas components

A component is a part of your plugin that people put on a canvas: a timer, a counter, a small map. It is listed under
Components in the canvas toolbar, and people move and resize it like any other element.

Components need a recent version of Vellwyn. Older apps show that the plugin needs an update, and that includes the
blocks of a plugin that moves to `apiVersion` 3 to add a component.

## Start

```sh
bun run new tally --canvas     # a small counter in plugins/tally/, with a test
bun run preview tally          # try it on a dotted board
bun run check tally
bun run build tally
```

## Manifest

```json
{
  "apiVersion": 3,
  "canvas": [
    {
      "type": "tally",
      "name": "Tally",
      "keywords": ["count"],
      "defaultWidth": 220,
      "defaultHeight": 140,
      "minWidth": 140,
      "minHeight": 100
    }
  ]
}
```

| Field                           | Rule                                         |
| ------------------------------- | -------------------------------------------- |
| `canvas`                        | 1 to 20 entries, needs `apiVersion` 3        |
| `type`                          | as for blocks, each only once                |
| `name`, `keywords`              | as for blocks                                |
| `defaultWidth`, `defaultHeight` | whole numbers of pixels from 40 to 2000      |
| `minWidth`, `minHeight`         | optional (40), never over the default size   |
| `lockRatio`                     | optional (`false`): resizing keeps the shape |

## Code

A component uses the same calls as a block, so it reads `vellwyn.data`, saves with `vellwyn.block.setData` and listens
with `onData`, `onTheme` and `onReadOnly`. `vellwyn.view` is `'canvas'` and `vellwyn.blockType` is the component's
`type`. `mountCanvas(draw)` from `sdk/canvas.ts` sets the theme's CSS variables and redraws on a new theme, on
read-only and on a new size.

```ts
// In plugins/<name>/src/index.ts
import { mountCanvas } from '../../../sdk/canvas';

const draw = (root: HTMLElement) => {
  root.textContent = JSON.stringify(vellwyn.data);
};
const redraw = mountCanvas(draw);
vellwyn.onData(redraw);
```

- **Size.** The component is the size of its box; fill it (`height: 100%`). `ui.resize` does nothing. Test the minimum
  and a large size.
- **The board shows through.** The frame is see-through, so draw your own background (a card, for example). **Don't
  set `color-scheme`:** it turns the frame opaque. That is also why a component uses `mountCanvas`, not `mount`.
- **In use.** A component takes the pointer and the keyboard only after a double-click (or Enter, or Use). Escape, or
  a click outside, ends it. **Don't call `focus()` or use `autofocus`:** a component that takes the keyboard while it
  isn't in use is stopped.
- **Saving.** Save when something changes, not on a timer. While a component isn't in use, its writes are merged to at
  most one every 5 seconds. For a clock, save the end time once and work out what is left when you draw.
- **Read-only.** Viewers and locked canvases set `vellwyn.readOnly`: hide the controls.
- **Don't loop at the start.** A component that may have frozen the app waits for a click on that device.
- **Databases.** With the `database` permissions, `ui.pickDatabase` works while the component is in use.
- **Keys and writes** (see [reference.md](reference.md#writing)) also work only while the component is in use.

## The picture

Set a fallback with every save: `setData(data, { fallback: { text, svg } })`. The picture is what shows on a public
share link, in encrypted pages, in the Android app, in exports, when the plugin is missing or off, and while the
component can't run. Components run in the browser and in the Mac app; elsewhere the saved picture shows.

**What others can see:** a component's name, saved text and saved picture are public on share links and readable by
AI agents. Its `data` is not. Put nothing in the text or picture that the canvas shouldn't show.

## Preview

The preview puts the component on a dotted board in a box you can resize from its corner. **Use** lets it take clicks
and keys, as double-clicking does in the app. `--size 320x200` sets the box. `--shot` saves `light.png`, `dark.png`,
`small.png` (the minimum size), `large.png` (twice the default) and `read-only.png`; `--click` and `--type` act on the
component first.
