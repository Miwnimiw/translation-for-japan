"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createCapturePerfRecorder = createCapturePerfRecorder;
const perf_hooks_1 = require("perf_hooks");
/**
 * Lightweight monotonic telemetry recorder for Text Extractor capture & OCR stages.
 * Active only when `isEnabled()` is true (`KOTOBA_PERF=1` or `!app.isPackaged`).
 * Emits one structured line per capture containing only label and ms deltas since `hotkey`.
 * Never logs image data, OCR text, file paths, or secrets.
 */
function createCapturePerfRecorder(isEnabled) {
    let originMs = null;
    let marks = {};
    function reset() {
        originMs = null;
        marks = {};
    }
    function mark(name) {
        if (!isEnabled())
            return;
        const now = perf_hooks_1.performance.now();
        if (name === "hotkey" || originMs === null) {
            originMs = now;
            marks = { [name]: 0 };
            return;
        }
        marks[name] = Math.round((now - originMs) * 10) / 10;
    }
    function flush(label) {
        if (!isEnabled() || originMs === null) {
            reset();
            return;
        }
        const payload = { label, marks: { ...marks } };
        reset();
        console.log("[Kotoba Perf]", JSON.stringify(payload));
    }
    function logMetric(tag, metrics) {
        if (!isEnabled())
            return;
        console.log(`[Kotoba Perf][${tag}]`, JSON.stringify(metrics));
    }
    return { mark, flush, logMetric, reset };
}
//# sourceMappingURL=perf.js.map