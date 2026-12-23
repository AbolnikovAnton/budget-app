import { timeoutSignal } from "./web-compat.mjs";
import { isAccount, isId, isFamiliesResponse, isAcknowledgement } from "./validation.mjs";
// Shared foreground/service-worker drain. Only persisted, account-bound operations are sent.
const DB_NAME = "vmeste-offline-v1", STORE = "state";
const key = id => "account:" + id;
function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("offlineStorage"));
  });
}
async function transact(fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite"), store = tx.objectStore(STORE);
    let value;
    const active = store.get("active");
    active.onsuccess = () => {
      if (active.result === undefined) return;
      if (!isId(active.result)) { tx.abort(); reject(new Error("offlineStorage")); return; }
      const account = store.get(key(active.result));
      account.onsuccess = () => {
        try {
          if (account.result !== undefined && !isAccount(account.result,active.result)) throw new Error("offlineStorage");
          value = fn(active.result, account.result, store);
        }
        catch (error) { tx.abort(); reject(error); }
      };
    };
    tx.oncomplete = () => { db.close(); resolve(value); }; tx.onabort = () => { db.close(); reject(tx.error || new Error("offlineStorage")); };
  });
}
export function classifySyncResponse(status) {
  if (status >= 200 && status < 300) return "sent";
  if (status === 401) return "auth";
  if (status === 408 || status === 429 || status >= 500) return "retry";
  return "blocked";
}
async function update(id, opId, status, error) {
  await transact((active, account, store) => {
    if (active !== id || !account || account.user.id !== id) return;
    account.queue = account.queue.map(op => op.id === opId && op.status === "pending" ? { ...op, status, ...(error ? { error } : {}) } : op);
    store.put(account, key(id));
  });
}
async function lock(id) { await transact((active, _account, store) => { if (active === id) store.delete("active"); }); }
async function drain(id) {
  try {
    const session = await fetch("/api/budget/families", { cache: "no-store", credentials: "same-origin", signal: timeoutSignal(15_000) });
    if (session.status === 401) { await lock(id); return "auth"; }
    if (!session.ok) return "retry";
    const verified = await session.json();
    if (!isFamiliesResponse(verified)) return "retry";
    if (verified.user.id !== id) { await lock(id); return "auth"; }
    for (let n = 0; n < 40; n++) {
      const operation = await transact((active, account) => {
        if (active !== id || !account || account.user.id !== id) return;
        const blocked = new Set(account.queue.filter(op => op.status === "blocked").map(op => op.familyId));
        return account.queue.find(op => op.userId === id && op.status === "pending" && !blocked.has(op.familyId));
      });
      if (!operation) return "ok";
      // The server also independently verifies the account, family, permissions, and revision.
      const response = await fetch("/api/budget/" + operation.path, {
        method: operation.method, credentials: "same-origin", cache: "no-store", signal: timeoutSignal(25_000),
        headers: { "Content-Type": "application/json", "X-Budget-Operation": operation.id, "X-Budget-User": id },
        body: JSON.stringify(operation.body)
      });
      const classification = classifySyncResponse(response.status);
      if (classification === "auth") { await lock(id); return "auth"; }
      if (classification === "retry") return "retry";
      let data;
      try { data = await response.json(); } catch { return "retry"; }
      if (classification === "sent" && !isAcknowledgement(data,operation.id)) return "retry";
      if (classification === "blocked" && (!data || typeof data.error !== "string" || data.error.length > 100)) return "retry";
      await update(id, operation.id, classification, classification === "blocked" ? (data.error || "conflict") : undefined);
    }
    return "retry";
  } catch { return "retry"; }
}
export async function runSync(expectedId) {
  let id;
  try { id = await transact((active, account) => account?.user?.id === active && account.queue.some(op => op.status === "pending") ? active : undefined); } catch { return "retry"; }
  if (!id || (expectedId && id !== expectedId)) return "ok";
  if (globalThis.navigator?.locks) return navigator.locks.request("vmeste-sync:" + id, { ifAvailable: true }, lock => lock ? drain(id) : "busy");
  return drain(id); // The transaction receipt is also a cross-tab idempotency guard.
}
