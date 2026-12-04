import {
  CachedTranslationValue,
  DEFAULT_TRANSLATION_CACHE_CONFIG,
  TRANSLATION_CACHE_MAX_IMPORT_BYTES,
  TRANSLATION_CACHE_MAX_TEXT_LENGTH,
  TranslationCacheConfig,
  TranslationCacheEntry,
  TranslationCacheKeyParams,
  TranslationCacheListPage,
  TranslationCacheListQuery,
  TranslationCacheStats,
  buildTranslationCacheExportPayload,
  buildTranslationCacheKey,
  estimateUtf8Bytes,
  filterAndPaginateCacheEntries,
  isTranslationCacheEntryExpired,
  isValidTranslationCacheEntry,
  mergeTranslationCacheEntries,
  normalizeTranslationCacheConfig,
  normalizeTranslationCacheParams,
  normalizeV2CacheEntry,
  parseTranslationCacheImportPayload,
} from "./translation-cache";
import {
  clearTranslationCache as clearLegacyLocalStorageCache,
  getCachedTranslation as getLegacyLocalStorageCache,
  setCachedTranslation as setLegacyLocalStorageCache,
} from "./storage";

const IDB_NAME = "kotoba-translation-cache-db";
const IDB_VERSION = 1;
const STORE_ENTRIES = "entries";
const STORE_META = "meta";
const INDEX_LAST_USED_AT = "by_lastUsedAt";
const INDEX_SOURCE_LANGUAGE = "by_sourceLanguage";
const INDEX_TASK = "by_task";

const META_CONFIG_ID = "config";
const META_STATS_ID = "stats";

const LEGACY_LOCAL_STORAGE_KEY = "kotoba.translationCache.v1";
const FALLBACK_CONFIG_STORAGE_KEY = "kotoba.translationCacheConfig.v2";
const FALLBACK_STATS_STORAGE_KEY = "kotoba.translationCacheStats.v2";

interface MetaConfigRecord {
  id: typeof META_CONFIG_ID;
  value: TranslationCacheConfig;
}

interface MetaStatsValue {
  totalHits: number;
  lastHitAt: number | null;
  migratedFromV1At: number | null;
}

interface MetaStatsRecord {
  id: typeof META_STATS_ID;
  value: MetaStatsValue;
}

export type TranslationCacheImportResult =
  | {
      ok: true;
      added: number;
      updated: number;
      keptExisting: number;
      skippedInvalid: number;
      totalEntries: number;
    }
  | {
      ok: false;
      error: string;
    };

let dbPromise: Promise<IDBDatabase> | null = null;
let migrationPromise: Promise<void> | null = null;
let cachedConfig: TranslationCacheConfig | null = null;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function hasIndexedDb(): boolean {
  return isBrowser() && typeof window.indexedDB !== "undefined";
}

function openTranslationCacheDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) {
    return Promise.reject(new Error("IndexedDB is unavailable in this environment."));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
          const store = db.createObjectStore(STORE_ENTRIES, { keyPath: "key" });
          store.createIndex(INDEX_LAST_USED_AT, "lastUsedAt", { unique: false });
          store.createIndex(INDEX_SOURCE_LANGUAGE, "sourceLanguage", { unique: false });
          store.createIndex(INDEX_TASK, "task", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
          migrationPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        reject(request.error ?? new Error("Failed to open translation cache IndexedDB"));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

// ─── LocalStorage Fallback Helpers (used only when IndexedDB is unavailable) ──

function readFallbackLocalStorageEntries(): TranslationCacheEntry[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(LEGACY_LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidTranslationCacheEntry).map(normalizeV2CacheEntry);
  } catch {
    return [];
  }
}

function writeFallbackLocalStorageEntries(entries: readonly TranslationCacheEntry[]): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(LEGACY_LOCAL_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    try {
      const keep = entries.length > 1 ? Math.floor(entries.length / 2) : 0;
      const shrunk = keep > 0 ? entries.slice(entries.length - keep) : [];
      window.localStorage.setItem(LEGACY_LOCAL_STORAGE_KEY, JSON.stringify(shrunk));
    } catch {
      // Cache is an optimization only — never throw.
    }
  }
}

