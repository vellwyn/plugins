/** What the preview keeps of documents and their files: IndexedDB in this page's browser. */

let opened: Promise<IDBDatabase> | null = null;

const open = () => {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('vellwyn-preview', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('kv');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opened;
};

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const request = work(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const get = <T>(key: string) =>
  run('readonly', (store) => store.get(key)) as Promise<T | undefined>;
export const put = (key: string, value: unknown) =>
  run('readwrite', (store) => store.put(value, key));
export const removePrefix = (prefix: string) =>
  run('readwrite', (store) => store.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
