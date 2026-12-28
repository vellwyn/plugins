/** Where the plugins of this repository are: one folder each in `plugins/`. */
export const PLUGINS = 'plugins';

/** A plugin's folder name from what was typed: `my-plugin`, `plugins/my-plugin` or `./plugins/my-plugin/`. */
export function folderName(given: string | undefined): string | undefined {
  const name = given
    ?.replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .replace(/^plugins\//, '');
  return name && /^[a-z0-9-]+$/.test(name) ? name : undefined;
}

/** The plugin's folder as a path in this repository. */
export const pluginPath = (name: string): string => `${PLUGINS}/${name}`;
