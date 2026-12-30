import {
  DICTIONARY_IMPORT_CHUNK_SIZE,
  dedupeCrossPackMatches,
  isDictionaryEligibleInput,
  isDictionaryPosCompatible,
  parseDictionaryPackFile,
  rankAndGroupDictionaryMatches,
  resolvePackPriority,
  type DictionaryCandidateMatch,
} from "./dictionary-core";
import type {
  DictionaryEntry,
  DictionaryLookupHit,
  DictionaryPackMeta,
  DictionaryRequiredPos,
} from "./dictionary-types";
import { lemmatizeEnglish } from "./en-lemmatize";
import { deinflectJapanese } from "./jp-deinflect";
import {
  collectSentenceLookupKeys,
  scanJapaneseSentenceWithTables,
  type SentenceScanResult,
} from "./jp-sentence-scanner";
import {
  type TranslationCacheKeyParams,
  normalizeLookupText,
} from "./translation-cache";

// IndexedDB-backed Local Dictionary store (`kotoba-dictionary-db`).
// - Pure read lookups (never counts telemetry inside lookup — callers invoke `recordDictionaryHit`).
// - Never loads full packs into memory; queries by index only.
// - Safe-default: any error or unavailable IndexedDB resolves to MISS (null) / empty without throwing.

const IDB_NAME = "kotoba-dictionary-db";
const IDB_VERSION = 1;
const STORE_ENTRIES = "entries";
const STORE_PACKS = "packs";
const STORE_META = "meta";

const INDEX_NORMALIZED_TERM = "by_normalizedTerm";
const INDEX_NORMALIZED_READING = "by_normalizedReading";
const INDEX_PACK_ID = "by_packId";

const META_STATS_ID = "stats";
const META_SEED_ID = "seed";

export const DICTIONARY_ENABLED_STORAGE_KEY = "kotoba.localDictionary.enabled";
export const DICTIONARY_INFO_DISMISSED_STORAGE_KEY = "kotoba.localDictionary.infoDismissed";
export const STARTER_PACK_ID = "kotoba-starter-v1";
export const STARTER_PACK_URL = "/dictionaries/kotoba-starter-v1.json";
export const STARTER_PACK_VERSION = "1.0.0";
export const DICTIONARY_TELEMETRY_DEBOUNCE_MS = 1500;

const JP_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u3005\u30FC]/;
const KANA_ONLY_RE = /^[\u3040-\u309F\u30A0-\u30FF\u30FC]+$/;

interface MetaStatsValue {
  totalHits: number;
  lastHitAt: number | null;
}

interface MetaStatsRecord {
  id: typeof META_STATS_ID;
  value: MetaStatsValue;
}

interface MetaSeedValue {
  seededStarterVersion: string | null;
  seededAt: number | null;
}

interface MetaSeedRecord {
  id: typeof META_SEED_ID;
  value: MetaSeedValue;
}

export interface DictionaryStats {
  available: boolean;
  enabled: boolean;
  packCount: number;
  enabledPackCount: number;
  totalEntries: number;
  approxBytes: number;
  starterApproxBytes: number;
  totalHits: number;
  lastHitAt: number | null;
}

export type DictionaryPackImportResult =
  | {
      ok: true;
      meta: DictionaryPackMeta;
      entryCount: number;
      skippedCount: number;
      duplicateCount: number;
      errors: string[];
    }
  | {
      ok: false;
      error: string;
    };

let dbPromise: Promise<IDBDatabase> | null = null;
let cachedPackMetas: Map<string, DictionaryPackMeta> | null = null;
let packMetaGeneration = 0;
let seedCheckDone = false;
let seedInFlightPromise: Promise<boolean> | null = null;

function invalidatePackMetaCache(): void {
  cachedPackMetas = null;
  packMetaGeneration += 1;
}

// Debounced hit telemetry state (Amendment F: explicit recording only)
let pendingHits = 0;
let pendingLastHitAt: number | null = null;
let telemetryTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleListenersBound = false;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function hasIndexedDb(): boolean {
  return isBrowser() && typeof window.indexedDB !== "undefined";
}

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// ─── Settings Helpers (SSR-guarded localStorage) ──────────────────────────────

