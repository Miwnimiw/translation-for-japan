"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.OCR_CACHE_MAX_TEXT_LENGTH = exports.OCR_CACHE_TTL_MS = exports.OCR_CACHE_MAX_ENTRIES = exports.OCR_CACHE_VERSION = void 0;
exports.createPersistentOcrCache = createPersistentOcrCache;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const image_hash_1 = require("./image-hash");
/**
 * Schema v2:
 * - Exact SHA-256 matching only (`PERCEPTUAL_MATCHING_ENABLED === false`, see Stage 2 measurements:
 *   64-bit dHash had 4,116 false matches <= 3 bits across 11,352 different-sentence Japanese pairs;
 *   256-bit dHash and 48x16 MAD also overlapped same-sentence perturbations).
 * - Composite cache key includes: sha256 + engine + language + route + modelVersion (+ dimension guard).
 * - Legacy v1 entries are silently dropped on read (no migration).
 */
exports.OCR_CACHE_VERSION = 2;
exports.OCR_CACHE_MAX_ENTRIES = 200;
exports.OCR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
exports.OCR_CACHE_MAX_TEXT_LENGTH = 4000;
function normalizeKeyPart(value) {
    return typeof value === "string" ? value.trim() : "";
}
function isSameCompositeKey(a, b) {
    return (a.sha256 === b.sha256 &&
        a.engine === b.engine &&
        a.language === b.language &&
        a.route === b.route &&
        a.modelVersion === b.modelVersion);
}
function isValidEntry(raw) {
    if (typeof raw !== "object" || raw === null)
        return false;
    const e = raw;
    return (typeof e.sha256 === "string" &&
        e.sha256.trim().length > 0 &&
        typeof e.width === "number" &&
        Number.isFinite(e.width) &&
        e.width > 0 &&
        typeof e.height === "number" &&
        Number.isFinite(e.height) &&
        e.height > 0 &&
        typeof e.text === "string" &&
        e.text.trim().length > 0 &&
        e.text.trim().length <= exports.OCR_CACHE_MAX_TEXT_LENGTH &&
        (e.engine === "windows" || e.engine === "gemini") &&
        typeof e.language === "string" &&
        e.language.trim().length > 0 &&
        (e.route === "normal" || e.route === "vertical") &&
        typeof e.modelVersion === "string" &&
        e.modelVersion.trim().length > 0 &&
        typeof e.createdAt === "number" &&
        Number.isFinite(e.createdAt) &&
        typeof e.lastHitAt === "number" &&
        Number.isFinite(e.lastHitAt));
}
function createPersistentOcrCache(options) {
    const filePath = options?.filePath;
    const maxEntries = options?.maxEntries ?? exports.OCR_CACHE_MAX_ENTRIES;
    const ttlMs = options?.ttlMs ?? exports.OCR_CACHE_TTL_MS;
    const maxTextLength = options?.maxTextLength ?? exports.OCR_CACHE_MAX_TEXT_LENGTH;
    const now = options?.now ?? (() => Date.now());
    let entries = [];
    let writeSeq = 0;
    let isPersisting = false;
    let persistPending = false;
    function pruneExpired() {
        const cutoff = now() - ttlMs;
        const before = entries.length;
        entries = entries.filter((e) => e.createdAt >= cutoff);
        if (entries.length > maxEntries) {
            entries = entries.slice(0, maxEntries);
            return true;
        }
        return entries.length !== before;
    }
    function writeAtomically(payloadJson) {
        if (!filePath)
            return true;
        const dir = path.dirname(filePath);
        fs.mkdirSync(dir, { recursive: true });
        const tmpPath = `${filePath}.${process.pid}.${++writeSeq}.tmp`;
        try {
            fs.writeFileSync(tmpPath, payloadJson, "utf-8");
            fs.renameSync(tmpPath, filePath);
            return true;
        }
        catch {
            try {
                if (fs.existsSync(tmpPath)) {
                    fs.unlinkSync(tmpPath);
                }
            }
            catch {
                // ignore tmp cleanup failure
            }
            return false;
        }
    }
    // Serializes overlapping writes and uses unique tmp files + atomic rename.
    function persist() {
        if (!filePath)
            return true;
        if (isPersisting) {
            persistPending = true;
            return true;
        }
        isPersisting = true;
        let ok = true;
        try {
            do {
                persistPending = false;
                const snapshot = {
                    version: exports.OCR_CACHE_VERSION,
                    entries: entries.map((e) => ({
                        sha256: e.sha256,
                        width: e.width,
                        height: e.height,
                        text: e.text,
                        engine: e.engine,
                        language: e.language,
                        route: e.route,
                        modelVersion: e.modelVersion,
                        createdAt: e.createdAt,
                        lastHitAt: e.lastHitAt,
                    })),
                };
                ok = writeAtomically(JSON.stringify(snapshot));
            } while (persistPending);
        }
        catch {
            ok = false;
        }
        finally {
            isPersisting = false;
        }
        return ok;
    }
    function loadFromDisk() {
        if (!filePath)
            return;
        try {
            if (!fs.existsSync(filePath))
                return;
            const raw = fs.readFileSync(filePath, "utf-8");
            const parsed = JSON.parse(raw);
            // Drop legacy v1 or malformed files silently (no migration).
            if (parsed?.version !== exports.OCR_CACHE_VERSION || !Array.isArray(parsed.entries)) {
                entries = [];
                return;
            }
            entries = parsed.entries
                .filter((item) => isValidEntry(item) && item.text.trim().length <= maxTextLength)
                .slice(0, maxEntries);
            pruneExpired();
        }
        catch {
            entries = [];
        }
    }
    loadFromDisk();
    function lookup(query) {
        const pruned = pruneExpired();
        const sha256 = normalizeKeyPart(query.sha256 ?? "");
        const language = normalizeKeyPart(query.language);
        const modelVersion = normalizeKeyPart(query.modelVersion);
        if (!sha256 || !language || !modelVersion || query.width <= 0 || query.height <= 0) {
            if (pruned)
                persist();
            return null;
        }
        // Exact SHA-256 + engine + language + route + modelVersion + dimension guard.
        // Perceptual matching is disabled (`PERCEPTUAL_MATCHING_ENABLED === false`).
        void image_hash_1.PERCEPTUAL_MATCHING_ENABLED;
        const exactIdx = entries.findIndex((e) => isSameCompositeKey(e, {
            sha256,
            engine: query.engine,
            language,
            route: query.route,
            modelVersion,
        }) && (0, image_hash_1.areDimensionsCompatible)(query.width, query.height, e.width, e.height));
        if (exactIdx >= 0) {
            const hit = entries[exactIdx];
            const updated = { ...hit, lastHitAt: now() };
            entries = [updated, ...entries.filter((_, i) => i !== exactIdx)];
            persist();
            return { entry: updated, matchType: "exact", hammingDistance: 0 };
        }
        if (pruned)
            persist();
        return null;
    }
    function store(input, storeOptions) {
        const sha256 = normalizeKeyPart(input.sha256);
        const language = normalizeKeyPart(input.language);
        const modelVersion = normalizeKeyPart(input.modelVersion);
        const trimmed = typeof input.text === "string" ? input.text.trim() : "";
        if (!sha256 ||
            !language ||
            !modelVersion ||
            !trimmed ||
            trimmed.length > maxTextLength ||
            input.width <= 0 ||
            input.height <= 0 ||
            (input.engine !== "windows" && input.engine !== "gemini") ||
            (input.route !== "normal" && input.route !== "vertical")) {
            return false;
        }
        pruneExpired();
        const ts = now();
        const nextEntry = {
            sha256,
            width: input.width,
            height: input.height,
            text: trimmed,
            engine: input.engine,
            language,
            route: input.route,
            modelVersion,
            createdAt: ts,
            lastHitAt: ts,
        };
        const deduped = entries.filter((e) => {
            if (isSameCompositeKey(e, nextEntry)) {
                return false;
            }
            if (storeOptions?.overwriteSameCrop && e.sha256 === sha256 && e.route === input.route) {
                return false;
            }
            return true;
        });
        entries = [nextEntry, ...deduped].slice(0, maxEntries);
        return persist();
    }
    function clear() {
        entries = [];
        if (!filePath)
            return true;
        try {
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
            }
            return true;
        }
        catch {
            return persist();
        }
    }
    return {
        lookup,
        store,
        clear,
        size: () => entries.length,
        getEntries: () => entries.map((e) => ({ ...e })),
    };
}
//# sourceMappingURL=ocr-cache.js.map