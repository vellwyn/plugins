/** Runs while bundling: Excalidraw's fonts as data URLs, by file name. The frame can load no font from anywhere. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// JSON text, parsed once in the frame: Bun would otherwise copy an object result to each place that reads it.
export function fonts(): string {
  const root = join(dirname(Bun.resolveSync('@excalidraw/excalidraw', import.meta.dir)), 'fonts');
  const found: Record<string, string> = {};
  for (const family of readdirSync(root).sort()) {
    // Xiaolai, the Chinese hand-drawn font, is 12 MB: those characters use a system font.
    // Liberation Sans isn't in Excalidraw's font list, and this old version has no open font license.
    if (family === 'Xiaolai' || family === 'Liberation') continue;
    for (const file of readdirSync(join(root, family)).sort()) {
      found[file] =
        `data:font/woff2;base64,${readFileSync(join(root, family, file)).toString('base64')}`;
    }
  }
  return JSON.stringify(found);
}