export function getDictionaryEnabled(): boolean {
  if (!isBrowser()) return true;
  try {
    return window.localStorage.getItem(DICTIONARY_ENABLED_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setDictionaryEnabled(enabled: boolean): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(DICTIONARY_ENABLED_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    /* ignore */
  }
}

export function getDictionaryInfoDismissed(): boolean {
  if (!isBrowser()) return false;
  try {
    return window.localStorage.getItem(DICTIONARY_INFO_DISMISSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setDictionaryInfoDismissed(dismissed: boolean): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(
      DICTIONARY_INFO_DISMISSED_STORAGE_KEY,
      dismissed ? "true" : "false"
    );
  } catch {
    /* ignore */
  }
}

// ─── IndexedDB Connection Management ──────────────────────────────────────────

function openDictionaryDb(): Promise<IDBDatabase> {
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
          const entryStore = db.createObjectStore(STORE_ENTRIES, { keyPath: "id" });
          entryStore.createIndex(INDEX_NORMALIZED_TERM, "normalizedTerm", { unique: false });
          entryStore.createIndex(INDEX_NORMALIZED_READING, "normalizedReading", { unique: false });
          entryStore.createIndex(INDEX_PACK_ID, "packId", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_PACKS)) {
          db.createObjectStore(STORE_PACKS, { keyPath: "packId" });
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
          invalidatePackMetaCache();
          seedCheckDone = false;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        reject(request.error ?? new Error("Failed to open dictionary IndexedDB"));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

// ─── Internal Store Helpers ───────────────────────────────────────────────────

async function readAllPackMetas(db: IDBDatabase): Promise<Map<string, DictionaryPackMeta>> {
  if (cachedPackMetas) return cachedPackMetas;
  const gen = packMetaGeneration;
  const map = await new Promise<Map<string, DictionaryPackMeta>>((resolve) => {
    const out = new Map<string, DictionaryPackMeta>();
    try {
      const tx = db.transaction(STORE_PACKS, "readonly");
      const req = tx.objectStore(STORE_PACKS).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as DictionaryPackMeta[]) : [];
        for (const row of rows) {
          if (row && typeof row.packId === "string" && row.packId) {
            out.set(row.packId, row);
          }
        }
        resolve(out);
      };
      req.onerror = () => resolve(out);
    } catch {
      resolve(out);
    }
  });
  if (gen === packMetaGeneration) {
    cachedPackMetas = map;
  }
  return map;
}

async function readSeedMeta(db: IDBDatabase): Promise<MetaSeedValue> {
  return new Promise<MetaSeedValue>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(META_SEED_ID);
      req.onsuccess = () => {
        const val = (req.result as MetaSeedRecord | undefined)?.value;
        resolve({
          seededStarterVersion:
            typeof val?.seededStarterVersion === "string" ? val.seededStarterVersion : null,
          seededAt:
            typeof val?.seededAt === "number" && Number.isFinite(val.seededAt)
              ? val.seededAt
              : null,
        });
      };
      req.onerror = () => resolve({ seededStarterVersion: null, seededAt: null });
    } catch {
      resolve({ seededStarterVersion: null, seededAt: null });
    }
  });
}

async function writeSeedMeta(db: IDBDatabase, version: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_META, "readwrite");
    tx.objectStore(STORE_META).put({
      id: META_SEED_ID,
      value: {
        seededStarterVersion: version,
        seededAt: Date.now(),
      },
    } satisfies MetaSeedRecord);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to write seed metadata"));
    tx.onabort = () => reject(tx.error ?? new Error("Aborted writing seed metadata"));
  });
}

async function readStatsMeta(db: IDBDatabase): Promise<MetaStatsValue> {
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
        });
      };
      req.onerror = () => resolve({ totalHits: 0, lastHitAt: null });
    } catch {
      resolve({ totalHits: 0, lastHitAt: null });
    }
  });
}

async function deleteEntriesByPackId(db: IDBDatabase, packId: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_ENTRIES, "readwrite");
    const index = tx.objectStore(STORE_ENTRIES).index(INDEX_PACK_ID);
    const range =
      typeof IDBKeyRange !== "undefined" ? IDBKeyRange.only(packId) : (packId as unknown as IDBKeyRange);
    const cursorReq = index.openCursor(range);
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      const val = cursor.value as Partial<DictionaryEntry> | undefined;
      if (val?.packId === packId) {
        cursor.delete();
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to delete pack entries"));
    tx.onabort = () => reject(tx.error ?? new Error("Aborted deleting pack entries"));
  });
}