function readFallbackConfig(): TranslationCacheConfig {
  if (!isBrowser()) return { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
  try {
    const raw = window.localStorage.getItem(FALLBACK_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
    return normalizeTranslationCacheConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
  }
}

function writeFallbackConfig(config: TranslationCacheConfig): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(FALLBACK_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* ignore */
  }
}

function readFallbackStats(): MetaStatsValue {
  if (!isBrowser()) return { totalHits: 0, lastHitAt: null, migratedFromV1At: null };
  try {
    const raw = window.localStorage.getItem(FALLBACK_STATS_STORAGE_KEY);
    if (!raw) return { totalHits: 0, lastHitAt: null, migratedFromV1At: null };
    const parsed = JSON.parse(raw) as Partial<MetaStatsValue>;
    return {
      totalHits:
        typeof parsed.totalHits === "number" && Number.isFinite(parsed.totalHits) && parsed.totalHits >= 0
          ? Math.floor(parsed.totalHits)
          : 0,
      lastHitAt:
        typeof parsed.lastHitAt === "number" && Number.isFinite(parsed.lastHitAt)
          ? parsed.lastHitAt
          : null,
      migratedFromV1At:
        typeof parsed.migratedFromV1At === "number" && Number.isFinite(parsed.migratedFromV1At)
          ? parsed.migratedFromV1At
          : null,
    };
  } catch {
    return { totalHits: 0, lastHitAt: null, migratedFromV1At: null };
  }
}

function writeFallbackStats(stats: MetaStatsValue): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(FALLBACK_STATS_STORAGE_KEY, JSON.stringify(stats));
  } catch {
    /* ignore */
  }
}

// ─── One-Time Zero-Data-Loss Migration from v1 localStorage ───────────────────

async function ensureMigrated(db: IDBDatabase): Promise<void> {
  if (migrationPromise) return migrationPromise;

  migrationPromise = (async () => {
    if (!isBrowser()) return;
    let rawLegacy: string | null = null;
    try {
      rawLegacy = window.localStorage.getItem(LEGACY_LOCAL_STORAGE_KEY);
    } catch {
      return;
    }
    if (!rawLegacy) return;

    let legacyEntries: TranslationCacheEntry[] = [];
    try {
      const parsed: unknown = JSON.parse(rawLegacy);
      if (Array.isArray(parsed)) {
        legacyEntries = parsed.filter(isValidTranslationCacheEntry).map(normalizeV2CacheEntry);
      }
    } catch {
      // Corrupt legacy payload — remove it safely so we don't re-parse on every load.
      try {
        window.localStorage.removeItem(LEGACY_LOCAL_STORAGE_KEY);
      } catch {
        /* ignore */
      }
      return;
    }

    if (legacyEntries.length === 0) {
      try {
        window.localStorage.removeItem(LEGACY_LOCAL_STORAGE_KEY);
      } catch {
        /* ignore */
      }
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
      const entryStore = tx.objectStore(STORE_ENTRIES);
      const metaStore = tx.objectStore(STORE_META);

      for (const entry of legacyEntries) {
        const getReq = entryStore.get(entry.key);
        getReq.onsuccess = () => {
          const existing = getReq.result as TranslationCacheEntry | undefined;
          if (!existing || entry.createdAt > existing.createdAt) {
            entryStore.put(entry);
          }
        };
      }

      const statsReq = metaStore.get(META_STATS_ID);
      statsReq.onsuccess = () => {
        const prev = (statsReq.result as MetaStatsRecord | undefined)?.value;
        const nextStats: MetaStatsRecord = {
          id: META_STATS_ID,
          value: {
            totalHits: prev?.totalHits ?? 0,
            lastHitAt: prev?.lastHitAt ?? null,
            migratedFromV1At: Date.now(),
          },
        };
        metaStore.put(nextStats);
      };

      tx.oncomplete = () => {
        // Delete legacy localStorage key ONLY after IndexedDB commit succeeds.
        try {
          window.localStorage.removeItem(LEGACY_LOCAL_STORAGE_KEY);
        } catch {
          /* ignore */
        }
        resolve();
      };
      tx.onerror = () => reject(tx.error ?? new Error("Legacy translation cache migration failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Legacy translation cache migration aborted"));
    });
  })().catch(() => {
    // Allow retry on next call if migration failed transiently.
    migrationPromise = null;
  });

  return migrationPromise;
}

// ─── Internal IndexedDB Helpers ───────────────────────────────────────────────

