/**
 * A drawing as records: `el:<id>` for each element, `scene` for background and grid, `file:<id>` for each
 * picture. No Excalidraw import here: its merge function is passed in.
 */

export interface Element {
  id: string;
  type: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  index?: string | null;
  [key: string]: unknown;
}

export interface Scene {
  viewBackgroundColor: string;
  gridModeEnabled: boolean;
}

export interface FileRecord {
  ref: string;
  type: string;
}

export interface Changes {
  set: Record<string, unknown>;
  delete: string[];
}

export const RECORD_BYTES = 250_000;
const stamp = (element: Element): string => `${element.version}:${element.versionNonce}`;
const object = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export function asElement(value: unknown): Element | null {
  const found = object(value);
  return found && typeof found.id === 'string' && typeof found.type === 'string'
    ? (found as Element)
    : null;
}

export function asScene(value: unknown): Partial<Scene> {
  const found = object(value) ?? {};
  return {
    ...(typeof found.viewBackgroundColor === 'string'
      ? { viewBackgroundColor: found.viewBackgroundColor }
      : {}),
    ...(typeof found.gridModeEnabled === 'boolean'
      ? { gridModeEnabled: found.gridModeEnabled }
      : {}),
  };
}

export function asFile(value: unknown): FileRecord | null {
  const found = object(value);
  return found && typeof found.ref === 'string' && typeof found.type === 'string'
    ? { ref: found.ref, type: found.type }
    : null;
}

export function elementsOf(records: Record<string, unknown>): Element[] {
  const list: Element[] = [];
  for (const [key, value] of Object.entries(records)) {
    const element = key.startsWith('el:') ? asElement(value) : null;
    if (element) list.push(element);
  }
  return list.sort((a, b) =>
    (a.index ?? '') < (b.index ?? '') ? -1 : a.index === b.index ? 0 : 1,
  );
}

/** A stroke too long for one record keeps every second point until it fits. */
export function fitted(element: Element): Element {
  let fit = element;
  while (JSON.stringify(fit).length > RECORD_BYTES) {
    const points = fit.points;
    if (!Array.isArray(points) || points.length < 4) return fit;
    const keep = (_: unknown, i: number) => i % 2 === 0 || i === points.length - 1;
    fit = {
      ...fit,
      points: points.filter(keep),
      ...(Array.isArray(fit.pressures) ? { pressures: fit.pressures.filter(keep) } : {}),
    };
  }
  return fit;
}

/** What the document is known to hold, so only what changed is written. */
export class Saved {
  private elements = new Map<string, string>();
  private scene = '';

  constructor(elements: readonly Element[], scene: Scene) {
    for (const element of elements) this.elements.set(element.id, stamp(element));
    this.scene = JSON.stringify(scene);
  }

  /** The changes since the last call. `elements` is the whole scene, with or without deleted ones. */
  diff(elements: readonly Element[], scene: Scene): Changes {
    const changes: Changes = { set: {}, delete: [] };
    const present = new Set<string>();
    for (const element of elements) {
      if (element.isDeleted) continue;
      present.add(element.id);
      const next = stamp(element);
      if (this.elements.get(element.id) === next) continue;
      this.elements.set(element.id, next);
      changes.set[`el:${element.id}`] = fitted(element);
    }
    for (const id of this.elements.keys()) {
      if (present.has(id)) continue;
      this.elements.delete(id);
      changes.delete.push(`el:${id}`);
    }
    const json = JSON.stringify(scene);
    if (json !== this.scene) {
      this.scene = json;
      changes.set.scene = scene;
    }
    return changes;
  }

  /** A write that was refused is tried again with the next change. */
  forget(changes: Changes): void {
    for (const key of Object.keys(changes.set)) {
      if (key.startsWith('el:')) this.elements.set(key.slice(3), '');
      if (key === 'scene') this.scene = '';
    }
    for (const key of changes.delete) this.elements.set(key.slice(3), '');
  }

  /**
   * Others' changes, merged into the scene by `reconcile` (Excalidraw's own rule: the element being edited or
   * with the higher version wins). Where the local one wins, the next `diff` writes it back.
   */
  merge<T extends Element>(
    changes: Changes,
    local: readonly T[],
    reconcile: (local: T[], remote: T[]) => readonly T[],
  ): T[] {
    const remote: T[] = [];
    for (const [key, value] of Object.entries(changes.set)) {
      if (key === 'scene')
        this.scene = JSON.stringify({ ...JSON.parse(this.scene || '{}'), ...asScene(value) });
      const element = key.startsWith('el:') ? asElement(value) : null;
      if (!element) continue;
      this.elements.set(element.id, stamp(element));
      remote.push(element as T);
    }
    const gone = new Set<string>();
    for (const key of changes.delete) {
      if (!key.startsWith('el:')) continue;
      const id = key.slice(3);
      const mine = local.find((element) => element.id === id);
      // Kept when it has an edit nobody has seen yet: that edit is written back.
      if (mine && !mine.isDeleted && this.elements.get(id) === stamp(mine)) gone.add(id);
      this.elements.delete(id);
    }
    return [
      ...reconcile(
        local.filter((element) => !gone.has(element.id)),
        remote,
      ),
    ];
  }
}
