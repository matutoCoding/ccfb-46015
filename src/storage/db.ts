/**
 * IndexedDB 持久化：作品、评分、字帖（导入条目）、参数分享包。
 * 全部写入走结构化克隆；读取按索引排序。版本迁移集中在 openDB。
 */
const DB_NAME = 'shufa-studio';
const DB_VERSION = 1;

export const STORES = {
  works: 'works',
  scores: 'scores',
  copybooks: 'copybooks',
  presets: 'presets',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.works)) {
        const s = db.createObjectStore(STORES.works, { keyPath: 'id' });
        s.createIndex('byUpdatedAt', 'updatedAt');
        s.createIndex('byChar', 'charId');
      }
      if (!db.objectStoreNames.contains(STORES.scores)) {
        const s = db.createObjectStore(STORES.scores, { keyPath: 'id' });
        s.createIndex('byWork', 'workId');
        s.createIndex('byChar', 'charId');
        s.createIndex('byCreatedAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains(STORES.copybooks)) {
        const s = db.createObjectStore(STORES.copybooks, { keyPath: 'id' });
        s.createIndex('byScript', 'script');
      }
      if (!db.objectStoreNames.contains(STORES.presets)) {
        db.createObjectStore(STORES.presets, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function idbPut<T>(store: string, value: T): Promise<T> {
  await tx(store, 'readwrite', (s) => s.put(value as unknown as object));
  return value;
}

export async function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  return tx<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

export async function idbGetAll<T>(store: string): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export async function idbDelete(store: string, key: string): Promise<void> {
  await tx(store, 'readwrite', (s) => s.delete(key));
}

export async function idbGetAllByIndex<T>(store: string, index: string, value: IDBValidKey): Promise<T[]> {
  const db = await openDB();
  return new Promise<T[]>((resolve, reject) => {
    const t = db.transaction(store, 'readonly');
    const req = t.objectStore(store).index(index).getAll(value);
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}
