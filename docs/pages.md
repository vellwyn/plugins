# Full pages

A plugin can draw a whole page: a board, a drawing tool, a list. This page is about **documents**. The calls and
limits are in [reference.md](reference.md).

## Documents

A document is a page in the note tree whose content your plugin draws. Start from a working one:

```sh
bun run new list --document
bun run preview list
```

The manifest names the types, and needs `apiVersion` 2 and the `documents` permission:

```json
{
  "id": "example.list",
  "name": "List",
  "version": "1.0.0",
  "apiVersion": 2,
  "permissions": ["documents"],
  "documents": [{ "type": "list", "name": "List" }]
}
```

The app gives your frame the whole page below its top bar, so `ui.resize` does nothing here. A library that fills its
parent needs `html`, `body` and your root element at `height: 100%`. People who may only read
the page get `vellwyn.readOnly`; listen to `onReadOnly`, because it can change while the page is open.

## The bar of pinned tabs

People can pin pages. Their tabs sit in a bar at the bottom left, over the page. There are two ways to deal with it:

- **Do nothing.** While tabs are pinned the app ends your frame above the bar, so nothing of yours is covered. An empty
  strip shows beside the tabs. This suits lists, forms and text.
- **Use the full height.** Set `"fullHeight": true` in the manifest. Your frame then always reaches the bottom of the
  page and runs behind the bar, and you move your own controls. This suits drawing tools, maps and boards.

With `fullHeight`, `vellwyn.bottomInset` is the height of the bar in pixels, and 0 while nothing is pinned. It changes
while the page is open. Lift what sits at the bottom, and give a scrolling page that much space at its end:

```ts
const root = document.documentElement;
const lift = () => root.style.setProperty('--bottom-inset', `${vellwyn.bottomInset}px`);
lift();
vellwyn.onBottomInset(lift);
```

```css
.toolbar {
  position: fixed;
  bottom: calc(12px + var(--bottom-inset, 0px));
}
.list {
  padding-bottom: var(--bottom-inset, 0px);
}
```

The frame hides what doesn't fit. A page that can grow long scrolls once you add
`html, body { height: auto; overflow: visible; }`.

"Pinned tabs" in `bun run preview` shows the bar. The setting counts for all documents and menu pages of the plugin.

## Split the data into records

A document's content is a set of records: a key and any JSON value. Two people who change **different records** both
keep their change. Two who change the same record: one wins, the whole record. So give every item its own record.

```ts
const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16)).join('');

vellwyn.document
  .update({ set: { [`item:${id}`]: { text: 'Milk', done: false } }, delete: ['item:old'] })
  .catch(console.error);
```

Don't number items with a counter: two devices would hand out the same number. Don't keep the whole list in one
record: every change would overwrite everyone else's.

`vellwyn.document.records` is what the document held when it opened. Later changes by others arrive in `onChange`; your
own writes are not sent back to you.

```ts
const items = new Map<string, unknown>(Object.entries(vellwyn.document.records));

vellwyn.document.onChange(({ set, delete: gone }) => {
  for (const [key, value] of Object.entries(set)) items.set(key, value);
  for (const key of gone) items.delete(key);
  // Draw again here, without replacing what the person is typing in.
});
```

Changes arrive while someone types. Update only what changed on screen; rebuilding the whole page moves the caret and
loses the text that isn't saved yet.

## Save when an edit ends

Save when a drag is dropped, a field is left or typing pauses, not on every pointer move or key. Every change to a
document is kept in its history, and the history has a limit (6 MB).

```ts
let timer: ReturnType<typeof setTimeout> | undefined;

const field = document.body.appendChild(document.createElement('input'));
const save = () => {
  clearTimeout(timer);
  vellwyn.document.update({ set: { title: field.value } }).catch(console.error);
};
field.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(save, 1000);
});
field.addEventListener('change', save);
```

The app merges writes made within 250 ms. After a write of more than 100 records (an import, a paste of a whole
drawing) it waits 2 seconds, and such writes are slow and large: add what the person asked for, not a whole library.
An `update` is all or nothing: if one record is over a limit, none is saved.

## Older versions of your data

A page made with version 1.0 of your plugin is opened by version 1.1. Read every record as something unknown, give
missing fields a default and leave records you don't understand alone. Don't rewrite every record when a page opens.

```ts
function readItem(value: unknown): { text: string; done: boolean } | null {
  const item = value as { text?: unknown; done?: unknown } | null;
  if (typeof item?.text !== 'string') return null;
  return { text: item.text, done: item.done === true };
}

const read = Object.values(vellwyn.document.records).map(readItem);
document.body.textContent = `${read.filter((item) => item !== null).length} items`;
```

## The preview: text and picture

Set it whenever the content changes. Search finds the text, lists show the picture, and people without your plugin see
both. `bun run check` warns when a plugin with documents never sets it.

```ts
vellwyn.document
  .setPreview({
    text: 'Milk\nBread',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60"><text x="10" y="30">Milk</text></svg>',
  })
  .catch(console.error);
```

The app saves it at most once every 30 seconds. The picture is at most 100 KB: a drawing of a few hundred shapes is
already more, so draw a simpler one (boxes without fine detail, only the first lines of a text) instead of the whole
page. Escape `&`, `<` and `>` in text you put into the SVG. Pick colors that read on light and dark.

