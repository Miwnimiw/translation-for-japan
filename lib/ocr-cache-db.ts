// Persistent IndexedDB OCR cache for Web / Browser Capture / Upload workflows.
// Stores ONLY exact SHA-256 hash + extracted text metadata (NEVER raw image bytes).
// Mirrors Electron's hardened exact-SHA-256 disk cache (`ocr-cache.json`).

const DB_NAME = "kotoba-ocr-cache-db";
const DB_VERSION = 1;
const STORE_NAME = "entries";

export const WEB_OCR_CACHE_MAX_ENTRIES = 200;
export const WEB_OCR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const WEB_OCR_CACHE_MAX_TEXT_CHARS = 20_000;
export const WEB_OCR_CACHE_SCHEMA_VERSION = "web-ocr-v1";

export interface WebOcrCacheRecord {
  key: string;
  sha256: string;
  width: number;
  height: number;
  text: string;
  createdAt: number;
  lastAccessedAt: number;
  hitCount: number;
}

export function buildWebOcrCacheKey(sha256: string, width: number, height: number): string {
  return `${WEB_OCR_CACHE_SCHEMA_VERSION}|${sha256}|${Math.max(1, Math.round(width))}x${Math.max(1, Math.round(height))}`;
}

export function isWebOcrCacheRecordExpired(
  record: Pick<WebOcrCacheRecord, "createdAt">,
  nowMs = Date.now(),
  ttlMs = WEB_OCR_CACHE_TTL_MS
): boolean {
  if (!Number.isFinite(record.createdAt) || record.createdAt <= 0) return true;
  return nowMs - record.createdAt > ttlMs;
}

function hasIndexedDb(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

function openWebOcrCacheDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
          store.createIndex("lastAccessedAt", "lastAccessedAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Computes hex SHA-256 of an image Blob using Web Crypto SubtleCrypto.
 * Returns `null` when SubtleCrypto is unavailable (e.g. non-secure context).
 */
export async function computeBlobSha256Hex(blob: Blob): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle?.digest) return null;
  try {
    const buffer = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    const bytes = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  } catch {
    return null;
  }
}

export async function lookupWebOcrCacheAsync(
  blob: Blob,
  width: number,
  height: number
): Promise<{ text: string; sha256: string } | null> {
  const sha256 = await computeBlobSha256Hex(blob);
  if (!sha256) return null;

  const db = await openWebOcrCacheDb();
  if (!db) return null;

  const key = buildWebOcrCacheKey(sha256, width, height);
  const now = Date.now();

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(key);

      getReq.onsuccess = () => {
        const rec = getReq.result as WebOcrCacheRecord | undefined;
        if (!rec || typeof rec.text !== "string" || !rec.text.trim()) {
          resolve(null);
          return;
        }
        if (isWebOcrCacheRecordExpired(rec, now)) {
          try {
            store.delete(key);
          } catch {
            // ignore
          }
          resolve(null);
          return;
        }
        try {
          store.put({
            ...rec,
            lastAccessedAt: now,
            hitCount: (rec.hitCount || 0) + 1,
          });
        } catch {
          // ignore touch failure
        }
        resolve({ text: rec.text, sha256 });
      };

      getReq.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function storeWebOcrCacheAsync(
  blob: Blob,
  width: number,
  height: number,
  text: string,
  precomputedSha256?: string | null
): Promise<boolean> {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed || trimmed.length > WEB_OCR_CACHE_MAX_TEXT_CHARS) return false;

  const sha256 = precomputedSha256 || (await computeBlobSha256Hex(blob));
  if (!sha256) return false;

  const db = await openWebOcrCacheDb();
  if (!db) return false;

  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const key = buildWebOcrCacheKey(sha256, safeW, safeH);
  const now = Date.now();

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const record: WebOcrCacheRecord = {
        key,
        sha256,
        width: safeW,
        height: safeH,
        text: trimmed,
        createdAt: now,
        lastAccessedAt: now,
        hitCount: 0,
      };
      store.put(record);

      // Evict oldest records if store exceeds WEB_OCR_CACHE_MAX_ENTRIES
      const countReq = store.count();
      countReq.onsuccess = () => {
        const overflow = countReq.result - WEB_OCR_CACHE_MAX_ENTRIES;
        if (overflow <= 0) return;
        const idx = store.index("lastAccessedAt");
        let deleted = 0;
        const cursorReq = idx.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || deleted >= overflow) return;
          cursor.delete();
          deleted += 1;
          cursor.continue();
        };
      };

      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function clearWebOcrCacheAsync(): Promise<boolean> {
  const db = await openWebOcrCacheDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}
