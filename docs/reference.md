# Plugin reference

`bun run check <folder>` checks a plugin against these rules. `sandbox/manifest.ts` is the manifest's definition and
`sdk/sdk.ts` that of the `vellwyn` object.

## Manifest

Unknown fields are refused.

| Field         | Required | Rule                                                                                                                |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`          | yes      | Lowercase words with dots, such as `example.hello`, up to 100 characters. Ids starting with `vellwyn.` are reserved |
| `name`        | yes      | 1 to 60 characters                                                                                                  |
| `version`     | yes      | `1.0.0` style, up to 32 characters                                                                                  |
| `apiVersion`  | yes      | `1`, `2` for documents and menu pages, `3` for `canvas`, or `4` for settings, keys and writing                      |
| `description` | no       | Up to 200 characters                                                                                                |
| `author`      | no       | Up to 100 characters                                                                                                |
| `icon`        | no       | An SVG string starting with `<svg`, up to 8 KB                                                                      |
| `permissions` | no       | See [Permissions](#permissions)                                                                                     |
| `network`     | no       | Up to 20 host names the plugin may fetch from. Needs the `network` permission                                       |
| `secrets`     | no       | 1 to 5 keys the person gives the app. Needs `apiVersion` 4 and the `secrets` permission. See [below](#keys)         |
| `blocks`      | no       | 1 to 20 blocks                                                                                                      |
| `documents`   | no       | 1 to 5 document types. Needs `apiVersion` 2 and the `documents` permission                                          |
| `pages`       | no       | 1 to 3 menu pages. Needs `apiVersion` 2 and the `pages` permission. See [pages.md](pages.md)                        |
| `canvas`      | no       | 1 to 20 canvas components. Needs `apiVersion` 3. See [canvas.md](canvas.md)                                         |
| `fullHeight`  | no       | `true`: pages run behind the bar of pinned tabs. Needs `documents` or `pages`. See [pages.md](pages.md)             |

A plugin has at least one of `blocks`, `documents`, `pages` and `canvas`.

A block has `type` (lowercase letters, digits and hyphens, up to 40 characters), `name` (up to 60), `defaultHeight`
(40 to 1200 pixels) and, optionally, `keywords` (up to 20, each up to 40 characters).

A document type has `type` and `name` as above, optionally `keywords`, and optionally `extension`: up to 20 lowercase
letters and digits, the ending of the plugin's own files, which `ui.saveFile` may then write. Endings of programs,
scripts and web pages are refused. See [pages.md](pages.md).

A host in `network` is an exact public DNS name, such as `api.github.com`: no wildcard, port or IP address, and nothing
ending in `.local`, `.internal` or `.localhost`.

## Permissions

| Permission           | What it allows                                                                         |
| -------------------- | -------------------------------------------------------------------------------------- |
| `database:pick`      | `vellwyn.ui.pickDatabase()` and reading the databases the person picked for that block |
| `storage`            | `vellwyn.storage`: values kept on this device only                                     |
| `network`            | `vellwyn.net.fetch` to the hosts in `network`                                          |
| `documents`          | `vellwyn.document`: full pages whose content the plugin draws                          |
| `files`              | `vellwyn.files`: images kept with a document                                           |
| `pages`              | Menu pages: items of the sidebar that open a page of the plugin                        |
| `settings:personal`  | Settings of each person, on all their devices                                          |
| `settings:workspace` | Settings everyone in the workspace shares                                              |
| `secrets`            | Using a key the person gave the app, which the plugin never reads                      |
| `network:write`      | `POST`, `PUT`, `PATCH` and `DELETE` to the hosts in `network`, which it needs          |

The last four need `apiVersion` 4.

Everything else needs no permission.

## The sandbox and its limits

The frame has an opaque origin and a strict content security policy. The script can't call `fetch`, `XMLHttpRequest`
or WebSockets, load anything from the network, open a frame or a worker, submit a `<form>` or use WebRTC. Images and
fonts must be `data:` or `blob:` URLs. It can't see the app, its storage or other blocks. The app checks every request,
whatever the script sends.

A request that isn't allowed rejects with an error whose `code` is `PERMISSION_DENIED`, `READ_ONLY`, `TOO_LARGE`,
`RATE_LIMITED`, `TIMEOUT`, `BAD_REQUEST`, `UNSUPPORTED`, `NOT_SAVED` (the device could not keep a file),
`SECRET_NEEDED`, `NEEDS_USE`, `WRITES_OFF` or `UNCONFIRMED` (see [Writing](#writing)).

| What                           | Limit                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| Block data (`block.setData`)   | JSON, 64 KB. Writes are merged, at most one every 250 ms                                    |
| Fallback text and picture      | 2,000 characters and a 32 KB SVG that passes the app's checks                               |
| Height (`ui.resize`)           | 40 to 1200 pixels                                                                           |
| `ui.toast`                     | 200 characters, one every 2 seconds                                                         |
| `ui.openUrl`                   | `https` links only, after the person clicked in the block, one a second                     |
| `ui.pickDatabase`              | After a click in the block. A block reads at most 10 databases                              |
| `database.query`               | 5,000 rows. Relation, rollup, formula and file values are `null`                            |
| `database.watch`               | Change events at most every 500 ms                                                          |
| `storage`                      | 1 MB per plugin, keys up to 200 characters                                                  |
| `net.fetch`                    | `https`, no cookies, no redirects, 15 seconds, answers to 2 MB, 60 a minute and 4 at a time |
| `net.fetch` body               | 1 MB, not with `GET`                                                                        |
| `settings`                     | 64 KB and 100 keys per plugin and scope, 60 writes a minute                                 |
| `document.update`              | A record: 256 KB of JSON, key up to 200 characters. 10,000 records, 4 MB together           |
| Document with its history      | 6 MB; the app warns from 5 MB                                                               |
| `document.setPreview`          | 20,000 characters of text and a 100 KB SVG that passes the app's checks                     |
| `files.put`, `files.get`       | PNG, JPEG, WebP, GIF or AVIF, 10 MB; `put` 60 a minute and 2 at a time                      |
| `ui.saveFile`                  | 20 MB, after a click in the plugin, one every 2 seconds                                     |
| Bundle                         | 1 MB with `apiVersion` 1, 6 MB with `apiVersion` 2 or 3                                     |
| Requests waiting for an answer | 64                                                                                          |

`net.fetch` sends only the `accept`, `accept-language`, `if-none-match` and `if-modified-since` headers, and with
`apiVersion` 4 also `content-type`. The app makes the request, so in a browser the host must allow cross-origin
requests, including the method and headers you send.

## The `vellwyn` object

`sdk/sdk.ts` is its definition. In short:

- `apiVersion`, `view` (`'block'`, `'document'`, `'page'` or `'canvas'`), `data`, `readOnly`, `theme`, `locale`, `blockType` (in a document,
  its type; in a menu page, its document's type or else the page's id), `pluginId`, `granted`, `palette`, `bottomInset` (with
  `fullHeight`, the height of the bar of pinned tabs over the page, else 0)
- `onData`, `onTheme`, `onReadOnly`, `onBottomInset`
- `block.setData(data, { fallback })`, `block.setFallback(fallback)`
- `ui.resize`, `ui.toast`, `ui.openUrl`, `ui.leaveFocus`, `ui.pickDatabase`
- `database.query`, `database.watch`, `database.unwatch`, `database.onChange`, `database.onRevoked`
- `storage.get`, `storage.set`, `storage.delete`
- `net.fetch(url, { method, headers, body, secret })`
- `settings.get(scope)`, `settings.set(scope, key, value)`, `settings.canSet(scope)`, `settings.onChange`
- `secrets.status(id)`, `secrets.request(id)`
- `document.records`, `document.update({ set, delete })`, `document.onChange`, `document.setPreview({ text, svg })`
- `documents.list()`, `documents.create(type, title)`, `documents.open(id)`: the plugin's own documents
- `files.put(bytes, type)`, `files.get(ref)`, `ui.saveFile(name, bytes, type)`

`block.setData` and `block.setFallback` work in a block and in a canvas component ([canvas.md](canvas.md)), `ui.resize`
in a block only; the calls on `document` and `files` need the
permission. `ui.saveFile` takes `image/png`, `image/jpeg`, `image/svg+xml`, `application/pdf`, `application/json`,
`text/csv`, `text/plain` or `text/markdown`, or the document's `extension` as the type:

```ts
document.body.addEventListener('click', () => {
  const bytes = new TextEncoder().encode('Hello');
  vellwyn.ui.saveFile('notes', bytes, 'text/plain').catch(console.error);
});
```

The fallback is a text (and optionally an SVG) saved in the page or on the canvas. People who don't have your plugin see it, so set it
whenever you set data. When `readOnly` is true, don't offer editing.

## Settings

Settings are small JSON values the app keeps for your plugin: `personal` ones follow a person to their devices,
`workspace` ones are shared by everyone in the workspace. Declare `settings:personal`, `settings:workspace` or both.

```ts
const button = document.body.appendChild(document.createElement('button'));
const draw = (scope: string, values: object) => {
  button.textContent = `${scope}: ${JSON.stringify(values)}`;
};

