// Pure Ollama Model Catalog (with PC hardware specs per model),
// strict model-name validation, and NDJSON pull progress parser.
// Zero React/DOM dependencies; 100% unit-testable.

export interface OllamaCatalogModel {
  id: string;
  label: string;
  sizeLabel: string;
  specLabel: string;
  description: string;
}

export type RecommendedOllamaModel = OllamaCatalogModel;

export const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";
export const OLLAMA_LIBRARY_URL = "https://ollama.com/library";

export const OLLAMA_MODEL_CATALOG: readonly OllamaCatalogModel[] = Object.freeze([
  {
    id: "qwen2.5:3b",
    label: "Qwen 2.5 3B",
    sizeLabel: "~1.9 GB",
    specLabel: "สเปกแนะนำ: RAM 8 GB+ · VRAM 4 GB+ (หรือ CPU)",
    description: "ขนาดเล็ก กินทรัพยากรน้อย เหมาะกับโน้ตบุ๊กทั่วไปหรือเครื่องไม่มีการ์ดจอแยก",
  },
  {
    id: "gemma3:4b",
    label: "Gemma 3 4B",
    sizeLabel: "~3.3 GB",
    specLabel: "สเปกแนะนำ: RAM 16 GB+ · VRAM 4–6 GB+",
    description: "โมเดลจาก Google แปลญี่ปุ่น/อังกฤษ → ไทยเป็นธรรมชาติและตอบสนองไว",
  },
  {
    id: "qwen2.5:7b",
    label: "Qwen 2.5 7B",
    sizeLabel: "~4.7 GB",
    specLabel: "สเปกแนะนำ: RAM 16 GB+ · VRAM 8 GB+",
    description: "โมเดลขนาดกลาง 7B ควรมีการ์ดจอแยก VRAM 8 GB ขึ้นไปเพื่อให้แปลได้รวดเร็ว",
  },
  {
    id: "gemma3:12b",
    label: "Gemma 3 12B",
    sizeLabel: "~8.1 GB",
    specLabel: "สเปกแนะนำ: RAM 32 GB+ · VRAM 12 GB+",
    description: "โมเดลขนาดใหญ่จาก Google แปลบริบทเกมและนิยายเป็นภาษาไทยละเอียดแม่นยำสูง",
  },
]);

export const RECOMMENDED_OLLAMA_MODELS = OLLAMA_MODEL_CATALOG;

const VALID_OLLAMA_MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/;

/**
 * Strictly validates an Ollama model tag (e.g. `qwen2.5:7b`, `gemma3:4b`).
 * Rejects whitespace, control chars, traversal (`..`), and shell metacharacters.
 */
export function validateOllamaModelName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new Error("ชื่อโมเดล Ollama ไม่ถูกต้อง");
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes("..") ||
    trimmed.includes("//") ||
    !VALID_OLLAMA_MODEL_RE.test(trimmed)
  ) {
    throw new Error("รูปแบบชื่อโมเดล Ollama ไม่ถูกต้อง (ตัวอย่างที่ถูกต้อง: qwen2.5:7b)");
  }
  return trimmed;
}

function normalizeTagForMatch(name: string): string {
  const lower = name.trim().toLowerCase();
  if (!lower) return "";
  return lower.includes(":") ? lower : `${lower}:latest`;
}

export function isOllamaModelInstalled(
  modelId: string,
  installedModels: readonly string[]
): boolean {
  const target = normalizeTagForMatch(modelId);
  if (!target) return false;
  return installedModels.some((m) => normalizeTagForMatch(m) === target);
}

export function formatOllamaPullBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.max(0.1, mb).toFixed(0)} MB`;
}

export function formatOllamaPullStatusThai(rawStatus: string): string {
  const lower = rawStatus.trim().toLowerCase();
  if (!lower) return "กำลังเตรียมดาวน์โหลด...";
  if (lower.includes("pulling manifest")) return "กำลังตรวจสอบข้อมูลโมเดล...";
  if (lower.includes("verifying")) return "กำลังตรวจสอบความถูกต้องไฟล์...";
  if (lower.includes("writing manifest")) return "กำลังบันทึกข้อมูลโมเดล...";
  if (lower.includes("removing")) return "กำลังทำความสะอาดไฟล์ชั่วคราว...";
  if (lower === "success") return "ดาวน์โหลดเสร็จสมบูรณ์!";
  if (lower.startsWith("pulling")) return "กำลังดาวน์โหลดไฟล์โมเดล...";
  return rawStatus;
}

export interface ParsedOllamaPullChunk {
  status: string;
  statusThai: string;
  completed: number | null;
  total: number | null;
  percent: number | null;
  done: boolean;
  error: string | null;
}

export function parseOllamaPullLine(rawLine: string): ParsedOllamaPullChunk | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof obj.error === "string" && obj.error.trim()) {
      return {
        status: "error",
        statusThai: obj.error.trim(),
        completed: null,
        total: null,
        percent: null,
        done: false,
        error: obj.error.trim(),
      };
    }

    const status = typeof obj.status === "string" ? obj.status.trim() : "";
    const total =
      typeof obj.total === "number" && Number.isFinite(obj.total) && obj.total > 0
        ? obj.total
        : null;
    const completed =
      typeof obj.completed === "number" && Number.isFinite(obj.completed) && obj.completed >= 0
        ? obj.completed
        : null;

    let percent: number | null = null;
    if (total !== null && completed !== null) {
      percent = Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
    } else if (status.toLowerCase() === "success") {
      percent = 100;
    }

    return {
      status,
      statusThai: formatOllamaPullStatusThai(status),
      completed,
      total,
      percent,
      done: status.toLowerCase() === "success",
      error: null,
    };
  } catch {
    return null;
  }
}

export type OllamaPullSseEvent =
  | {
      type: "progress";
      status: string;
      statusThai: string;
      completed: number | null;
      total: number | null;
      percent: number | null;
    }
  | { type: "done"; model: string }
  | { type: "error"; message: string };
