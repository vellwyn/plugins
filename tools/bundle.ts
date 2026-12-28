/** The one bundling both `build` and `check` use. The published plugins are built exactly like this. */
import { maxBundleBytes } from '../sandbox/manifest';
import { buildCode } from './build-code';

/** Why the app would refuse a bundle of this size, or null. */
export function tooLarge(bytes: number, apiVersion: number): string | null {
  const max = maxBundleBytes(apiVersion);
  if (bytes <= max) return null;
  return `The bundle is ${bytes} bytes; with "apiVersion" ${apiVersion} the app takes at most ${max} (${max / 1024 / 1024} MB).`;
}

export const bundle = buildCode;