function isValidStoredDictionaryEntry(raw: unknown): raw is DictionaryEntry {
  if (typeof raw !== "object" || raw === null) return false;
  const e = raw as Partial<DictionaryEntry>;
  return (
    typeof e.id === "string" &&
    e.id.length > 0 &&
    typeof e.packId === "string" &&
    e.packId.length > 0 &&
    (e.sourceLanguage === "Japanese" || e.sourceLanguage === "English") &&
    typeof e.term === "string" &&
    e.term.length > 0 &&
    typeof e.normalizedTerm === "string" &&
    e.normalizedTerm.length > 0 &&
    Array.isArray(e.meanings) &&
    (e.meanings.length > 0 || (Array.isArray(e.englishGloss) && e.englishGloss.length > 0))
  );
}

// ─── Pack Import, Toggle & Delete API ─────────────────────────────────────────

export async function importDictionaryPack(
  rawFile: unknown,
  options?: {
    replaceExisting?: boolean;
    isBuiltIn?: boolean;
    onProgress?: (written: number, total: number) => void;
  }
): Promise<DictionaryPackImportResult> {
  const parsed = parseDictionaryPackFile(rawFile);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  if (!hasIndexedDb()) {
    return { ok: false, error: "เบราว์เซอร์ไม่รองรับ IndexedDB สำหรับจัดเก็บพจนานุกรม" };
  }

  let db: IDBDatabase;
  try {
    db = await openDictionaryDb();
  } catch {
    return { ok: false, error: "ไม่สามารถเปิดฐานข้อมูลพจนานุกรมในเครื่องได้" };
  }

  const packId = parsed.meta.packId;
  const replaceExisting = options?.replaceExisting !== false;

  try {
    const existingPacks = await readAllPackMetas(db);
    if (existingPacks.has(packId)) {
      if (!replaceExisting) {
        return { ok: false, error: `ชุดพจนานุกรม "${packId}" มีอยู่ในเครื่องแล้ว` };
      }
      await deleteEntriesByPackId(db, packId);
      // Remove stale pack metadata until new import commits cleanly.
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PACKS, "readwrite");
        tx.objectStore(STORE_PACKS).delete(packId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("Failed to clear old pack metadata"));
        tx.onabort = () => reject(tx.error ?? new Error("Aborted clearing old pack metadata"));
      });
      invalidatePackMetaCache();
    }

    // Chunked write: 250 records per readwrite transaction, yielding a macrotask between chunks.
    const entries = parsed.entries;
    options?.onProgress?.(0, entries.length);
    for (let offset = 0; offset < entries.length; offset += DICTIONARY_IMPORT_CHUNK_SIZE) {
      const chunk = entries.slice(offset, offset + DICTIONARY_IMPORT_CHUNK_SIZE);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_ENTRIES, "readwrite");
        const store = tx.objectStore(STORE_ENTRIES);
        for (const entry of chunk) {
          store.put(entry);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("Failed writing dictionary chunk"));
        tx.onabort = () => reject(tx.error ?? new Error("Aborted writing dictionary chunk"));
      });

      const written = Math.min(offset + chunk.length, entries.length);
      options?.onProgress?.(written, entries.length);

      if (offset + DICTIONARY_IMPORT_CHUNK_SIZE < entries.length) {
        await yieldMacrotask();
      }
    }

    // Write pack metadata record ONLY after all entry chunks have committed.
    const isBuiltIn = Boolean(options?.isBuiltIn);
    const packMeta: DictionaryPackMeta = {
      ...parsed.meta,
      priority: resolvePackPriority({ priority: parsed.meta.priority, isBuiltIn }),
      enabled: true,
      importedAt: Date.now(),
      isBuiltIn,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PACKS, "readwrite");
      tx.objectStore(STORE_PACKS).put(packMeta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed writing pack metadata"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted writing pack metadata"));
    });

    invalidatePackMetaCache();
    return {
      ok: true,
      meta: packMeta,
      entryCount: entries.length,
      skippedCount: parsed.skippedCount,
      duplicateCount: parsed.duplicateCount,
      errors: parsed.errors,
    };
  } catch {
    // Rollback partial entries for this packId so no corrupt pack stays visible.
    try {
      await deleteEntriesByPackId(db, packId);
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_PACKS, "readwrite");
        tx.objectStore(STORE_PACKS).delete(packId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } catch {
      /* best-effort rollback */
    }
    invalidatePackMetaCache();
    return { ok: false, error: "นำเข้าชุดพจนานุกรมไม่สำเร็จ (ยกเลิกข้อมูลบางส่วนแล้ว)" };
  }
}