async function readDbConfig(db: IDBDatabase): Promise<TranslationCacheConfig> {
  if (cachedConfig) return cachedConfig;
  const loaded = await new Promise<TranslationCacheConfig>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(META_CONFIG_ID);
      req.onsuccess = () => {
        const record = req.result as MetaConfigRecord | undefined;
        resolve(normalizeTranslationCacheConfig(record?.value));
      };
      req.onerror = () => resolve({ ...DEFAULT_TRANSLATION_CACHE_CONFIG });
    } catch {
      resolve({ ...DEFAULT_TRANSLATION_CACHE_CONFIG });
    }
  });
  cachedConfig = loaded;
  return loaded;
}

async function readDbStatsMeta(db: IDBDatabase): Promise<MetaStatsValue> {
  return new Promise<MetaStatsValue>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(META_STATS_ID);
      req.onsuccess = () => {
        const val = (req.result as MetaStatsRecord | undefined)?.value;
        resolve({
          totalHits:
            typeof val?.totalHits === "number" && Number.isFinite(val.totalHits) && val.totalHits >= 0
              ? Math.floor(val.totalHits)
              : 0,
          lastHitAt:
            typeof val?.lastHitAt === "number" && Number.isFinite(val.lastHitAt)
              ? val.lastHitAt
              : null,
          migratedFromV1At:
            typeof val?.migratedFromV1At === "number" && Number.isFinite(val.migratedFromV1At)
              ? val.migratedFromV1At
              : null,
        });
      };
      req.onerror = () => resolve({ totalHits: 0, lastHitAt: null, migratedFromV1At: null });
    } catch {
      resolve({ totalHits: 0, lastHitAt: null, migratedFromV1At: null });
    }
  });
}

/**
 * Cursor-based LRU eviction on `by_lastUsedAt` ascending — deletes only excess oldest entries
 * without loading the full store into RAM.
 */
async function pruneExcessEntries(db: IDBDatabase, maxEntries: number): Promise<void> {
  const limit = Math.max(0, Math.floor(maxEntries));
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_ENTRIES, "readwrite");
      const store = tx.objectStore(STORE_ENTRIES);
      const countReq = store.count();

      countReq.onsuccess = () => {
        const total = countReq.result;
        const toDelete = total - limit;
        if (toDelete <= 0) return;

        let deleted = 0;
        const index = store.index(INDEX_LAST_USED_AT);
        const cursorReq = index.openCursor(null, "next");
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || deleted >= toDelete) return;
          cursor.delete();
          deleted += 1;
          cursor.continue();
        };
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function touchEntryAndIncrementHitInBackground(
  db: IDBDatabase,
  entry: TranslationCacheEntry,
  nowMs: number
): void {
  try {
    const tx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
    const entryStore = tx.objectStore(STORE_ENTRIES);
    const metaStore = tx.objectStore(STORE_META);

    const updated = normalizeV2CacheEntry({
      ...entry,
      lastUsedAt: nowMs,
      hitCount: (entry.hitCount ?? 0) + 1,
    });
    entryStore.put(updated);

    const statsReq = metaStore.get(META_STATS_ID);
    statsReq.onsuccess = () => {
      const prev = (statsReq.result as MetaStatsRecord | undefined)?.value;
      const next: MetaStatsRecord = {
        id: META_STATS_ID,
        value: {
          totalHits: (prev?.totalHits ?? 0) + 1,
          lastHitAt: nowMs,
          migratedFromV1At: prev?.migratedFromV1At ?? null,
        },
      };
      metaStore.put(next);
    };
  } catch {
    // Non-critical telemetry/LRU touch — never throw.
  }
}

function deleteKeyInBackground(db: IDBDatabase, key: string): void {
  try {
    const tx = db.transaction(STORE_ENTRIES, "readwrite");
    tx.objectStore(STORE_ENTRIES).delete(key);
  } catch {
    /* ignore */
  }
}

// ─── Public Async API ─────────────────────────────────────────────────────────

