export interface QueuedAction {
  id: string;
  path: string;
  method: 'POST' | 'PATCH';
  body: unknown;
  idempotencyKey: string;
  label: string;
  createdAt: string;
}

const DB_NAME = 'blanket-run-offline';
const STORE_NAME = 'actions';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB unavailable'));
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function enqueueOfflineAction(
  action: Omit<QueuedAction, 'id' | 'createdAt'>
): Promise<QueuedAction> {
  const item: QueuedAction = {
    ...action,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return item;
}

export async function listOfflineActions(): Promise<QueuedAction[]> {
  try {
    const db = await openDb();
    return await new Promise<QueuedAction[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const items = (req.result as QueuedAction[]) || [];
        items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function removeOfflineAction(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function flushOfflineQueue(
  executor: (item: QueuedAction) => Promise<void>
): Promise<{ synced: number; remaining: number }> {
  const items = await listOfflineActions();
  let synced = 0;
  for (const item of items) {
    try {
      await executor(item);
      await removeOfflineAction(item.id);
      synced += 1;
    } catch (err) {
      // Stop on network failure; discard on permanent 4xx conflict/validation error
      const status = (err as { statusCode?: number })?.statusCode;
      if (status && status >= 400 && status < 500) {
        await removeOfflineAction(item.id);
        continue;
      }
      break;
    }
  }
  const rest = await listOfflineActions();
  return { synced, remaining: rest.length };
}
