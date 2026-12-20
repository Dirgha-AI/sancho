/**
 * Lazy wipe for the locked screen. It deletes every local database and the
 * Sancho storage keys without opening the store, so it never needs the crypto
 * key or a session — a locked phone can still be wiped.
 */

export async function wipeAllLocalData(): Promise<void> {
  if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
    const databases = await indexedDB.databases();
    await Promise.all(
      databases.map(
        (database) =>
          new Promise<void>((resolve) => {
            if (typeof database.name !== "string") {
              resolve();
              return;
            }
            const request = indexedDB.deleteDatabase(database.name);
            request.onsuccess = () => resolve();
            request.onerror = () => resolve();
            request.onblocked = () => resolve();
          }),
      ),
    );
  }

  if (typeof caches !== "undefined") {
    try {
      for (const key of await caches.keys()) await caches.delete(key);
    } catch {
      // Cache API unavailable: nothing to clear.
    }
  }

  try {
    const doomed: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key !== null && (key.startsWith("sancho.") || key.startsWith("vc."))) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // Restricted storage: the databases above are already gone.
  }

  if (typeof location !== "undefined") location.replace("/app");
}
