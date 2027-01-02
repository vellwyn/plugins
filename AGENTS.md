# Writing a Vellwyn plugin

Instructions for AI agents. A person asked you for a plugin; this repository is all you need.

## What a plugin is

A plugin adds to [Vellwyn](https://vellwyn.com), a note app: **blocks** inside pages, **documents**, which are
whole pages the plugin draws, **menu pages** in the sidebar, and **components** on a canvas. It is two files,
`manifest.json` and `bundle.js` (at most 1 MB, or 6 MB with `apiVersion` 2 or 3). The app runs the script in a sandboxed frame, and the script reaches the app only through the global
`vellwyn` object.

A plugin you make here runs only on the person's own device, loaded in Vellwyn's developer mode. To offer it to
everyone, they send it as a pull request ("Publish your plugin" in [README.md](README.md)). Developer mode exists in a workspace that isn't synced to a server (desktop app or
self-hosted server) and on self-hosted servers started with `PLUGIN_DEV_MODE=on`. It is not in the web app at
app.vellwyn.com or in a synced Vellwyn Cloud workspace. A local-only workspace in the desktop app has it also while
you are connected to Vellwyn Cloud; that needs the newest desktop app.

Read [docs/reference.md](docs/reference.md) for the manifest, permissions, limits and the `vellwyn` object, and for
documents and menu pages also [docs/pages.md](docs/pages.md), and for canvas components
[docs/canvas.md](docs/canvas.md).

## Steps