The app refuses a whole preview whose picture holds scripts, style sheets, embedded fonts, links or pictures, so build a
flat one from shapes and text yourself: what a library exports as SVG usually has some of these.

## Images and files

Images are not records. Put them with `files.put` (permission `files`) and keep the reference it returns:

```ts
async function keep(file: Blob): Promise<void> {
  const ref = await vellwyn.files.put(new Uint8Array(await file.arrayBuffer()), file.type);
  await vellwyn.document.update({ set: { picture: ref } });
}

const input = document.body.appendChild(document.createElement('input'));
input.type = 'file';
input.accept = 'image/*';
input.addEventListener('change', () => {
  const file = input.files?.[0];
  if (file) keep(file).catch(console.error);
});
```

`files.get(ref)` answers `{ bytes, type }`, or `null` when this device doesn't have the file yet. Show it with
`URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }))`.

## Large libraries and fonts

The bundle may be 6 MB with `apiVersion` 2, and it is one classic script: no lazy chunks, no other files, and no worker,
`eval` or WebAssembly. Import only what you use. A library often pulls in parts you never show (other languages, an
extra importer). Put a `build.json` beside your `manifest.json` to leave them out: each entry is a regular expression,
and a module whose import path matches it becomes empty.

```json
{ "leaveOut": ["^some-diagram-importer$", "/locales/(?!en-)[a-z]+-[A-Z0-9]{8}\\.js$"] }
```

Try the features around what you left out: the library must cope with an empty module there.

- **Style sheets:** import them as text and add them yourself:
  `import css from 'library/index.css' with { type: 'text' }`, then put it in a `<style>` element.
- **Fonts:** put them in the bundle as `data:` URLs and wait for them before the first drawing, or text is measured in
  the wrong font. A [Bun macro](https://bun.com/docs/bundler/macros) can read the files while building. Return one
  string (`JSON.stringify`) from it: an object returned by a macro is copied to every place that reads it. A library
  that loads fonts from its own address needs `FontFace` wrapped to point at your copies.
- **Licenses:** a comment is removed when the bundle is minified. Keep the license text in a string your code holds on
  to, for example `Object.assign(globalThis, { __licenses__: text })`. It must name every package and font you bundle,
  the ones your library brings along too.
- **`import.meta`** can't be used in a classic script; the build replaces `import.meta.url` and `import.meta.env`.

```ts
const font = new FontFace('Hand', 'url(data:font/woff2;base64,d09GMgABAAAAAA)');
document.fonts.add(font);
font
  .load()
  .catch(() => {})
  .then(() => {
    document.body.textContent = 'Ready';
  });
```

## Saving a file

`vellwyn.ui.saveFile(name, bytes, type)` hands the person a file. It needs their click, and takes one file every 2
seconds; show what it rejects with. The plugin's own format works when your document type names it as `extension`:
pass that ending as `type`. A library's own "Save" and "Export" commands don't work in the sandbox: replace them.

## Keys and the clipboard

- `Esc` and every other key is yours, except the app's own shortcuts for quick search, the sidebar, back and forward
  and the pinned tabs (the person can change them). `F6` leaves your page for the app's top bar.
- Copy and paste with the keyboard (the `copy` and `paste` events) works. A "Paste" item in your own menu does nothing
  in some browsers, and a "Copy" button doesn't work in all of them: plugins get no extra clipboard rights. Say which
  keys to press instead.

## Menu pages

A menu page is an item of the sidebar (and a tile on the phone's Home) that opens a full page of your plugin.

```sh
bun run new habits --page --name "Habits"
```

```json
"apiVersion": 2,
"permissions": ["documents", "pages"],
"documents": [{ "type": "habits", "name": "Habits" }],
"pages": [{ "id": "habits", "name": "Habits", "document": "habits" }]
```

A plugin has 1 to 3 pages. Each has an `id`, a `name` (the sidebar label) and, optionally, an `icon` and a
`document`. People can reorder and hide the items in Settings.

- **With `document`** the page shows one shared document of that type: everyone in the workspace sees the same data,
  through `vellwyn.document` as in any document. The app makes it on first use as a normal page in the Inbox. A person
  who can't edit, opening it first, is asked to have an editor open it.
- **Without `document`** there is no `vellwyn.document` and no database reading. Keep device settings in
  `vellwyn.storage`, and use `vellwyn.documents` to list, make and open the plugin's own documents.

`vellwyn.view` is `'page'`, and `vellwyn.blockType` is the document type, or the page's `id` without one. There is no
`ui.resize`: the page fills the space. Don't take the focus when your page loads.

## The plugin's own documents

With the `documents` permission, every view has `vellwyn.documents`:

```ts
const mine = await vellwyn.documents.list(); // [{ id, type, title, updatedAt }]
if (mine[0]) await vellwyn.documents.open(mine[0].id); // needs a click
await vellwyn.documents.create('habits', 'June'); // needs a click; answers the new id
```

It shows your plugin's own documents only: never other pages, nothing in the trash, nothing encrypted. `create` takes
one every 2 seconds and 20 an hour, a title of up to 200 characters, and is refused to people who can't edit.
