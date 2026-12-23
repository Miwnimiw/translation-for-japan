// Single source of truth for Kotoba Settings categories derived directly from
// the existing GIF filenames in `gif-refs/` (no duplicated assets, no invented categories).

export type SettingsCategoryId =
  | "language"
  | "personalization"
  | "gemini"
  | "local-cloud"
  | "desktop"
  | "data";

export interface SettingsCategoryDefinition {
  id: SettingsCategoryId;
  group: 1 | 2 | 3;
  gifFileName: string;
  iconUrl: string;
  label: string;
  subtitle: string;
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryDefinition[] = Object.freeze([
  {
    id: "language",
    group: 1,
    gifFileName: "ภาษาเริ่มต้น.gif",
    iconUrl: "/api/settings-icon/language",
    label: "ภาษาเริ่มต้น",
    subtitle: "เลือกภาษาต้นทางหลัก (Japanese / English)",
  },
  {
    id: "personalization",
    group: 1,
    gifFileName: "Personalization   Motion & Animation.gif",
    iconUrl: "/api/settings-icon/personalization",
    label: "Personalization · Motion & Animation",
    subtitle: "สีธีม, พื้นหลัง และระดับแอนิเมชัน",
  },
  {
    id: "gemini",
    group: 2,
    gifFileName: "Gemini API Configuration.gif",
    iconUrl: "/api/settings-icon/gemini",
    label: "Gemini API Configuration",
    subtitle: "สถานะการเชื่อมต่อและการตั้งค่า API Key",
  },
  {
    id: "local-cloud",
    group: 2,
    gifFileName:
      "Local Cloud & Zero-Token Mode พจนานุกรมในเครื่อง (Offline) Local AI Engine (Ollama  LM Studio).gif",
    iconUrl: "/api/settings-icon/local-cloud",
    label: "Local Cloud & Zero-Token Mode",
    subtitle: "แคชคำแปล, พจนานุกรมในเครื่อง (Offline) และ Local AI Engine (Ollama / LM Studio)",
  },
  {
    id: "desktop",
    group: 3,
    gifFileName: "Desktop App.gif",
    iconUrl: "/api/settings-icon/desktop",
    label: "Desktop App",
    subtitle: "คีย์ลัด, OCR Engine, โฟลเดอร์ข้อมูล และเกี่ยวกับ Kotoba",
  },
  {
    id: "data",
    group: 3,
    gifFileName: "Data.gif",
    iconUrl: "/api/settings-icon/data",
    label: "Data",
    subtitle: "แคชภาพ OCR และล้างข้อมูลทั้งหมด",
  },
]);

export const SETTINGS_CATEGORY_MAP: Readonly<Record<SettingsCategoryId, SettingsCategoryDefinition>> =
  Object.freeze(
    SETTINGS_CATEGORIES.reduce(
      (acc, item) => {
        acc[item.id] = item;
        return acc;
      },
      {} as Record<SettingsCategoryId, SettingsCategoryDefinition>
    )
  );

export const SETTINGS_CATEGORY_GROUPS: readonly (readonly SettingsCategoryDefinition[])[] =
  Object.freeze([
    SETTINGS_CATEGORIES.filter((c) => c.group === 1),
    SETTINGS_CATEGORIES.filter((c) => c.group === 2),
    SETTINGS_CATEGORIES.filter((c) => c.group === 3),
  ]);

export const GUIDE_GIF_FILE_NAME = "Guide.gif";
export const GUIDE_ICON_URL = "/api/settings-icon/guide";

/**
 * Resolves a validated Settings category key (or `"guide"`) to its exact allowlisted
 * GIF filename inside `gif-refs/`, or `null` for any unknown key.
 */
export function resolveSettingsGifFileName(key: string): string | null {
  if (key === "guide") {
    return GUIDE_GIF_FILE_NAME;
  }
  if (!Object.prototype.hasOwnProperty.call(SETTINGS_CATEGORY_MAP, key)) {
    return null;
  }
  return SETTINGS_CATEGORY_MAP[key as SettingsCategoryId].gifFileName;
}