export async function getCachedTranslationAsync(
  params: TranslationCacheKeyParams
): Promise<TranslationCacheEntry | null> {
  if (!isBrowser()) return null;
  const normalized = normalizeTranslationCacheParams(params);
  if (!normalized.normalizedText) return null;

  const now = Date.now();
  const key = buildTranslationCacheKey(params);

  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    const config = await readDbConfig(db);

    const record = await new Promise<TranslationCacheEntry | null>((resolve) => {
      const tx = db.transaction(STORE_ENTRIES, "readonly");
      const req = tx.objectStore(STORE_ENTRIES).get(key);
      req.onsuccess = () => {
        const raw = req.result;
        resolve(isValidTranslationCacheEntry(raw) ? normalizeV2CacheEntry(raw) : null);
      };
      req.onerror = () => resolve(null);
    });

    if (!record) return null;

    if (isTranslationCacheEntryExpired(record, config.ttlDays, now)) {
      deleteKeyInBackground(db, key);
      return null;
    }

    // Fire-and-forget LRU touch + hitCount increment so lookup latency stays minimal.
    touchEntryAndIncrementHitInBackground(db, record, now);
    return {
      ...record,
      lastUsedAt: now,
      hitCount: (record.hitCount ?? 0) + 1,
    };
  } catch {
    // Safe fallback to v1 localStorage cache if IndexedDB fails.
    const config = readFallbackConfig();
    const hit = getLegacyLocalStorageCache(params);
    if (!hit) return null;
    if (isTranslationCacheEntryExpired(hit, config.ttlDays, now)) {
      const remaining = readFallbackLocalStorageEntries().filter((e) => e.key !== hit.key);
      writeFallbackLocalStorageEntries(remaining);
      return null;
    }
    const prevStats = readFallbackStats();
    writeFallbackStats({
      ...prevStats,
      totalHits: prevStats.totalHits + 1,
      lastHitAt: now,
    });
    return hit;
  }
}

export async function setCachedTranslationAsync(
  params: TranslationCacheKeyParams,
  translation: CachedTranslationValue
): Promise<TranslationCacheEntry | null> {
  if (!isBrowser()) return null;
  if (typeof params.text !== "string" || params.text.length > TRANSLATION_CACHE_MAX_TEXT_LENGTH) {
    return null;
  }
  const normalized = normalizeTranslationCacheParams(params);
  if (!normalized.normalizedText) return null;
  if (
    !translation ||
    typeof translation.translatedText !== "string" ||
    !translation.translatedText.trim()
  ) {
    return null;
  }

  const now = Date.now();
  const key = buildTranslationCacheKey(params);
  const entry = normalizeV2CacheEntry({
    key,
    text: params.text,
    translation,
    sourceLanguage: normalized.sourceLanguage,
    targetLanguage: normalized.targetLanguage,
    task: normalized.task,
    context: normalized.context,
    model: normalized.model,
    promptVersion: normalized.promptVersion,
    createdAt: now,
    lastUsedAt: now,
    hitCount: 0,
  });

  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    const config = await readDbConfig(db);

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, "readwrite");
      tx.objectStore(STORE_ENTRIES).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to write translation cache entry"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted writing translation cache entry"));
    });

    await pruneExcessEntries(db, config.maxEntries);
    return entry;
  } catch {
    return setLegacyLocalStorageCache(params, translation);
  }
}

export async function deleteCachedTranslationByKeyAsync(key: string): Promise<boolean> {
  if (!isBrowser() || !key) return false;
  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, "readwrite");
      tx.objectStore(STORE_ENTRIES).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to delete cache entry"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted deleting cache entry"));
    });
    return true;
  } catch {
    const all = readFallbackLocalStorageEntries();
    const filtered = all.filter((e) => e.key !== key);
    if (filtered.length === all.length) return false;
    writeFallbackLocalStorageEntries(filtered);
    return true;
  }
}

export async function clearTranslationCacheAsync(options?: {
  resetStats?: boolean;
}): Promise<void> {
  if (!isBrowser()) return;
  const resetStats = Boolean(options?.resetStats);

  // Always clear legacy localStorage key too so old entries can never re-migrate.
  clearLegacyLocalStorageCache();
  if (resetStats) {
    writeFallbackStats({ totalHits: 0, lastHitAt: null, migratedFromV1At: null });
  }

  try {
    const db = await openTranslationCacheDb();
    await new Promise<void>((resolve) => {
      const stores = resetStats ? [STORE_ENTRIES, STORE_META] : [STORE_ENTRIES];
      const tx = db.transaction(stores, "readwrite");
      tx.objectStore(STORE_ENTRIES).clear();
      if (resetStats) {
        const metaStore = tx.objectStore(STORE_META);
        metaStore.put({
          id: META_STATS_ID,
          value: { totalHits: 0, lastHitAt: null, migratedFromV1At: null },
        } satisfies MetaStatsRecord);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* fallback already cleared above */
  }
}

export async function getTranslationCacheConfigAsync(): Promise<TranslationCacheConfig> {
  if (!isBrowser()) return { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    return await readDbConfig(db);
  } catch {
    return readFallbackConfig();
  }
}

export async function saveTranslationCacheConfigAsync(
  patch: Partial<TranslationCacheConfig>
): Promise<TranslationCacheConfig> {
  const current = await getTranslationCacheConfigAsync();
  const next = normalizeTranslationCacheConfig({ ...current, ...patch });
  cachedConfig = next;

  if (!isBrowser()) return next;

  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readwrite");
      tx.objectStore(STORE_META).put({
        id: META_CONFIG_ID,
        value: next,
      } satisfies MetaConfigRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to save cache config"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted saving cache config"));
    });

    if (next.maxEntries < current.maxEntries) {
      await pruneExcessEntries(db, next.maxEntries);
    }
    return next;
  } catch {
    writeFallbackConfig(next);
    return next;
  }
}

