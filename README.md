# Vellwyn plugins

A plugin adds blocks to pages in [Vellwyn](https://vellwyn.com), a note app, whole pages of its own, or components on
a canvas. It is two files: `manifest.json` (what it is and what it asks for) and `bundle.js` (one script, at most 1 MB, or 6 MB with
`apiVersion` 2 or 3) that runs in a sandboxed frame.

**Plugins work in the browser and in the desktop apps, on Vellwyn Cloud, on self-hosted servers and without a server.
Self-hosted servers, and apps without a server, need a version newer than 0.17.0.**

**A plugin you load yourself runs only on your own device. To offer it to everyone, [send it as a pull
request](#publish-your-plugin): we review it before it can go into the store.**

These plugins and the files in this repository are MIT licensed. That license covers this repository only, not Vellwyn
itself.

| Folder               | Plugin      | What it does                                                                     |
| -------------------- | ----------- | -------------------------------------------------------------------------------- |
| `plugins/github/`    | GitHub card | Live cards for GitHub issues, pull requests and repositories                     |
| `plugins/timer/`     | Timer       | A countdown on a canvas                                                          |
| `plugins/chart/`     | Chart       | A bar, line or donut chart, or one number, from a database. Ships inside the app |
| `plugins/countdown/` | Countdown   | Counts the days to a date. Ships inside the app                                  |

Every plugin has its own folder in `plugins/`; the commands take the folder's name.

The manifest, permissions, limits and the `vellwyn` object are in [docs/reference.md](docs/reference.md); how to make
a plugin draw a whole page is in [docs/pages.md](docs/pages.md), and canvas components are in
[docs/canvas.md](docs/canvas.md).

## Make one with an AI agent

Paste this into your coding agent and finish the sentence:

```
Clone https://github.com/vellwyn/plugins, read AGENTS.md, and make a plugin that ...
```

## Make one by hand

You need [Bun](https://bun.sh) 1.4.4.

```sh
bun install
bun run new hello        # a small working block in plugins/hello/
bun run new list --document   # a full page: a shared list
bun run new habits --page     # a sidebar item with a shared page
bun run new tally --canvas    # a component on a canvas
bun run preview hello    # try it on a local page, in the app's sandbox
bun run check hello      # everything the app would refuse, with how to fix it
bun run build hello      # dist/hello/manifest.json and dist/hello/bundle.js
```

`preview` prints a local address. The page has the plugin with switches for dark, read-only and narrow, undo, sample
databases, the saved data and a log of requests. It never needs a real key (see
[Trying keys and writes](docs/reference.md#trying-keys-and-writes)). With `--shot` it saves pictures instead, using an installed Chrome,
Chromium or Edge (`CHROME_PATH` points to another one). It can't show other members or the page around the block.

## Load it in Vellwyn

Open Settings > Plugins, and under "Developer mode" choose both `manifest.json` and `bundle.js`. Developer mode exists
only:

- in a workspace that isn't synced to a server, in the desktop app or on a self-hosted server, or
- in a synced workspace on a self-hosted server started with `PLUGIN_DEV_MODE=on`.

It is not in the web app at app.vellwyn.com, and never in a synced Vellwyn Cloud workspace. A local-only
workspace in the desktop app has it also while you are connected to Vellwyn Cloud; that needs the newest desktop app. The plugin stays on that
device: other members see only the fallback. After a change, build again and choose the files again. The app refuses an
id that starts with `vellwyn.` or that is already installed, so give a changed copy of a plugin from here its own `id`.

Only load code you trust.

## Check a published build

The plugins in the app's directory are signed, and the index lists the sha256 of every bundle:
<https://artifacts.vellwyn.com/plugins/index.json> (its `payload` field is base64url-encoded JSON). To check that a
published bundle comes from this source, use Bun 1.4.4 and the source of that version:

```sh
bun --version            # 1.4.4
bun install
bun run build github
```

The printed `sha256` must match the one in the index. For GitHub card 1.1.0 it starts with `f20d357`. Another Bun
version can produce different bytes. The same goes for a large library with its own dependencies:
those are not pinned here, so its bytes can differ a little.

## Publish your plugin

Send your plugin as a pull request to this repository. You keep the credit: `author` in the manifest is your name.

1. **Fork** this repository, clone your fork and make a branch.
2. **Make the plugin** in its own folder, `plugins/<name>/`, as above. In `manifest.json`, start the `id` with your
   GitHub name, such as `yourname.habits`. It can't change later. Ids starting with `vellwyn.` are ours.
3. **Test it:** `bun test`, `bun run typecheck` and `bun run check <name>` pass, and you looked at the pictures of
   `bun run preview <name> --shot`.
4. **Add the store page** (optional) in `plugins/<name>/listing/`, described below.
5. **Open the pull request** to `main`, one plugin at a time. Say what the plugin does, why it needs each permission
   and network host, and how you tested it.

**What belongs in the pull request:** your folder in `plugins/`, and nothing else. If the plugin needs a package, also
its line in `devDependencies` in `package.json`, with an exact version, and the changed `bun.lock`. Leave out `dist/`.
A change to `sdk/`, `sandbox/` or `tools/` starts as an issue: they mirror the app.

**What we look at:** what the code does with people's notes, whether it asks only for the permissions and hosts it
needs, for a key whether its host belongs to the service and could echo it back, what each write does, readable source
(nothing minified or obfuscated), no passwords or keys, the licenses of what you bundle, and how
it looks in light, dark and narrow. We may ask for changes or say no.

**After the merge:** merging adds the source here; it doesn't publish the plugin. We build it from this source, sign it
and put it in the store as a separate step, so it can take a while. By sending a pull request you agree to publish your
code under the MIT license of this repository.

**An update** is a new pull request with a higher `version` in the manifest. Data people saved with the old version must
keep opening.

### The store page

`plugins/<name>/listing/listing.json`, with its pictures next to it:

```json
{
  "category": "writing",
  "about": "What it does, in a few sentences.\n- A line starting with a dash becomes a list item",
  "images": [
    { "light": "board-light.png", "dark": "board-dark.png", "alt": "A board with three habits" }
  ],
  "links": { "source": "https://github.com/vellwyn/plugins/tree/main/plugins/habits" },
  "notes": { "1.0.0": "First release." }
}
```

- `category` is `data`, `dates`, `developer`, `writing` or `other`.
- At most 6 pictures, PNG, with lowercase file names. `dark` is optional and has the same size as `light`. Each is at
  most 300 KB after we convert it to WebP.
- `links` can also have `website` and `issues`. All are `https` addresses.

## Issues

Bug reports and ideas are welcome as [issues](https://github.com/vellwyn/plugins/issues). For a large plugin, open one
before you start, so we can tell you early if it doesn't fit.
