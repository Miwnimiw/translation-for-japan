import {
  DEFAULT_PERSONALIZATION_SETTINGS,
  PERSONALIZATION_STORAGE_KEY,
  PersonalizationSettings,
  StoredImageMeta,
  validatePersonalizationSettings,
} from "./personalization";
import { generateId } from "./id";

const IDB_NAME = "kotoba-personalization-db";
const IDB_VERSION = 1;
const IDB_STORE = "images";

interface StoredImageRecord extends StoredImageMeta {
  blob: Blob;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

// ─── LocalStorage Persistence (Versioned, Separate from kotoba.settings.v1) ───

export function loadPersonalizationSettings(): PersonalizationSettings {
  if (!isBrowser()) return { ...DEFAULT_PERSONALIZATION_SETTINGS };
  try {
    const raw = window.localStorage.getItem(PERSONALIZATION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PERSONALIZATION_SETTINGS };
    return validatePersonalizationSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PERSONALIZATION_SETTINGS };
  }
}

export function savePersonalizationSettings(settings: PersonalizationSettings): void {
  if (!isBrowser()) return;
  try {
    const validated = validatePersonalizationSettings(settings);
    window.localStorage.setItem(PERSONALIZATION_STORAGE_KEY, JSON.stringify(validated));
  } catch (err) {
    console.error("[Kotoba] Failed to persist personalization settings:", err);
  }
}

export function clearPersonalizationStorageKey(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(PERSONALIZATION_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

// ─── IndexedDB Image Blob Store (Electron + Browser Compatible) ───────────────

function openPersonalizationDb(): Promise<IDBDatabase> {
  if (!isBrowser() || typeof window.indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is unavailable in this environment."));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        reject(request.error ?? new Error("Failed to open personalization IndexedDB"));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

export async function saveImageBlob(file: File): Promise<StoredImageMeta> {
  const db = await openPersonalizationDb();
  const id = generateId("bg");
  const meta: StoredImageMeta = {
    id,
    name: file.name || "background-image",
    mimeType: file.type || "image/png",
    size: file.size,
    createdAt: Date.now(),
  };
  const record: StoredImageRecord = { ...meta, blob: file };

  return new Promise<StoredImageMeta>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(record);
    tx.oncomplete = () => resolve(meta);
    tx.onerror = () => reject(tx.error ?? new Error("Failed to store background image"));
    tx.onabort = () => reject(tx.error ?? new Error("Aborted storing background image"));
  });
}

export async function getImageBlob(id: string): Promise<Blob | null> {
  if (!id) return null;
  try {
    const db = await openPersonalizationDb();
    return await new Promise<Blob | null>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => {
        const record = req.result as StoredImageRecord | undefined;
        if (record && record.blob instanceof Blob && record.blob.size > 0) {
          resolve(record.blob);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function deleteImageBlob(id: string): Promise<void> {
  if (!id) return;
  try {
    const db = await openPersonalizationDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

export async function deleteImageBlobs(ids: string[]): Promise<void> {
  if (!ids.length) return;
  try {
    const db = await openPersonalizationDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      for (const id of ids) {
        if (id) store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

export async function clearAllPersonalizationImages(): Promise<void> {
  try {
    const db = await openPersonalizationDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* ignore */
  }
}