export async function getTranslationCacheStatsAsync(): Promise<TranslationCacheStats> {
  if (!isBrowser()) {
    return {
      entryCount: 0,
      approxBytes: 0,
      totalHits: 0,
      lastHitAt: null,
      storageBackend: "localstorage",
      maxEntries: DEFAULT_TRANSLATION_CACHE_CONFIG.maxEntries,
      ttlDays: DEFAULT_TRANSLATION_CACHE_CONFIG.ttlDays,
    };
  }

  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    const [config, statsMeta] = await Promise.all([readDbConfig(db), readDbStatsMeta(db)]);

    const { entryCount, approxBytes } = await new Promise<{
      entryCount: number;
      approxBytes: number;
    }>((resolve) => {
      let count = 0;
      let bytes = 0;
      const tx = db.transaction(STORE_ENTRIES, "readonly");
      const cursorReq = tx.objectStore(STORE_ENTRIES).openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const val = cursor.value as Partial<TranslationCacheEntry> | undefined;
        count += 1;
        if (typeof val?.approxBytes === "number" && Number.isFinite(val.approxBytes)) {
          bytes += val.approxBytes;
        } else if (isValidTranslationCacheEntry(val)) {
          bytes += normalizeV2CacheEntry(val).approxBytes ?? 0;
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve({ entryCount: count, approxBytes: bytes });
      tx.onerror = () => resolve({ entryCount: count, approxBytes: bytes });
      tx.onabort = () => resolve({ entryCount: count, approxBytes: bytes });
    });

    return {
      entryCount,
      approxBytes,
      totalHits: statsMeta.totalHits,
      lastHitAt: statsMeta.lastHitAt,
      storageBackend: "indexeddb",
      maxEntries: config.maxEntries,
      ttlDays: config.ttlDays,
    };
  } catch {
    const config = readFallbackConfig();
    const statsMeta = readFallbackStats();
    const entries = readFallbackLocalStorageEntries();
    const approxBytes = entries.reduce((sum, e) => sum + (e.approxBytes ?? 0), 0);
    return {
      entryCount: entries.length,
      approxBytes,
      totalHits: statsMeta.totalHits,
      lastHitAt: statsMeta.lastHitAt,
      storageBackend: "localstorage",
      maxEntries: config.maxEntries,
      ttlDays: config.ttlDays,
    };
  }
}

/**
 * Streams entries via cursor on `by_lastUsedAt` (most recently used first) and collects only the
 * requested page so opening the Inspector stays fast and low-memory even with 5,000+ entries.
 */