export async function listDictionaryPacks(): Promise<DictionaryPackMeta[]> {
  if (!hasIndexedDb()) return [];
  try {
    const db = await openDictionaryDb();
    const map = await readAllPackMetas(db);
    return Array.from(map.values()).sort((a, b) => {
      if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  } catch {
    return [];
  }
}

export async function setDictionaryPackEnabled(
  packId: string,
  enabled: boolean
): Promise<boolean> {
  if (!hasIndexedDb() || !packId) return false;
  try {
    const db = await openDictionaryDb();
    const map = await readAllPackMetas(db);
    const existing = map.get(packId);
    if (!existing) return false;

    const updated: DictionaryPackMeta = { ...existing, enabled };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PACKS, "readwrite");
      tx.objectStore(STORE_PACKS).put(updated);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to toggle pack"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted toggling pack"));
    });
    invalidatePackMetaCache();
    return true;
  } catch {
    return false;
  }
}

export async function deleteDictionaryPack(packId: string): Promise<boolean> {
  if (!hasIndexedDb() || !packId) return false;
  try {
    const db = await openDictionaryDb();
    await deleteEntriesByPackId(db, packId);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PACKS, "readwrite");
      tx.objectStore(STORE_PACKS).delete(packId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to delete pack metadata"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted deleting pack metadata"));
    });
    invalidatePackMetaCache();
    return true;
  } catch {
    return false;
  }
}

// ─── One-Time Lazy Starter Seeding & Explicit Restore ─────────────────────────

async function fetchAndImportStarterPack(db: IDBDatabase): Promise<DictionaryPackImportResult> {
  if (typeof fetch !== "function") {
    return { ok: false, error: "ไม่รองรับการโหลดชุดพจนานุกรมเริ่มต้นในสภาพแวดล้อมนี้" };
  }
  let res: Response;
  try {
    res = await fetch(STARTER_PACK_URL, { cache: "no-store" });
  } catch {
    return { ok: false, error: "ไม่สามารถโหลดไฟล์พจนานุกรมเริ่มต้นได้" };
  }
  if (!res.ok) {
    return { ok: false, error: `โหลดไฟล์พจนานุกรมเริ่มต้นไม่สำเร็จ (HTTP ${res.status})` };
  }

  let text: string;
  try {
    text = await res.text();
  } catch {
    return { ok: false, error: "ไม่สามารถอ่านข้อมูลไฟล์พจนานุกรมเริ่มต้นได้" };
  }

  const imported = await importDictionaryPack(text, {
    replaceExisting: true,
    isBuiltIn: true,
  });
  if (!imported.ok) {
    return imported;
  }

  // Record seededStarterVersion ONLY after a fully successful import.
  await writeSeedMeta(db, imported.meta.version);
  seedCheckDone = true;
  return imported;
}

/**
 * Ensures the built-in starter pack is seeded once on first use.
 * - Never throws to callers.
 * - Respects user deletion: if `seededStarterVersion === STARTER_PACK_VERSION`, does not re-seed.
 * - If a seed fails or is interrupted, leaves `seededStarterVersion` unset so it can retry later.
 */
export async function ensureStarterSeeded(): Promise<boolean> {
  if (!hasIndexedDb()) return false;
  if (seedCheckDone) return true;
  if (seedInFlightPromise) return seedInFlightPromise;

  seedInFlightPromise = (async () => {
    try {
      const db = await openDictionaryDb();
      const seedMeta = await readSeedMeta(db);
      if (seedMeta.seededStarterVersion === STARTER_PACK_VERSION) {
        seedCheckDone = true;
        return true;
      }

      const res = await fetchAndImportStarterPack(db);
      return res.ok;
    } catch {
      return false;
    } finally {
      seedInFlightPromise = null;
    }
  })();

  return seedInFlightPromise;
}

/**
 * Explicitly restores the built-in starter pack (for the Stage 4 Settings/Manager button),
 * even if the user previously deleted it.
 */
export async function restoreStarterPack(): Promise<DictionaryPackImportResult> {
  if (!hasIndexedDb()) {
    return { ok: false, error: "เบราว์เซอร์ไม่รองรับ IndexedDB" };
  }
  try {
    const db = await openDictionaryDb();
    return await fetchAndImportStarterPack(db);
  } catch {
    return { ok: false, error: "ไม่สามารถกู้คืนชุดพจนานุกรมเริ่มต้นได้" };
  }
}

