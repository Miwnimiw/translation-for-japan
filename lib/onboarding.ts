// Pure First-Time User Experience (FTUE) & Interactive Tutorial state manager.
// Zero React dependencies; safely handles SSR, corrupt storage, and session-only dismissal.

export type OnboardingGoalId = "study" | "ocr" | "game";
export type OnboardingOpenMode = "welcome" | "tutorial";

export interface OnboardingState {
  version: 1;
  dontShowAgain: boolean;
  completed: boolean;
  selectedGoal: OnboardingGoalId;
  completedAt: number | null;
  updatedAt: number;
}

export interface OnboardingGoalOption {
  id: OnboardingGoalId;
  title: string;
  subtitle: string;
  recommendedRoute: "/translation" | "/ocr" | "/screen-translator";
  recommendedLabel: string;
}

export const ONBOARDING_STORAGE_KEY = "kotoba.onboarding.v1";
export const ONBOARDING_SESSION_DISMISSED_KEY = "kotoba.onboarding.sessionDismissed.v1";
export const ONBOARDING_OPEN_EVENT = "kotoba:open-onboarding";

export const DEFAULT_ONBOARDING_STATE: OnboardingState = {
  version: 1,
  dontShowAgain: false,
  completed: false,
  selectedGoal: "study",
  completedAt: null,
  updatedAt: 0,
};

export const ONBOARDING_GOALS: readonly OnboardingGoalOption[] = Object.freeze([
  {
    id: "study",
    title: "แปลข้อความ & เรียนคำศัพท์",
    subtitle: "แปลญี่ปุ่น/อังกฤษ → ไทย พร้อมแยกคำในประโยค 0 Token และทบทวน Flashcards",
    recommendedRoute: "/translation",
    recommendedLabel: "เริ่มแปลข้อความเลย",
  },
  {
    id: "ocr",
    title: "จับภาพหน้าจอ & อ่านมังงะ (OCR)",
    subtitle: "กดคีย์ลัด Ctrl+Shift+E (หรือปุ่มข้างเมาส์) ลากครอบอ่านข้อความพร้อมล้างขยะ OCR อัตโนมัติ",
    recommendedRoute: "/ocr",
    recommendedLabel: "ไปหน้า Text Extractor (OCR)",
  },
  {
    id: "game",
    title: "แปลหน้าจอเกม & Visual Novel",
    subtitle: "เปิด Floating Overlay ลอยทับเกม, Auto-OCR ปักหมุด, Game Hook, AI Streaming และชี้คำ 0 Token",
    recommendedRoute: "/screen-translator",
    recommendedLabel: "เปิด ScreenTranslator แปลเกม",
  },
]);

export const TUTORIAL_STEP_LABELS = [
  "ภาษา & เป้าหมาย",
  "โหมด 0 Token",
  "เลือก AI / แปลฟรี",
  "3 เครื่องมือหลัก",
  "พร้อมเริ่มใช้งาน",
] as const;

export function sanitizeOnboardingState(raw: unknown): OnboardingState {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_ONBOARDING_STATE };
  }
  const obj = raw as Partial<OnboardingState>;
  const selectedGoal: OnboardingGoalId =
    obj.selectedGoal === "ocr" || obj.selectedGoal === "game" ? obj.selectedGoal : "study";

  return {
    version: 1,
    dontShowAgain: Boolean(obj.dontShowAgain),
    completed: Boolean(obj.completed),
    selectedGoal,
    completedAt:
      typeof obj.completedAt === "number" && Number.isFinite(obj.completedAt)
        ? obj.completedAt
        : null,
    updatedAt:
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
  };
}

/**
 * Pure decision helper: determines whether the Welcome Popup should appear automatically.
 * - Never auto-shows if the user ticked "ไม่ขึ้นแสดงหน้านี้อีก" (`dontShowAgain`)
 * - Never auto-shows if the user already completed the tutorial (`completed`)
 * - Never auto-shows again within the same session after clicking skip (`sessionDismissed`)
 */
export function shouldAutoShowOnboarding(
  state: Pick<OnboardingState, "dontShowAgain" | "completed">,
  sessionDismissed: boolean
): boolean {
  if (state.dontShowAgain) return false;
  if (state.completed) return false;
  if (sessionDismissed) return false;
  return true;
}

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function getOnboardingState(): OnboardingState {
  if (!isBrowser()) return { ...DEFAULT_ONBOARDING_STATE };
  try {
    const raw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ONBOARDING_STATE };
    return sanitizeOnboardingState(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ONBOARDING_STATE };
  }
}

export function saveOnboardingState(patch: Partial<OnboardingState>): OnboardingState {
  const current = getOnboardingState();
  const next = sanitizeOnboardingState({
    ...current,
    ...patch,
    updatedAt: Date.now(),
  });
  if (isBrowser()) {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore quota errors */
    }
  }
  return next;
}

export function isOnboardingDismissedForSession(): boolean {
  if (!isBrowser()) return false;
  try {
    return window.sessionStorage.getItem(ONBOARDING_SESSION_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissOnboardingForSession(): void {
  if (!isBrowser()) return;
  try {
    window.sessionStorage.setItem(ONBOARDING_SESSION_DISMISSED_KEY, "1");
  } catch {
    /* ignore */
  }
}

export function resetOnboardingState(): OnboardingState {
  const next: OnboardingState = { ...DEFAULT_ONBOARDING_STATE, updatedAt: Date.now() };
  if (isBrowser()) {
    try {
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY);
      window.sessionStorage.removeItem(ONBOARDING_SESSION_DISMISSED_KEY);
    } catch {
      /* ignore */
    }
  }
  return next;
}

export function dispatchOpenOnboarding(mode: OnboardingOpenMode = "tutorial"): void {
  if (!isBrowser()) return;
  window.dispatchEvent(
    new CustomEvent<{ mode: OnboardingOpenMode }>(ONBOARDING_OPEN_EVENT, {
      detail: { mode },
    })
  );
}