export async function listCachedTranslationsAsync(
  query: TranslationCacheListQuery = {}
): Promise<TranslationCacheListPage> {
  const searchLower = (query.search ?? "").trim().toLowerCase();
  const langFilter = query.sourceLanguage ?? "all";
  const taskFilter = query.task ?? "all";
  const pageSize = Math.max(1, Math.min(100, Math.floor(query.pageSize ?? 25)));
  const requestedPage = Math.max(1, Math.floor(query.page ?? 1));

  if (!isBrowser()) {
    return { items: [], totalMatched: 0, page: 1, pageSize, totalPages: 1 };
  }

  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);

    const startIdx = (requestedPage - 1) * pageSize;
    const endIdx = startIdx + pageSize;

    const result = await new Promise<{ items: TranslationCacheEntry[]; totalMatched: number }>(
      (resolve) => {
        const items: TranslationCacheEntry[] = [];
        let matched = 0;

        const tx = db.transaction(STORE_ENTRIES, "readonly");
        const index = tx.objectStore(STORE_ENTRIES).index(INDEX_LAST_USED_AT);
        const cursorReq = index.openCursor(null, "prev");

        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          const raw = cursor.value;
          if (isValidTranslationCacheEntry(raw)) {
            const entry = normalizeV2CacheEntry(raw);
            const matchesLang = langFilter === "all" || entry.sourceLanguage === langFilter;
            const matchesTask = taskFilter === "all" || entry.task === taskFilter;
            let matchesSearch = true;
            if (searchLower) {
              const hay = `${entry.text}\n${entry.translation.translatedText}\n${entry.translation.reading ?? ""}`.toLowerCase();
              matchesSearch = hay.includes(searchLower);
            }
            if (matchesLang && matchesTask && matchesSearch) {
              if (matched >= startIdx && matched < endIdx) {
                items.push(entry);
              }
              matched += 1;
            }
          }
          cursor.continue();
        };

        tx.oncomplete = () => resolve({ items, totalMatched: matched });
        tx.onerror = () => resolve({ items, totalMatched: matched });
        tx.onabort = () => resolve({ items, totalMatched: matched });
      }
    );

    const totalPages = Math.max(1, Math.ceil(result.totalMatched / pageSize));
    if (requestedPage > totalPages && result.totalMatched > 0) {
      return listCachedTranslationsAsync({ ...query, page: totalPages });
    }

    return {
      items: result.items,
      totalMatched: result.totalMatched,
      page: Math.min(requestedPage, totalPages),
      pageSize,
      totalPages,
    };
  } catch {
    const entries = readFallbackLocalStorageEntries();
    return filterAndPaginateCacheEntries(entries, query);
  }
}

async function readAllEntriesFromDb(db: IDBDatabase): Promise<TranslationCacheEntry[]> {
  return new Promise<TranslationCacheEntry[]>((resolve) => {
    const out: TranslationCacheEntry[] = [];
    const tx = db.transaction(STORE_ENTRIES, "readonly");
    const cursorReq = tx.objectStore(STORE_ENTRIES).openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      if (isValidTranslationCacheEntry(cursor.value)) {
        out.push(normalizeV2CacheEntry(cursor.value));
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => resolve(out);
    tx.onabort = () => resolve(out);
  });
}

export async function exportTranslationCacheJsonAsync(): Promise<{
  json: string;
  entryCount: number;
}> {
  if (!isBrowser()) {
    const empty = buildTranslationCacheExportPayload([]);
    return { json: JSON.stringify(empty, null, 2), entryCount: 0 };
  }

  let entries: TranslationCacheEntry[] = [];
  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    entries = await readAllEntriesFromDb(db);
  } catch {
    entries = readFallbackLocalStorageEntries();
  }

  const payload = buildTranslationCacheExportPayload(entries);
  return {
    json: JSON.stringify(payload, null, 2),
    entryCount: payload.entryCount,
  };
}

export async function importTranslationCacheJsonAsync(
  rawJson: string
): Promise<TranslationCacheImportResult> {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    return { ok: false, error: "ไฟล์ว่างเปล่า" };
  }
  if (estimateUtf8Bytes(rawJson) > TRANSLATION_CACHE_MAX_IMPORT_BYTES) {
    return { ok: false, error: "ไฟล์สำรองมีขนาดใหญ่เกิน 25 MB" };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "ไม่สามารถอ่าน JSON จากไฟล์ได้" };
  }

  const parsed = parseTranslationCacheImportPayload(parsedJson);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  if (!isBrowser()) {
    return { ok: false, error: "ไม่รองรับการนำเข้าในสภาพแวดล้อมนี้" };
  }

  try {
    const db = await openTranslationCacheDb();
    await ensureMigrated(db);
    const config = await readDbConfig(db);
    const existing = await readAllEntriesFromDb(db);
    const merged = mergeTranslationCacheEntries(existing, parsed.entries, config.maxEntries);

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, "readwrite");
      const store = tx.objectStore(STORE_ENTRIES);
      store.clear();
      for (const entry of merged.entries) {
        store.put(entry);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to commit imported cache entries"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted importing cache entries"));
    });

    return {
      ok: true,
      added: merged.added,
      updated: merged.updated,
      keptExisting: merged.keptExisting,
      skippedInvalid: parsed.skippedCount,
      totalEntries: merged.entries.length,
    };
  } catch {
    const existing = readFallbackLocalStorageEntries();
    const merged = mergeTranslationCacheEntries(existing, parsed.entries, 500);
    writeFallbackLocalStorageEntries(merged.entries);
    return {
      ok: true,
      added: merged.added,
      updated: merged.updated,
      keptExisting: merged.keptExisting,
      skippedInvalid: parsed.skippedCount,
      totalEntries: merged.entries.length,
    };
  }
}