// ─── Explicit Debounced Hit Telemetry (Amendment F) ───────────────────────────

export async function flushDictionaryHitTelemetry(): Promise<boolean> {
  if (telemetryTimer) {
    clearTimeout(telemetryTimer);
    telemetryTimer = null;
  }
  if (pendingHits <= 0) return false;
  if (!hasIndexedDb()) {
    pendingHits = 0;
    pendingLastHitAt = null;
    return false;
  }

  const delta = pendingHits;
  const hitTs = pendingLastHitAt ?? Date.now();
  pendingHits = 0;
  pendingLastHitAt = null;

  try {
    const db = await openDictionaryDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readwrite");
      const store = tx.objectStore(STORE_META);
      const getReq = store.get(META_STATS_ID);
      getReq.onsuccess = () => {
        const prev = (getReq.result as MetaStatsRecord | undefined)?.value;
        const next: MetaStatsRecord = {
          id: META_STATS_ID,
          value: {
            totalHits: (prev?.totalHits ?? 0) + delta,
            lastHitAt: Math.max(prev?.lastHitAt ?? 0, hitTs),
          },
        };
        store.put(next);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed flushing dictionary telemetry"));
      tx.onabort = () => reject(tx.error ?? new Error("Aborted flushing dictionary telemetry"));
    });
    return true;
  } catch {
    // Restore delta so a later flush can retry.
    pendingHits += delta;
    pendingLastHitAt = Math.max(pendingLastHitAt ?? 0, hitTs);
    return false;
  }
}

function bindTelemetryLifecycleFlushOnce(): void {
  if (lifecycleListenersBound || !isBrowser()) return;
  lifecycleListenersBound = true;
  try {
    if (typeof window.addEventListener === "function") {
      window.addEventListener("pagehide", () => {
        void flushDictionaryHitTelemetry();
      });
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
          void flushDictionaryHitTelemetry();
        }
      });
    }
  } catch {
    /* ignore */
  }
}

/**
 * Explicitly records one confirmed dictionary hit (call ONLY after verifying requestId / mount).
 * Coalesces rapid calls into a single debounced IndexedDB write (1,500 ms) and flushes on
 * `pagehide` / `visibilitychange`.
 */
export function recordDictionaryHit(debounceMs: number = DICTIONARY_TELEMETRY_DEBOUNCE_MS): void {
  if (!isBrowser()) return;
  bindTelemetryLifecycleFlushOnce();
  pendingHits += 1;
  pendingLastHitAt = Date.now();

  if (telemetryTimer) {
    clearTimeout(telemetryTimer);
  }
  telemetryTimer = setTimeout(() => {
    telemetryTimer = null;
    void flushDictionaryHitTelemetry();
  }, Math.max(0, debounceMs));
}

// ─── Stats API ────────────────────────────────────────────────────────────────

export async function getDictionaryStats(): Promise<DictionaryStats> {
  const enabled = getDictionaryEnabled();
  if (!hasIndexedDb()) {
    return {
      available: false,
      enabled,
      packCount: 0,
      enabledPackCount: 0,
      totalEntries: 0,
      approxBytes: 0,
      starterApproxBytes: 0,
      totalHits: 0,
      lastHitAt: null,
    };
  }

  try {
    const db = await openDictionaryDb();
    const [packsMap, statsMeta] = await Promise.all([readAllPackMetas(db), readStatsMeta(db)]);
    const packs = Array.from(packsMap.values());
    let enabledPackCount = 0;
    let totalEntries = 0;
    let approxBytes = 0;
    let starterApproxBytes = 0;

    for (const p of packs) {
      approxBytes += p.approxBytes;
      if (p.packId === STARTER_PACK_ID || p.isBuiltIn) {
        starterApproxBytes += p.approxBytes;
      }
      if (p.enabled) {
        enabledPackCount += 1;
        totalEntries += p.entryCount;
      }
    }

    return {
      available: true,
      enabled,
      packCount: packs.length,
      enabledPackCount,
      totalEntries,
      approxBytes,
      starterApproxBytes,
      totalHits: statsMeta.totalHits + pendingHits,
      lastHitAt: pendingLastHitAt ?? statsMeta.lastHitAt,
    };
  } catch {
    return {
      available: false,
      enabled,
      packCount: 0,
      enabledPackCount: 0,
      totalEntries: 0,
      approxBytes: 0,
      starterApproxBytes: 0,
      totalHits: 0,
      lastHitAt: null,
    };
  }
}

