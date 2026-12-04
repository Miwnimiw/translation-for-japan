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
exports.OCR_CACHE_TTL_MS = exports.OCR_CACHE_MAX_ENTRIES = exports.OCR_CACHE_VERSION = void 0;
exports.createPersistentOcrCache = createPersistentOcrCache;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const image_hash_1 = require("./image-hash");
exports.OCR_CACHE_VERSION = 1;
exports.OCR_CACHE_MAX_ENTRIES = 200;
exports.OCR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
function isValidEntry(raw) {
    if (typeof raw !== "object" || raw === null)
        return false;
    const e = raw;
    return (typeof e.sha256 === "string" &&
        typeof e.dHash === "string" &&
        typeof e.width === "number" &&
        Number.isFinite(e.width) &&
        e.width > 0 &&
        typeof e.height === "number" &&
        Number.isFinite(e.height) &&
        e.height > 0 &&
        typeof e.text === "string" &&
        e.text.trim().length > 0 &&
        (e.engine === "windows" || e.engine === "gemini") &&
        typeof e.createdAt === "number" &&
        Number.isFinite(e.createdAt) &&
        typeof e.lastHitAt === "number" &&
        Number.isFinite(e.lastHitAt));
}
function createPersistentOcrCache(options) {
    const filePath = options?.filePath;
    const maxEntries = options?.maxEntries ?? exports.OCR_CACHE_MAX_ENTRIES;
    const ttlMs = options?.ttlMs ?? exports.OCR_CACHE_TTL_MS;
    const maxHammingDistance = options?.maxHammingDistance ?? image_hash_1.DEFAULT_MAX_HAMMING_DISTANCE;
    const now = options?.now ?? (() => Date.now());
    let entries = [];
    function pruneExpired() {
        const cutoff = now() - ttlMs;
        const before = entries.length;
        entries = entries.filter((e) => e.createdAt >= cutoff);
        return entries.length !== before;
    }
    function persist() {
        if (!filePath)
            return;
        try {
            const dir = path.dirname(filePath);
            fs.mkdirSync(dir, { recursive: true });
            const payload = {
                version: exports.OCR_CACHE_VERSION,
                entries,
            };
            const tmpPath = `${filePath}.tmp`;
            fs.writeFileSync(tmpPath, JSON.stringify(payload), "utf-8");
            try {
                fs.renameSync(tmpPath, filePath);
            }
            catch {
                fs.writeFileSync(filePath, JSON.stringify(payload), "utf-8");
                try {
                    fs.unlinkSync(tmpPath);
                }
                catch {
                    // ignore cleanup failure
                }
            }
        }
        catch {
            // Never break OCR flow on disk write errors.
        }
    }
    function loadFromDisk() {
        if (!filePath)
            return;
        try {
            if (!fs.existsSync(filePath))
                return;
            const raw = fs.readFileSync(filePath, "utf-8");
            const parsed = JSON.parse(raw);
            if (parsed?.version !== exports.OCR_CACHE_VERSION || !Array.isArray(parsed.entries))
                return;
            entries = parsed.entries.filter(isValidEntry).slice(0, maxEntries);
            pruneExpired();
        }
        catch {
            entries = [];
        }
    }
    loadFromDisk();
    function lookup(query) {
        const pruned = pruneExpired();
        // 1. Exact SHA-256 match
        if (query.sha256) {
            const exactIdx = entries.findIndex((e) => e.sha256 === query.sha256);
            if (exactIdx >= 0) {
                const hit = entries[exactIdx];
                const updated = { ...hit, lastHitAt: now() };
                entries = [updated, ...entries.filter((_, i) => i !== exactIdx)];
                persist();
                return { entry: updated, matchType: "exact", hammingDistance: 0 };
            }
        }
        // 2. Perceptual 64-bit dHash match with strict Hamming distance & aspect-ratio guard
        if (query.dHash && /^[0-9a-f]{16}$/i.test(query.dHash)) {
            let bestIdx = -1;
            let bestDist = maxHammingDistance + 1;
            let bestLastHit = -1;
            for (let i = 0; i < entries.length; i++) {
                const candidate = entries[i];
                if (!(0, image_hash_1.areDimensionsCompatible)(query.width, query.height, candidate.width, candidate.height)) {
                    continue;
                }
                const dist = (0, image_hash_1.hammingDistanceHex64)(query.dHash, candidate.dHash);
                if (dist <= maxHammingDistance &&
                    (dist < bestDist || (dist === bestDist && candidate.lastHitAt > bestLastHit))) {
                    bestIdx = i;
                    bestDist = dist;
                    bestLastHit = candidate.lastHitAt;
                }
            }
            if (bestIdx >= 0) {
                const hit = entries[bestIdx];
                const updated = { ...hit, lastHitAt: now() };
                entries = [updated, ...entries.filter((_, i) => i !== bestIdx)];
                persist();
                return { entry: updated, matchType: "perceptual", hammingDistance: bestDist };
            }
        }
        if (pruned)
            persist();
        return null;
    }
    function store(input) {
        const trimmed = input.text.trim();
        if (!trimmed)
            return;
        if (input.width <= 0 || input.height <= 0)
            return;
        pruneExpired();
        const ts = now();
        const nextEntry = {
            sha256: input.sha256,
            dHash: input.dHash,
            width: input.width,
            height: input.height,
            text: trimmed,
            engine: input.engine,
            createdAt: ts,
            lastHitAt: ts,
        };
        const deduped = entries.filter((e) => {
            if (input.sha256 && e.sha256 === input.sha256)
                return false;
            if (input.dHash &&
                e.dHash === input.dHash &&
                (0, image_hash_1.areDimensionsCompatible)(input.width, input.height, e.width, e.height)) {
                return false;
            }
            return true;
        });
        entries = [nextEntry, ...deduped].slice(0, maxEntries);
        persist();
    }
    function clear() {
        entries = [];
        persist();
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