1. **Install** (needs [Bun](https://bun.sh) 1.4.4): `bun install`
2. **New:** `bun run new <folder> --name "My plugin"` writes a block (a counter) with a test to `plugins/<folder>/`;
   add `--document` for a full page (a shared list, one record per item), `--page` for the same as a sidebar item, or
   `--canvas` for a component on a canvas. Replace it. Every plugin has its own folder in `plugins/`; change nothing outside yours.
3. **Write.** Keep logic that needs no page in its own file (`src/logic.ts`) and test it. `src/index.ts` draws the
   plugin with the helpers in `sdk/ui.ts` (`el`, `mount`). Look at `countdown/`, `github/` and `chart/` in
   `plugins/` for examples.

4. **Look at it:** `bun run preview <folder> --shot` runs the plugin in the app's sandbox, with the app's limits, in an
   installed Chrome, Chromium or Edge (no window). It saves `light.png`, `dark.png`, `narrow.png` and `read-only.png`
   in `dist/<folder>/preview/` (a canvas component: `light`, `dark`, `small`, `large` and `read-only`). **Open the pictures and look at them**: it exiting well doesn't mean the block looks
   right. Fix what you see and take them again.
   - A new block is empty. Take a filled state too, and look at it:
     `--data '{"count": 3}'` (or `--data @file.json`) starts with saved data; `--click "Save"` and
     `--type "Title=Launch"` act first, by the name a screen reader would say, in the order given.
   - For a document, `--data` is the records: `--data '{"item:a":{"text":"Milk","done":false,"at":1}}'`. In the
     browser, "Second window" shows what a change does to another window.
   - `--database sample` (12 rows, varied property types) or `--database empty` says what the database picker returns. Its due dates
     are around today: some overdue, some this week, some later.
     `--block <type>` picks a block type, `--json` gives the result as data.
   - Errors thrown by the plugin make it exit with 1. A refused request is printed as a warning: check it is meant.
   - No browser found: set `CHROME_PATH`, or run `bun run preview <folder>` and ask the person to open the address.
     That page has the same controls by hand, plus undo, reset and a button that changes a database row, and reloads
     when you save a file.
   - It can't show other members, how the app looks around the block, or what people without the plugin really get.
5. **Check:** `bun run check <folder>` (`--json` for data). Fix every error, then read every warning.
6. **Build and hand over:** `bun run build <folder>` writes `dist/<folder>/manifest.json` and `bundle.js`.

## Rules of the sandbox that surprise people

- No `fetch`, WebSockets or other network access. Only `vellwyn.net.fetch`: `https` to hosts listed in the manifest,
  without redirects or cookies. `GET`, and with `apiVersion` 4 and `network:write` also `POST`, `PUT`, `PATCH` and
  `DELETE`. The host must allow cross-origin requests.
- Nothing loads from a URL: no remote scripts, styles, fonts or images. Images and fonts must be `data:` or `blob:`.
- No `localStorage`, `sessionStorage`, `indexedDB` or cookies. Use `vellwyn.storage` (this device only) or
  `vellwyn.block.setData` (saved in the page).
- No `<form>` submit, `alert`, `confirm`, `prompt`, `window.open` or workers.
- `vellwyn.ui.openUrl` and `vellwyn.ui.pickDatabase` work only after a click in the block.
- `vellwyn.data` doesn't change after your own `setData`. Keep your state, and listen to `onData` for other changes.
- Every request returns a promise that can reject. Handle it.
- The block is as tall as the last `vellwyn.ui.resize` said. `mount` sends it on each redraw, so redraw when the width
  changes too (`bun run new` shows how), or a narrow block cuts off its last lines.

## Rules for documents

- One record per item, with a random id. Never the whole content in one record.
- Merge `document.onChange` into what is on screen; never rebuild the field a person is typing in.
- Save when an edit ends (drop, leaving a field, a pause), not on every key or pointer move.
- Read every record as unknown, so older data keeps opening.
- Set a preview (text and a small SVG, under 100 KB) whenever content changes.
- When `readOnly` is true, offer no editing. Load fonts before the first drawing.
- Pinned tabs of the app sit over the bottom left of a page. By default the frame ends above them. A canvas or map sets
  `"fullHeight": true` in the manifest and lifts its bottom controls by `vellwyn.bottomInset` (`onBottomInset`).
- Images go through `files.put`; downloads through `ui.saveFile`, after a click.

## Rules for canvas components

- Use `mountCanvas` from `sdk/canvas.ts`, not `mount`, and don't set `color-scheme`: the board must show through.
- Don't call `focus()` or use `autofocus`. Fill the box; `ui.resize` does nothing.
- Set a fallback with every save. The name, saved text and picture are public on share links and readable by AI
  agents; `data` is not.
- Components run in the browser and the Mac app; elsewhere the saved picture shows.

## Settings, keys and writing

With `"apiVersion": 4` a plugin can keep settings (`vellwyn.settings`), use a key the person gave the app
(`vellwyn.secrets`) and change things at a service (`network:write`). Read "Settings", "Keys" and "Writing" in
[docs/reference.md](docs/reference.md) first. The rules:

- Never ask for a key in a field of your own. Declare it in `secrets` and call `vellwyn.secrets.request`.
- No keys or page content in settings.
- Don't cache or save what came with a key, not in `storage`, block data or the fallback.
- Send a write only from a person's action. After `UNCONFIRMED`, say the change may have gone through; never resend by
  yourself.
- Keys don't work everywhere (`'unavailable'`): keep the plugin useful without one.
- Try it with the preview's pretend key and `--answers`. Never ask the person for a real key to test with.

## Design

- Use the theme's colors through the CSS variables `mount` sets (`var(--foreground)`, `var(--card)`,
  `var(--border)`, `var(--primary)`, `var(--muted-foreground)`). No fixed colors: the app has light and dark.
- Blocks sit in a page column and can be narrow; pages open on phones too. Let content wrap; never require a wide
  screen.
- Show clear states: empty (what to do first), loading, error (with a way to try again) and read-only (no editing
  controls).
- Ask for the fewest permissions and hosts. People see them before loading the plugin.
- Every control works with the keyboard and has a label (`<label>` or `aria-label`). Enter submits a text field;
  ignore Enter while `event.isComposing`.
- No passwords, tokens or keys in the code: everyone who installs the plugin can read it.
- Set a fallback (`text`, optionally an SVG) whenever you save data. People without the plugin see it.
  `vellwyn.palette` has colors that read on light and dark.

## Common mistakes

| Mistake                                        | Fix                                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| `fetch(url)`                                   | `vellwyn.net.fetch(url)`, the `network` permission and the host in `network` |
| `"network": ["*.example.com"]` or a full URL   | Exact host names only, one per entry                                         |
| A password field for a token                   | `secrets` in the manifest and `vellwyn.secrets.request`                      |
| An id starting with `vellwyn.`                 | Those are reserved. Use `example.<name>` or your own                         |
| An extra field in the manifest                 | Unknown fields are refused                                                   |
| `<form>` with a submit button                  | A `type="button"` button and an Enter key handler                            |
| Editing controls while `vellwyn.readOnly`      | Hide them                                                                    |
| Reading `vellwyn.data` as if it had your shape | It can be `null` or anything. Check every field                              |

## Done when

- `bun run check <folder>` has no errors, and every warning left is one you can explain.
- The empty, filled, error and read-only states make sense.
- You took the pictures and looked at them: light, dark, narrow, read-only and a filled block.
- `bun run build <folder>` succeeds.

## Tell the person

- The two files: `dist/<folder>/manifest.json` and `dist/<folder>/bundle.js`.
- How to load them: Vellwyn > Settings > Plugins > Developer mode, choose both. After a change, build and choose
  again. Members of a shared workspace see only the fallback.
- What it accesses: each permission and host, in plain words.
- That it runs only on their device. If they want it in the store, they can send a pull request: follow "Publish your
  plugin" in [README.md](README.md).

## Limits on what you change

- Don't change `sdk/`, `sandbox/` or `tools/` to make a plugin pass. They mirror the app: the app would still refuse.
- Don't push, publish or open an issue or pull request unless the person asks.
