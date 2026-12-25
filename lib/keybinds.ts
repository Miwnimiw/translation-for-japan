// Pure, SSR-safe, Minecraft-style customizable keybind engine for Kotoba.
// Uses physical key codes (`KeyboardEvent.code`) so shortcuts work reliably
// even when Windows keyboard layout is switched to Thai or Japanese IME.

export type KeybindActionId =
  | "captureScreen"
  | "toggleWindow"
  | "openSettings"
  | "navTranslation"
  | "navOcr"
  | "navSaved"
  | "navFlashcards"
  | "flashcardFlip"
  | "flashcardNext"
  | "flashcardPrev"
  | "flashcardMarkKnown";

export type GlobalKeybindActionId = "captureScreen" | "toggleWindow";
export type KeybindScope = "global" | "app" | "flashcards";
export type KeybindGroupId = "global" | "navigation" | "flashcards";

export interface KeybindActionDefinition {
  id: KeybindActionId;
  group: KeybindGroupId;
  scope: KeybindScope;
  label: string;
  description: string;
  defaultAccelerator: string;
}

export type KeybindMap = Record<KeybindActionId, string>;

export const KEYBINDS_STORAGE_KEY = "kotoba.keybinds.v1";
export const KEYBINDS_CHANGED_EVENT = "kotoba:keybinds-changed";

export const KEYBIND_ACTIONS: readonly KeybindActionDefinition[] = Object.freeze([
  {
    id: "captureScreen",
    group: "global",
    scope: "global",
    label: "จับข้อความจากหน้าจอ (OCR)",
    description: "เปิดกรอบลากครอบข้อความจากแอปหรือเกมใดก็ได้บน Windows",
    defaultAccelerator: "CommandOrControl+Shift+E",
  },
  {
    id: "toggleWindow",
    group: "global",
    scope: "global",
    label: "เปิด / ซ่อนหน้าต่าง Kotoba",
    description: "เรียกหรือย่อหน้าต่าง Kotoba ทันทีจากแอปอื่น (Windows Desktop)",
    defaultAccelerator: "",
  },
  {
    id: "openSettings",
    group: "navigation",
    scope: "app",
    label: "เปิด / ปิดหน้าต่าง Settings",
    description: "สลับเปิดหรือปิดป๊อปอัปการตั้งค่าได้จากทุกหน้า",
    defaultAccelerator: "CommandOrControl+,",
  },
  {
    id: "navTranslation",
    group: "navigation",
    scope: "app",
    label: "ไปหน้า Translation",
    description: "สลับไปยังหน้าแปลข้อความและวิเคราะห์คำศัพท์",
    defaultAccelerator: "Alt+1",
  },
  {
    id: "navOcr",
    group: "navigation",
    scope: "app",
    label: "ไปหน้า Text Extractor (OCR)",
    description: "สลับไปยังหน้าจับภาพและอัปโหลดรูปภาพ OCR",
    defaultAccelerator: "Alt+2",
  },
  {
    id: "navSaved",
    group: "navigation",
    scope: "app",
    label: "ไปหน้า Saved Text",
    description: "สลับไปยังคลังข้อความที่บันทึกไว้",
    defaultAccelerator: "Alt+3",
  },
  {
    id: "navFlashcards",
    group: "navigation",
    scope: "app",
    label: "ไปหน้า Flashcards",
    description: "สลับไปยังหน้าบัตรคำทบทวน",
    defaultAccelerator: "Alt+4",
  },
  {
    id: "flashcardFlip",
    group: "flashcards",
    scope: "flashcards",
    label: "พลิกการ์ดดูคำตอบ",
    description: "พลิกดูด้านหน้า/ด้านหลังของบัตรคำในหน้า Flashcards",
    defaultAccelerator: "Space",
  },
  {
    id: "flashcardNext",
    group: "flashcards",
    scope: "flashcards",
    label: "การ์ดถัดไป",
    description: "เลื่อนไปบัตรคำใบถัดไปในหน้า Flashcards",
    defaultAccelerator: "Right",
  },
  {
    id: "flashcardPrev",
    group: "flashcards",
    scope: "flashcards",
    label: "การ์ดก่อนหน้า",
    description: "ย้อนกลับไปบัตรคำใบก่อนหน้าในหน้า Flashcards",
    defaultAccelerator: "Left",
  },
  {
    id: "flashcardMarkKnown",
    group: "flashcards",
    scope: "flashcards",
    label: "ทำเครื่องหมาย “จำได้แล้ว”",
    description: "สลับสถานะจำได้แล้ว / ยังไม่จำ บนบัตรคำปัจจุบัน",
    defaultAccelerator: "K",
  },
]);

