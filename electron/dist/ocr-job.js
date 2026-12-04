"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createOcrJobManager = createOcrJobManager;
exports.dispatchOcrToLocalServer = dispatchOcrToLocalServer;
function isAbortLikeError(err, signal) {
    if (signal.aborted)
        return true;
    if (err instanceof Error && err.name === "AbortError")
        return true;
    if (typeof err === "object" && err !== null && "name" in err && err.name === "AbortError") {
        return true;
    }
    return false;
}
/**
 * Main-process owner for the single active OCR job and the latest retained crop bytes.
 * Supports hybrid Windows WinRT OCR + Gemini Vision fallback and 1-click AI re-read.
 */
function createOcrJobManager(deps) {
    const now = deps.now ?? (() => Date.now());
    let seq = 0;
    let current = null;
    let retainedCrop = null;
    function cloneSnapshot(snapshot) {
        return {
            ...snapshot,
            hasRetainedCrop: retainedCrop !== null,
        };
    }
    function emit(snapshot) {
        deps.onUpdate(cloneSnapshot(snapshot));
    }
    function startJob(crop, engine = "gemini", options) {
        // Supersede any previous active job cleanly before starting the new one.
        if (current && current.snapshot.status === "running") {
            const prev = current;
            const finishedAt = now();
            prev.snapshot = {
                ...prev.snapshot,
                status: "cancelled",
                finishedAt,
                durationMs: Math.max(0, finishedAt - prev.snapshot.startedAt),
            };
            prev.controller.abort();
            emit(prev.snapshot);
        }
        retainedCrop = {
            buffer: crop.buffer,
            mimeType: crop.mimeType,
            filename: crop.filename,
            width: crop.width,
            height: crop.height,
            capturedAt: crop.capturedAt,
            ...(crop.sha256 ? { sha256: crop.sha256 } : {}),
            ...(crop.dHash ? { dHash: crop.dHash } : {}),
        };
        const controller = new AbortController();
        const id = `ocr_${++seq}_${now()}`;
        const startedAt = now();
        const entry = {
            snapshot: {
                id,
                status: "running",
                engine: options?.forceEngine ?? engine,
                startedAt,
            },
            controller,
        };
        current = entry;
        deps.onPerfMark?.("job_start");
        emit(entry.snapshot);
        void deps
            .dispatch(retainedCrop, controller.signal, options)
            .then((res) => {
            if (current !== entry || controller.signal.aborted || entry.snapshot.status !== "running") {
                return;
            }
            deps.onPerfMark?.("server_response");
            const finishedAt = now();
            const durationMs = Math.max(0, finishedAt - startedAt);
            const resolvedEngine = res.engine ?? entry.snapshot.engine;
            const trimmed = String(res.text || "").trim();
            if (!trimmed) {
                entry.snapshot = {
                    ...entry.snapshot,
                    engine: resolvedEngine,
                    status: "error",
                    finishedAt,
                    durationMs,
                    ...(res.fallbackReason ? { fallbackReason: res.fallbackReason } : {}),
                    error: "ไม่พบข้อความที่อ่านได้ในพื้นที่ที่เลือก กรุณาลองเลือกพื้นที่ใหม่",
                };
                emit(entry.snapshot);
                deps.onPerfFlush?.("ocr_empty");
                return;
            }
            entry.snapshot = {
                ...entry.snapshot,
                engine: resolvedEngine,
                status: "done",
                finishedAt,
                durationMs,
                ...(res.fallbackReason ? { fallbackReason: res.fallbackReason } : {}),
                ...(res.fromCache ? { fromCache: true } : {}),
                ...(res.cacheMatchType ? { cacheMatchType: res.cacheMatchType } : {}),
                result: trimmed,
            };
            emit(entry.snapshot);
        })
            .catch((err) => {
            if (current !== entry ||
                isAbortLikeError(err, controller.signal) ||
                entry.snapshot.status !== "running") {
                return;
            }
            deps.onPerfMark?.("server_response");
            const finishedAt = now();
            const durationMs = Math.max(0, finishedAt - startedAt);
            const message = err instanceof Error && err.message
                ? err.message
                : "เกิดข้อผิดพลาดในการอ่านข้อความ";
            entry.snapshot = {
                ...entry.snapshot,
                status: "error",
                finishedAt,
                durationMs,
                error: message,
            };
            emit(entry.snapshot);
            deps.onPerfFlush?.("ocr_error");
        });
        return cloneSnapshot(entry.snapshot);
    }
    function rereadWithGemini() {
        if (!retainedCrop)
            return null;
        return startJob(retainedCrop, "gemini", { forceEngine: "gemini", bypassCache: true });
    }
    function getCurrentSnapshot() {
        return current ? cloneSnapshot(current.snapshot) : null;
    }
    function cancelCurrentJob() {
        if (!current)
            return null;
        if (current.snapshot.status !== "running") {
            return cloneSnapshot(current.snapshot);
        }
        const target = current;
        const finishedAt = now();
        target.snapshot = {
            ...target.snapshot,
            status: "cancelled",
            finishedAt,
            durationMs: Math.max(0, finishedAt - target.snapshot.startedAt),
        };
        target.controller.abort();
        emit(target.snapshot);
        deps.onPerfFlush?.("ocr_cancelled");
        return cloneSnapshot(target.snapshot);
    }
    function getRetainedCrop() {
        return retainedCrop;
    }
    function clearRetainedCrop() {
        retainedCrop = null;
    }
    function dispose() {
        if (current && current.snapshot.status === "running") {
            const finishedAt = now();
            current.snapshot = {
                ...current.snapshot,
                status: "cancelled",
                finishedAt,
                durationMs: Math.max(0, finishedAt - current.snapshot.startedAt),
            };
            current.controller.abort();
        }
        retainedCrop = null;
    }
    return {
        startJob,
        rereadWithGemini,
        getCurrentSnapshot,
        cancelCurrentJob,
        getRetainedCrop,
        clearRetainedCrop,
        dispose,
    };
}
/**
 * Dispatches raw crop bytes as multipart/form-data to the local Next.js `/api/ocr` endpoint.
 * Never Base64-encodes over IPC; propagates AbortSignal directly to HTTP fetch.
 */
async function dispatchOcrToLocalServer(endpointUrl, crop, signal) {
    const formData = new FormData();
    const blob = new Blob([new Uint8Array(crop.buffer)], { type: crop.mimeType });
    formData.append("image", blob, crop.filename);
    const response = await fetch(endpointUrl, {
        method: "POST",
        body: formData,
        signal,
    });
    let data = null;
    try {
        data = (await response.json());
    }
    catch {
        data = null;
    }
    if (!response.ok) {
        const errMsg = (typeof data?.error === "object" && data.error && typeof data.error.message === "string"
            ? data.error.message
            : null) ||
            (typeof data?.error === "string" ? data.error : null) ||
            (typeof data?.message === "string" ? data.message : null) ||
            "อ่านข้อความไม่สำเร็จ";
        throw new Error(errMsg);
    }
    return {
        text: typeof data?.text === "string" ? data.text.trim() : "",
        httpStatus: response.status,
        engine: "gemini",
    };
}
//# sourceMappingURL=ocr-job.js.map