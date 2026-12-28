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
| `apiVersion`  | yes      | `1`, or `2` for documents and menu pages                                                                            |
| `description` | no       | Up to 200 characters                                                                                                |
| `author`      | no       | Up to 100 characters                                                                                                |
| `icon`        | no       | An SVG string starting with `<svg`, up to 8 KB                                                                      |
| `permissions` | no       | Any of `database:pick`, `storage`, `network`, `documents`, `files`, `pages`                                         |
| `network`     | no       | Up to 20 host names the plugin may fetch from. Needs the `network` permission                                       |
| `blocks`      | no       | 1 to 20 blocks                                                                                                      |
| `documents`   | no       | 1 to 5 document types. Needs `apiVersion` 2 and the `documents` permission                                          |
| `pages`       | no       | 1 to 3 menu pages. Needs `apiVersion` 2 and the `pages` permission. See [pages.md](pages.md)                        |
| `fullHeight`  | no       | `true`: pages run behind the bar of pinned tabs. Needs `documents` or `pages`. See [pages.md](pages.md)             |

A plugin has at least one of `blocks`, `documents` and `pages`.

A block has `type` (lowercase letters, digits and hyphens, up to 40 characters), `name` (up to 60), `defaultHeight`
(40 to 1200 pixels) and, optionally, `keywords` (up to 20, each up to 40 characters).

A document type has `type` and `name` as above, optionally `keywords`, and optionally `extension`: up to 20 lowercase
letters and digits, the ending of the plugin's own files, which `ui.saveFile` may then write. Endings of programs,
scripts and web pages are refused. See [pages.md](pages.md).

A host in `network` is an exact public DNS name, such as `api.github.com`: no wildcard, port or IP address, and nothing
ending in `.local`, `.internal` or `.localhost`.

## Permissions

| Permission      | What it allows                                                                         |
| --------------- | -------------------------------------------------------------------------------------- |
| `database:pick` | `vellwyn.ui.pickDatabase()` and reading the databases the person picked for that block |
| `storage`       | `vellwyn.storage`: values kept on this device only                                     |
| `network`       | `vellwyn.net.fetch` to the hosts in `network`                                          |
| `documents`     | `vellwyn.document`: full pages whose content the plugin draws                          |
| `files`         | `vellwyn.files`: images kept with a document                                           |
| `pages`         | Menu pages: items of the sidebar that open a page of the plugin                        |

Everything else needs no permission.

## The sandbox and its limits

The frame has an opaque origin and a strict content security policy. The script can't call `fetch`, `XMLHttpRequest`
or WebSockets, load anything from the network, open a frame or a worker, submit a `<form>` or use WebRTC. Images and
fonts must be `data:` or `blob:` URLs. It can't see the app, its storage or other blocks. The app checks every request,
whatever the script sends.

A request that isn't allowed rejects with an error whose `code` is `PERMISSION_DENIED`, `READ_ONLY`, `TOO_LARGE`,
`RATE_LIMITED`, `TIMEOUT`, `BAD_REQUEST`, `UNSUPPORTED` or `NOT_SAVED` (the device could not keep a file).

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
| `net.fetch`                    | `GET` over `https`, no cookies, no redirects, 15 seconds, 2 MB, 60 a minute and 4 at a time |
| `document.update`              | A record: 256 KB of JSON, key up to 200 characters. 10,000 records, 4 MB together           |
| Document with its history      | 6 MB; the app warns from 5 MB                                                               |
| `document.setPreview`          | 20,000 characters of text and a 100 KB SVG that passes the app's checks                     |
| `files.put`, `files.get`       | PNG, JPEG, WebP, GIF or AVIF, 10 MB; `put` 60 a minute and 2 at a time                      |
| `ui.saveFile`                  | 20 MB, after a click in the plugin, one every 2 seconds                                     |
| Bundle                         | 1 MB with `apiVersion` 1, 6 MB with `apiVersion` 2                                          |
| Requests waiting for an answer | 64                                                                                          |

`net.fetch` sends only the `accept`, `accept-language`, `if-none-match` and `if-modified-since` headers. The app makes
the request, so in a browser the host must allow cross-origin requests.

## The `vellwyn` object

`sdk/sdk.ts` is its definition. In short:

- `apiVersion`, `view` (`'block'`, `'document'` or `'page'`), `data`, `readOnly`, `theme`, `locale`, `blockType` (in a document,
  its type; in a menu page, its document's type or else the page's id), `pluginId`, `granted`, `palette`, `bottomInset` (with
  `fullHeight`, the height of the bar of pinned tabs over the page, else 0)
- `onData`, `onTheme`, `onReadOnly`, `onBottomInset`
- `block.setData(data, { fallback })`, `block.setFallback(fallback)`
- `ui.resize`, `ui.toast`, `ui.openUrl`, `ui.leaveFocus`, `ui.pickDatabase`
- `database.query`, `database.watch`, `database.unwatch`, `database.onChange`, `database.onRevoked`
- `storage.get`, `storage.set`, `storage.delete`
- `net.fetch(url, { headers })`
- `document.records`, `document.update({ set, delete })`, `document.onChange`, `document.setPreview({ text, svg })`
- `documents.list()`, `documents.create(type, title)`, `documents.open(id)`: the plugin's own documents
- `files.put(bytes, type)`, `files.get(ref)`, `ui.saveFile(name, bytes, type)`

`block.setData`, `block.setFallback` and `ui.resize` work in a block only; the calls on `document` and `files` need the
permission. `ui.saveFile` takes `image/png`, `image/jpeg`, `image/svg+xml`, `application/pdf`, `application/json`,
`text/csv`, `text/plain` or `text/markdown`, or the document's `extension` as the type:

```ts
document.body.addEventListener('click', () => {
  const bytes = new TextEncoder().encode('Hello');
  vellwyn.ui.saveFile('notes', bytes, 'text/plain').catch(console.error);
});
```

The fallback is a text (and optionally an SVG) saved in the page. People who don't have your plugin see it, so set it
whenever you set data. When `readOnly` is true, don't offer editing.

## Trying a plugin: `bun run preview <folder>`

The preview runs the same host and frame as the app, so permissions, hosts, size limits and request rates refuse what
the app refuses, with the same error codes. Requests to the network are made by your browser. Saved data and device
storage stay in your browser for that page, per plugin, as long as the port is the same (`--port <n>`). Databases are
samples: they are not yours and nothing is written to them. A document gets the whole page with a top bar; "Second
window" shows the same document twice, and another tab is one more window. "Pinned tabs" shows the
app's bar over the bottom of the page. The preview doesn't keep a document's
history, so the 6 MB limit counts the records only. The server answers on `127.0.0.1` only.
