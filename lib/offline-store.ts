import type { Account } from "./offline.ts";
import { isAccount, isId } from "./validation.mjs";

const DB_NAME = "vmeste-offline-v1";
const STORE = "state";
const accountKey = (id: string) => "account:" + id;
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("offlineStorage"));
  });
}
async function get<T>(key: string): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const request = tx.objectStore(STORE).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close(); tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
export async function readAccount(id: string): Promise<Account | undefined> {
  const value = await get<unknown>(accountKey(id));
  if (value === undefined) return undefined;
  if (!isAccount(value,id)) throw new Error("offlineStorage");
  return value;
}
export async function activeId(): Promise<string | undefined> {
  const id = await get<unknown>("active");
  if (id !== undefined && !isId(id)) throw new Error("offlineStorage");
  return id;
}
export async function readActive() { const id = await activeId(); return id ? readAccount(id) : undefined; }
export async function changeAccount(id: string, change: (current: Account | undefined) => Account | undefined, activate = false, requireActive = false): Promise<Account | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite"), store = tx.objectStore(STORE);
    let result: Account | undefined;
    const apply = () => {
    const request = store.get(accountKey(id));
    request.onsuccess = () => {
      try {
        if (request.result !== undefined && !isAccount(request.result,id)) throw new Error("offlineStorage");
        result = change(request.result);
        if (result && !isAccount(result,id)) throw new Error("offlineStorage");
        if (result) store.put(result, accountKey(id)); else store.delete(accountKey(id));
        if (activate && result) store.put(id, "active");
        else if (!result) {
          const existing = store.get("active");
          existing.onsuccess = () => { if (existing.result === id) store.delete("active"); };
        }
      } catch (error) { tx.abort(); reject(error); }
    };
    };
    if (requireActive) {
      const active = store.get("active");
      active.onsuccess = () => { if (active.result === id) apply(); else { tx.abort(); reject(new Error("offlineExpired")); } };
    } else apply();
    tx.oncomplete = () => { db.close(); resolve(result); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error("offlineStorage")); };
    tx.onerror = () => reject(tx.error);
  });
}
export async function lockActive() {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite"); tx.objectStore(STORE).delete("active");
    tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