// ─── Pure Read Lookup API ─────────────────────────────────────────────────────

function queryIndexGetAll(
  index: IDBIndex,
  keyValue: string
): Promise<DictionaryEntry[]> {
  return new Promise<DictionaryEntry[]>((resolve) => {
    try {
      const req = index.getAll(keyValue);
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        resolve(rows.filter(isValidStoredDictionaryEntry));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/**
 * Pure read lookup against `kotoba-dictionary-db`:
 * - Returns `null` immediately WITHOUT opening IndexedDB if disabled or ineligible.
 * - Triggers lazy starter seeding without blocking the lookup if seeding is still in flight.
 * - Verifies every deinflected/lemmatized candidate against IndexedDB + POS compatibility (Amendment C).
 * - Ranks and groups up to 3 distinct headwords for homophones (Amendment B).
 * - Does NOT record telemetry itself (Amendment F — pages call `recordDictionaryHit()` after staleness checks).
 */
export async function lookupLocalDictionaryAsync(
  params: Pick<TranslationCacheKeyParams, "text" | "sourceLanguage" | "task" | "context">
): Promise<DictionaryLookupHit | null> {
  // Fast exit BEFORE touching IndexedDB.
  if (!isBrowser() || !getDictionaryEnabled()) return null;
  if (!isDictionaryEligibleInput(params)) return null;
  if (!hasIndexedDb()) return null;

  const normalized = normalizeLookupText(params.text);
  if (!normalized) return null;

  try {
    const db = await openDictionaryDb();

    // Kick off lazy starter seed without blocking the lookup on fetch/import latency.
    if (!seedCheckDone && !seedInFlightPromise) {
      void ensureStarterSeeded();
    }

    const packsMap = await readAllPackMetas(db);
    const enabledPacks = new Map<string, DictionaryPackMeta>();
    for (const [id, meta] of packsMap.entries()) {
      if (meta.enabled) enabledPacks.set(id, meta);
    }
    if (enabledPacks.size === 0) return null;

    const isJp = JP_CHAR_RE.test(normalized);
    const candidates: Array<{
      term: string;
      steps: string[];
      requiredPos: DictionaryRequiredPos;
      depth: number;
    }> = isJp ? deinflectJapanese(normalized) : lemmatizeEnglish(normalized);

    if (candidates.length === 0) return null;

    const shouldProbeReading = isJp && KANA_ONLY_RE.test(normalized);

    // Collect unique term keys so each IndexedDB index key is queried at most once.
    const uniqueTermKeys = Array.from(new Set(candidates.map((c) => c.term)));

    const tx = db.transaction(STORE_ENTRIES, "readonly");
    const entryStore = tx.objectStore(STORE_ENTRIES);
    const termIndex = entryStore.index(INDEX_NORMALIZED_TERM);
    const readingIndex = entryStore.index(INDEX_NORMALIZED_READING);

    const [termResultsList, readingResultsList] = await Promise.all([
      Promise.all(uniqueTermKeys.map((key) => queryIndexGetAll(termIndex, key))),
      shouldProbeReading
        ? Promise.all(uniqueTermKeys.map((key) => queryIndexGetAll(readingIndex, key)))
        : Promise.resolve([] as DictionaryEntry[][]),
    ]);

    const rowsByTerm = new Map<string, DictionaryEntry[]>();
    const rowsByReading = new Map<string, DictionaryEntry[]>();
    for (let i = 0; i < uniqueTermKeys.length; i++) {
      rowsByTerm.set(uniqueTermKeys[i], termResultsList[i]);
      if (shouldProbeReading) {
        rowsByReading.set(uniqueTermKeys[i], readingResultsList[i] ?? []);
      }
    }

    const matches: DictionaryCandidateMatch[] = [];

    const isLanguageCompatible = (entry: DictionaryEntry): boolean => {
      if (params.sourceLanguage === "auto") return true;
      return entry.sourceLanguage === params.sourceLanguage;
    };

    // 1. Term matches (exact at depth 0, deinflected/lemmatized at depth > 0)
    for (const cand of candidates) {
      const rows = rowsByTerm.get(cand.term);
      if (!rows || rows.length === 0) continue;

      for (const entry of rows) {
        const pack = enabledPacks.get(entry.packId);
        if (!pack) continue;
        if (!isLanguageCompatible(entry)) continue;
        if (!isDictionaryPosCompatible(entry, cand.requiredPos)) continue;

        matches.push({
          entry,
          packName: pack.name,
          packPriority: resolvePackPriority(pack),
          matchType: cand.depth === 0 ? "exact" : "deinflected",
          depth: cand.depth,
          deinflectionSteps: cand.steps,
        });
      }
    }

    // 2. Reading matches for kana-only JP input (e.g. "はし" -> 橋 / 箸 / 端, or "たべなかった" -> 食べる)
    if (shouldProbeReading) {
      for (const cand of candidates) {
        const readingRows = rowsByReading.get(cand.term);
        if (!readingRows || readingRows.length === 0) continue;

        for (const entry of readingRows) {
          const pack = enabledPacks.get(entry.packId);
          if (!pack) continue;
          if (!isLanguageCompatible(entry)) continue;
          if (!isDictionaryPosCompatible(entry, cand.requiredPos)) continue;

          matches.push({
            entry,
            packName: pack.name,
            packPriority: resolvePackPriority(pack),
            matchType: cand.depth === 0 ? "reading" : "deinflected",
            depth: cand.depth,
            deinflectionSteps: cand.steps,
          });
        }
      }
    }

    // Stage 4 Step 2: Cross-pack deduplication by (normalizedTerm, normalizedReading) before
    // homophone grouping (lowest priority wins; ties break alphabetically by packId).
    const dedupedMatches = dedupeCrossPackMatches(matches);

    return rankAndGroupDictionaryMatches(dedupedMatches, undefined, {
      surfaceIsKanaOnly: shouldProbeReading,
    });
  } catch {
    return null;
  }
}

/**
 * Single-transaction batched IndexedDB lookup for the 0-Token Yomitan-style Japanese sentence scanner.
 * - Opens ONE readonly transaction for all candidate substrings in the sentence (sub-15ms).
 * - Never mutates API-savings telemetry (`recordDictionaryHit`).
 * - Safe-default: returns `null` if disabled, unavailable, or on any storage error.
 */
export async function scanJapaneseSentenceAsync(
  text: string,
  options?: { maxWords?: number }
): Promise<SentenceScanResult | null> {
  if (!isBrowser() || !getDictionaryEnabled()) return null;
  if (!hasIndexedDb()) return null;

  const { termKeys, readingKeys } = collectSentenceLookupKeys(text);
  if (termKeys.length === 0 && readingKeys.length === 0) {
    return { words: [], scannedLength: 0, truncated: false };
  }

  try {
    const db = await openDictionaryDb();

    if (!seedCheckDone && !seedInFlightPromise) {
      void ensureStarterSeeded();
    }

    const packsMap = await readAllPackMetas(db);
    const enabledPacks = new Map<string, DictionaryPackMeta>();
    for (const [id, meta] of packsMap.entries()) {
      if (meta.enabled) enabledPacks.set(id, meta);
    }
    if (enabledPacks.size === 0) return null;

    const tx = db.transaction(STORE_ENTRIES, "readonly");
    const entryStore = tx.objectStore(STORE_ENTRIES);
    const termIndex = entryStore.index(INDEX_NORMALIZED_TERM);
    const readingIndex = entryStore.index(INDEX_NORMALIZED_READING);

    const [termResultsList, readingResultsList] = await Promise.all([
      Promise.all(termKeys.map((key) => queryIndexGetAll(termIndex, key))),
      readingKeys.length > 0
        ? Promise.all(readingKeys.map((key) => queryIndexGetAll(readingIndex, key)))
        : Promise.resolve([] as DictionaryEntry[][]),
    ]);

    const rowsByTerm = new Map<string, DictionaryEntry[]>();
    for (let i = 0; i < termKeys.length; i += 1) {
      if (termResultsList[i].length > 0) {
        rowsByTerm.set(termKeys[i], termResultsList[i]);
      }
    }

    const rowsByReading = new Map<string, DictionaryEntry[]>();
    for (let i = 0; i < readingKeys.length; i += 1) {
      if (readingResultsList[i].length > 0) {
        rowsByReading.set(readingKeys[i], readingResultsList[i]);
      }
    }

    return scanJapaneseSentenceWithTables(
      text,
      { rowsByTerm, rowsByReading, enabledPacks },
      options
    );
  } catch {
    return null;
  }
}
