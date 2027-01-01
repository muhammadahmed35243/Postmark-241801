// IndexedDB: the last opened hearing and the durable annotation queue.
// Access and renewal tokens are never written here.
function database() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("postmark", 2);
    r.onupgradeneeded = () => {
      for (const [name, keyPath] of [
        ["ops", "tag"],
        ["snapshot", "id"],
      ])
        if (!r.result.objectStoreNames.contains(name))
          r.result.createObjectStore(name, { keyPath });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function transact(store, mode, fn) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onabort = () => reject(tx.error);
  });
}
export const putOp = (op) => transact("ops", "readwrite", (s) => s.put(op));
export const allOps = () => transact("ops", "readonly", (s) => s.getAll());
export const saveSnapshot = (data) =>
  transact("snapshot", "readwrite", (s) => s.put({ id: "last", ...data }));
export const lastSnapshot = () =>
  transact("snapshot", "readonly", (s) => s.get("last"));

// Send only the signed-in actor's queue; other users' operations are held.
export async function flush(actor, hearing, send) {
  for (const op of await allOps()) {
    if (op.status !== "unsent" || op.actor !== actor || op.hearing !== hearing)
      continue;
    try {
      await send(op.payload);
      await putOp({ ...op, status: "acknowledged" });
    } catch (e) {
      if ([400, 403, 409].includes(e.status))
        await putOp({ ...op, status: "rejected", error: e.message });
      else return e.status === 401 ? "session expired" : "offline";
    }
  }
  return "sent";
}