export const KEYBIND_ACTION_MAP: Readonly<Record<KeybindActionId, KeybindActionDefinition>> =
  Object.freeze(
    KEYBIND_ACTIONS.reduce(
      (acc, item) => {
        acc[item.id] = item;
        return acc;
      },
      {} as Record<KeybindActionId, KeybindActionDefinition>
    )
  );

export const DEFAULT_KEYBINDS: Readonly<KeybindMap> = Object.freeze(
  KEYBIND_ACTIONS.reduce(
    (acc, item) => {
      acc[item.id] = item.defaultAccelerator;
      return acc;
    },
    {} as KeybindMap
  )
);

// ─── Recording State Guard (shared between KeybindSettings & global listeners) ───
let recordingActive = false;

export function setKeybindRecordingActive(active: boolean): void {
  recordingActive = Boolean(active);
}

export function isKeybindRecordingActive(): boolean {
  return recordingActive;
}

// ─── Physical KeyboardEvent.code <-> Electron Accelerator Key Mapping ─────────
const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
]);

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "OS"]);

const SPECIAL_CODE_TO_ACCEL: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  Enter: "Return",
  NumpadEnter: "Return",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  PrintScreen: "PrintScreen",
  Pause: "Pause",
  ScrollLock: "Scrolllock",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Comma: ",",
  Period: ".",
  Slash: "/",
  NumpadAdd: "numadd",
  NumpadSubtract: "numsub",
  NumpadMultiply: "nummult",
  NumpadDivide: "numdiv",
  NumpadDecimal: "numdec",
};

const STANDALONE_GLOBAL_KEYS = new Set([
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "F13",
  "F14",
  "F15",
  "F16",
  "F17",
  "F18",
  "F19",
  "F20",
  "F21",
  "F22",
  "F23",
  "F24",
  "Insert",
  "PrintScreen",
  "Pause",
  "Scrolllock",
]);

const RESERVED_DANGEROUS_ACCELERATORS = new Set([
  "Alt+F4",
  "CommandOrControl+Alt+Delete",
  "CommandOrControl+Shift+Escape",
]);

const DISPLAY_KEY_LABELS: Record<string, string> = {
  CommandOrControl: "Ctrl",
  Control: "Ctrl",
  Ctrl: "Ctrl",
  Super: "Win",
  Meta: "Win",
  Return: "Enter",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  Space: "Space",
  Escape: "Esc",
  Delete: "Del",
  Insert: "Ins",
  PageUp: "PgUp",
  PageDown: "PgDn",
  PrintScreen: "PrtSc",
  Scrolllock: "ScrLk",
  numadd: "Num+",
  numsub: "Num-",
  nummult: "Num*",
  numdiv: "Num/",
  numdec: "Num.",
};

export interface KeyboardEventLike {
  code?: string;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Extracts the main (non-modifier) Electron accelerator key token from a KeyboardEvent,
 * preferring physical `e.code` so Thai/Japanese keyboard layouts work identically to English.
 */
export function keyboardEventToMainKey(e: KeyboardEventLike): string | null {
  const code = typeof e.code === "string" ? e.code : "";
  const key = typeof e.key === "string" ? e.key : "";

  if (MODIFIER_CODES.has(code) || MODIFIER_KEYS.has(key)) {
    return null;
  }
  if (code === "Escape" || key === "Escape") {
    return null;
  }

  // Physical A-Z
  if (/^Key([A-Z])$/.test(code)) {
    return code.slice(3);
  }
  // Physical top-row 0-9
  if (/^Digit([0-9])$/.test(code)) {
    return code.slice(5);
  }
  // Physical Numpad 0-9
  if (/^Numpad([0-9])$/.test(code)) {
    return `num${code.slice(6)}`;
  }
  // Function keys F1-F24
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
    return code;
  }
  if (Object.prototype.hasOwnProperty.call(SPECIAL_CODE_TO_ACCEL, code)) {
    return SPECIAL_CODE_TO_ACCEL[code];
  }

  // Fallback for synthetic events without `code`
  if (/^[a-zA-Z0-9]$/.test(key)) {
    return key.toUpperCase();
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) {
    return key;
  }
  if (key === " ") return "Space";
  if (key === "ArrowUp") return "Up";
  if (key === "ArrowDown") return "Down";
  if (key === "ArrowLeft") return "Left";
  if (key === "ArrowRight") return "Right";
  if (key === "Enter") return "Return";
  if (",./;'-=[]\\`".includes(key) && key.length === 1) return key;

  return null;
}

/**
 * Converts a live KeyboardEvent into a canonical Electron accelerator string
 * (e.g. `"CommandOrControl+Shift+E"`, `"F8"`, `"Space"`), or `null` if only modifiers were pressed.
 */