const shared = await vellwyn.settings.get('workspace'); // { project: 'web' }
if (await vellwyn.settings.canSet('workspace')) {
  button.onclick = () => vellwyn.settings.set('workspace', 'project', 'app'); // null deletes
}
vellwyn.settings.onChange(({ scope, values }) => draw(scope, values));
```

A key is 1 to 64 letters, digits, dots, `-` or `_`. Changing a workspace setting needs edit rights (`READ_ONLY`) and a
person who has used your plugin (`NEEDS_USE`). Never put keys, tokens or page content in settings: they are stored with
the workspace and, for `workspace`, everyone reads them.

## Keys

When a service needs a token, declare it. The app asks the person for it in its own dialog, keeps it on their device and
puts it into your requests. Your plugin never sees it.

```json
"network": ["api.example.com"],
"permissions": ["network", "secrets"],
"secrets": [
  {
    "id": "token",
    "name": "Access token",
    "host": "api.example.com",
    "header": "Authorization",
    "format": "Bearer {secret}",
    "help": "https://example.com/how-to-make-a-token"
  }
]
```

`host` is one of `network`: the key goes nowhere else. `format` holds `{secret}` once. `header` can't be one that a
browser drops or that you may set yourself.

```ts
const button = document.body.appendChild(document.createElement('button'));
button.onclick = async () => {
  if ((await vellwyn.secrets.request('token')) !== 'saved') return;
  const answer = await vellwyn.net.fetch('https://api.example.com/me', { secret: 'token' });
};
```

- `secrets.status(id)` is `'set'`, `'not-set'` or `'unavailable'` (keys are kept in the browser and the Mac app, not yet
  on Windows, Linux or phones, so handle `'unavailable'` and keep working without one).
- `secrets.request(id)` needs a click and resolves to `'saved'` or `'cancelled'`.
- A request with `secret` and no saved key rejects with `SECRET_NEEDED`.
- An answer that contains the key is withheld (`BAD_REQUEST`, or `UNCONFIRMED` for a write).
- Ask without the key first and use it only when the service refuses. **Don't cache or save what came with a key**
  (`storage`, block data, fallback text or picture): it may be private, and other people see the page.
- **Never ask for a key in a field of your own.**

## Writing

With `network:write`, `net.fetch` also takes `POST`, `PUT`, `PATCH` and `DELETE`. A write needs a person who has used
your plugin: in a block or page, the app covers it with **Click to use** until they click (a canvas component must be in
use). Start a write from their action, never on load.

```ts
const button = document.body.appendChild(document.createElement('button'));
const title = 'A new item';
const say = (text: string) => {
  button.textContent = text;
};
button.onclick = async () => {
  try {
    await vellwyn.net.fetch('https://api.example.com/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
      secret: 'token',
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'UNCONFIRMED')
      say('It may have been saved. Check before trying again.');
  }
};
```

- `NEEDS_USE`: nobody has clicked the plugin yet. `READ_ONLY`: the page can't be edited. `WRITES_OFF`: the person
  switched writing off; say so, don't retry.
- `UNCONFIRMED`: the request left and no answer came back (a timeout, a redirect, a lost connection). The change may
  have gone through. **Say so, and never send it again by yourself.**
- The app sends a write once. A `4xx` or `5xx` answer is a normal answer: check `status`.

## Trying a plugin: `bun run preview <folder>`

The preview runs the same host and frame as the app, so permissions, hosts, size limits and request rates refuse what
the app refuses, with the same error codes. Requests to the network are made by your browser. Saved data and device
storage stay in your browser for that page, per plugin, as long as the port is the same (`--port <n>`). Databases are
samples: they are not yours and nothing is written to them. A document gets the whole page with a top bar; "Second
window" shows the same document twice, and another tab is one more window. "Pinned tabs" shows the
app's bar over the bottom of the page. A canvas component sits on a dotted board in a box you can resize, with a
**Use** switch; `--size 320x200` sets the box. The preview doesn't keep a document's
history, so the 6 MB limit counts the records only. The server answers on `127.0.0.1` only.

### Trying keys and writes

The preview never asks for, reads or sends a real key, so don't type one. Its key dialog saves a pretend one, and settings
are kept in memory until you reload. Nothing that carries a key or changes something leaves your machine: it gets status
501, unless you say what the service would answer. Other unmatched `GET`s still go to the network.

```sh
bun run preview <folder> --shot --answers answers.json --click "Click to use" --click "Add a key" --click "Save a pretend key"
bun run preview <folder> --shot --deny-writes --click "Click to use" --click "Send"   # every write is WRITES_OFF
```

`--answers` is a JSON list. The first entry that matches the address, and if given the method and `withKey`, answers:

```json
[
  { "url": "https://api.example.com/me", "status": 401 },
  {
    "url": "https://api.example.com/me",
    "withKey": true,
    "status": 200,
    "headers": { "content-type": "application/json" },
    "body": "{\"name\":\"Sam\"}"
  }
]
```