export function keyboardEventToAccelerator(e: KeyboardEventLike): string | null {
  const mainKey = keyboardEventToMainKey(e);
  if (!mainKey) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("CommandOrControl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(mainKey);

  return parts.join("+");
}

/**
 * Formats currently held modifier keys for live preview while recording (e.g. `"Ctrl + Shift + ..."`).
 */
export function formatHeldModifiers(e: KeyboardEventLike): string {
  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  return mods.length > 0 ? `${mods.join(" + ")} + ...` : "กดปุ่มที่ต้องการ...";
}

/**
 * Normalizes a raw accelerator string into canonical token order (`CommandOrControl+Alt+Shift+<Key>`).
 * Returns `""` for empty/unbound values.
 */
export function normalizeAccelerator(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const rawParts = trimmed
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return "";

  let hasCtrl = false;
  let hasAlt = false;
  let hasShift = false;
  let hasSuper = false;
  let mainKey: string | null = null;

  for (const part of rawParts) {
    const lower = part.toLowerCase();
    if (lower === "commandorcontrol" || lower === "cmdorctrl" || lower === "ctrl" || lower === "control" || lower === "command" || lower === "cmd") {
      hasCtrl = true;
    } else if (lower === "alt" || lower === "option") {
      hasAlt = true;
    } else if (lower === "shift") {
      hasShift = true;
    } else if (lower === "super" || lower === "meta" || lower === "win") {
      hasSuper = true;
    } else if (/^[a-z]$/.test(lower)) {
      mainKey = lower.toUpperCase();
    } else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) {
      mainKey = lower.toUpperCase();
    } else if (lower === "arrowup" || lower === "up") {
      mainKey = "Up";
    } else if (lower === "arrowdown" || lower === "down") {
      mainKey = "Down";
    } else if (lower === "arrowleft" || lower === "left") {
      mainKey = "Left";
    } else if (lower === "arrowright" || lower === "right") {
      mainKey = "Right";
    } else if (lower === "space" || lower === "spacebar") {
      mainKey = "Space";
    } else if (lower === "enter" || lower === "return") {
      mainKey = "Return";
    } else {
      mainKey = part;
    }
  }

  if (!mainKey) return "";
  const out: string[] = [];
  if (hasCtrl) out.push("CommandOrControl");
  if (hasAlt) out.push("Alt");
  if (hasShift) out.push("Shift");
  if (hasSuper) out.push("Super");
  out.push(mainKey);
  return out.join("+");
}

/**
 * Formats an accelerator string into a clean user-facing label (e.g. `"Ctrl + Shift + E"`).
 */
export function formatAcceleratorForDisplay(accelerator: string, compact = false): string {
  const normalized = normalizeAccelerator(accelerator);
  if (!normalized) return "ไม่ได้ตั้ง";

  const labels = normalized.split("+").map((token) => {
    if (Object.prototype.hasOwnProperty.call(DISPLAY_KEY_LABELS, token)) {
      return DISPLAY_KEY_LABELS[token];
    }
    if (/^num[0-9]$/.test(token)) {
      return `Num${token.slice(3)}`;
    }
    return token;
  });

  return labels.join(compact ? "+" : " + ");
}

export interface KeybindValidationResult {
  ok: boolean;
  normalized: string;
  error?: string;
}

/**
 * Validates whether an accelerator is safe and legal for a given action scope.
 * Empty string `""` is always valid (means unbound / disabled).
 */
export function validateKeybind(
  actionId: KeybindActionId,
  rawAccelerator: string
): KeybindValidationResult {
  const action = KEYBIND_ACTION_MAP[actionId];
  if (!action) {
    return { ok: false, normalized: "", error: "ไม่พบคำสั่งที่ต้องการตั้งคีย์ลัด" };
  }

  if (typeof rawAccelerator === "string" && rawAccelerator.trim() === "") {
    return { ok: true, normalized: "" };
  }

  const normalized = normalizeAccelerator(rawAccelerator);
  if (!normalized) {
    return {
      ok: false,
      normalized: "",
      error: "กรุณากดปุ่มหลักร่วมด้วย (ไม่สามารถใช้เฉพาะ Ctrl / Alt / Shift อย่างเดียวได้)",
    };
  }

  if (RESERVED_DANGEROUS_ACCELERATORS.has(normalized)) {
    return {
      ok: false,
      normalized,
      error: `ไม่อนุญาตให้ใช้คีย์ลัดระบบ (${formatAcceleratorForDisplay(normalized)})`,
    };
  }

  const parts = normalized.split("+");
  const mainKey = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  const hasCtrlOrAlt =
    modifiers.includes("CommandOrControl") ||
    modifiers.includes("Alt") ||
    modifiers.includes("Super");

  // Global OS shortcuts hijack keys across every Windows app & game:
  // disallow bare printable keys or Shift-only printable keys so users cannot break typing.
  if (action.scope === "global") {
    if (!hasCtrlOrAlt && !STANDALONE_GLOBAL_KEYS.has(mainKey)) {
      return {
        ok: false,
        normalized,
        error:
          "คีย์ลัดระดับระบบ (Global) ต้องกดร่วมกับ Ctrl หรือ Alt (เช่น Ctrl+Shift+E, Alt+Q) หรือใช้ปุ่มฟังก์ชัน F1–F12",
      };
    }
  }

  return { ok: true, normalized };
}

/**
 * Checks if a live browser KeyboardEvent matches the configured canonical accelerator.
 */
export function matchesKeyboardEvent(e: KeyboardEventLike, accelerator: string): boolean {
  const target = normalizeAccelerator(accelerator);
  if (!target) return false;
  const pressed = keyboardEventToAccelerator(e);
  if (!pressed) return false;
  return pressed === target;
}

/**
 * Checks if two actions can conflict when sharing the same accelerator.
 * Global actions conflict with everything; app-wide actions conflict with everything;
 * flashcards-only actions conflict with other flashcards/app/global actions.
 */
function scopesCanConflict(a: KeybindScope, b: KeybindScope): boolean {
  if (a === "global" || b === "global") return true;
  if (a === "app" || b === "app") return true;
  return a === b;
}

/**
 * Detects duplicate/conflicting keybinds and returns a map of each conflicting ActionId
 * to the list of other ActionIds sharing the same accelerator.
 */
export function detectKeybindConflicts(
  map: KeybindMap
): Partial<Record<KeybindActionId, KeybindActionId[]>> {
  const conflicts: Partial<Record<KeybindActionId, KeybindActionId[]>> = {};
  const entries = KEYBIND_ACTIONS.map((def) => ({
    def,
    acc: normalizeAccelerator(map[def.id]),
  })).filter((entry) => entry.acc.length > 0);

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (a.acc === b.acc && scopesCanConflict(a.def.scope, b.def.scope)) {
        conflicts[a.def.id] = [...(conflicts[a.def.id] ?? []), b.def.id];
        conflicts[b.def.id] = [...(conflicts[b.def.id] ?? []), a.def.id];
      }
    }
  }

  return conflicts;
}

/**
 * Returns true if the keyboard event target is a text-editable input where in-app
 * single-key or non-Ctrl shortcuts should not fire.
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}

// ─── Storage Persistence (localStorage + Live Change Event) ──────────────────
function getSafeStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getKeybinds(): KeybindMap {
  const defaults: KeybindMap = { ...DEFAULT_KEYBINDS };
  const storage = getSafeStorage();
  if (!storage) return defaults;

  try {
    const raw = storage.getItem(KEYBINDS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    for (const def of KEYBIND_ACTIONS) {
      if (typeof rec[def.id] === "string") {
        const val = rec[def.id] as string;
        const checked = validateKeybind(def.id, val);
        if (checked.ok) {
          defaults[def.id] = checked.normalized;
        }
      }
    }
  } catch {
    // Corrupt payload safely falls back to defaults
  }

  return defaults;
}

function emitKeybindsChanged(map: KeybindMap): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(KEYBINDS_CHANGED_EVENT, { detail: map }));
  } catch {
    // ignore
  }
}

export function saveKeybinds(patch: Partial<KeybindMap>): KeybindMap {
  const current = getKeybinds();
  const next: KeybindMap = { ...current };

  for (const def of KEYBIND_ACTIONS) {
    if (typeof patch[def.id] === "string") {
      const checked = validateKeybind(def.id, patch[def.id] as string);
      if (checked.ok) {
        next[def.id] = checked.normalized;
      }
    }
  }

  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }

  emitKeybindsChanged(next);
  return next;
}

export function resetKeybind(actionId: KeybindActionId): KeybindMap {
  return saveKeybinds({ [actionId]: DEFAULT_KEYBINDS[actionId] });
}

export function resetAllKeybinds(): KeybindMap {
  return saveKeybinds({ ...DEFAULT_KEYBINDS });
}

/**
 * Subscribes to live keybind changes in the current window (plus cross-tab `storage` events).
 */
export function subscribeKeybinds(listener: (next: KeybindMap) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<KeybindMap>).detail;
    listener(detail ?? getKeybinds());
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEYBINDS_STORAGE_KEY) {
      listener(getKeybinds());
    }
  };
  window.addEventListener(KEYBINDS_CHANGED_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(KEYBINDS_CHANGED_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
