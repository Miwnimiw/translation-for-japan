import type { SettingsCategoryId } from "./settings-categories";

// Pure, data-driven Thai end-user guide content for Kotoba Settings.
// Every UI label, error message, and capability below is verified directly against
// the live codebase (no unimplemented features, no raw `[VERIFY]` markers in UI text).
// Stable `guide.*` keys allow future localization without rewriting UI wiring.

export type GuideTabId =
  | "quick-start"
  | "api-key"
  | "zero-token"
  | "quota-errors"
  | "features"
  | "troubleshoot-faq";

export interface GuideTabDefinition {
  id: GuideTabId;
  key: string;
  label: string;
  description: string;
}

export interface GuideCategoryAction {
  key: string;
  label: string;
  targetCategory: SettingsCategoryId;
}

export interface GuideExternalLink {
  key: string;
  label: string;
  url: string;
  note?: string;
  verifyExternal: true;
}

export interface GuideScreenshotMeta {
  key: string;
  caption: string;
}

export interface GuideCallout {
  key: string;
  tone: "info" | "warning" | "tip";
  title: string;
  body: string;
  verifyExternal?: boolean;
}

export interface GuideStep {
  key: string;
  title: string;
  body: string;
  tip?: string;
  action?: GuideCategoryAction;
  externalLink?: GuideExternalLink;
  screenshot?: GuideScreenshotMeta;
  verifyExternal?: boolean;
}

export interface GuideZeroTokenLayer {
  key: string;
  order: string;
  name: string;
  analogy: string;
  whenUsed: string;
  usesGeminiTokens: string;
  hardwareNote: string;
  controls: readonly string[];
  limitations: readonly string[];
}

export interface GuideTokenMatrixRow {
  key: string;
  feature: string;
  needsKey: string;
  usesTokens: string;
  offlineSupport: string;
}

export interface GuideErrorEntry {
  key: string;
  group: "gemini" | "cloud-ai" | "local-ai" | "client";
  cause: string;
  exactMessage: string;
  meaning: string;
  action: string;
  targetCategory?: SettingsCategoryId;
}

export interface GuideFeatureCard {
  key: string;
  title: string;
  subtitle: string;
  bullets: readonly string[];
  offlineNote: string;
  action?: GuideCategoryAction;
  screenshot?: GuideScreenshotMeta;
}

export interface GuideTroubleshootItem {
  key: string;
  symptom: string;
  causes: readonly string[];
  fixes: readonly string[];
  action?: GuideCategoryAction;
}

export interface GuideFaqItem {
  key: string;
  question: string;
  answer: string;
  action?: GuideCategoryAction;
  verifyExternal?: boolean;
}

export interface UserGuideContent {
  meta: {
    key: string;
    title: string;
    subtitle: string;
    backLabel: string;
  };
  tabs: readonly GuideTabDefinition[];
  quickStart: {
    key: string;
    heading: string;
    intro: string;
    steps: readonly GuideStep[];
    callout: GuideCallout;
  };
  apiKey: {
    key: string;
    heading: string;
    intro: string;
    steps: readonly GuideStep[];
    desktopVsWeb: readonly GuideCallout[];
    safetyNotes: readonly GuideCallout[];
    links: readonly GuideExternalLink[];
  };
  zeroToken: {
    key: string;
    heading: string;
    intro: string;
    analogyCallout: GuideCallout;
    lookupOrder: readonly string[];
    layers: readonly GuideZeroTokenLayer[];
    matrix: readonly GuideTokenMatrixRow[];
    honestLimits: GuideCallout;
    actions: readonly GuideCategoryAction[];
    links: readonly GuideExternalLink[];
  };
  quotaErrors: {
    key: string;
    heading: string;
    intro: string;
    concepts: readonly GuideCallout[];
    desktopEnvHint: GuideCallout;
    errors: readonly GuideErrorEntry[];
    links: readonly GuideExternalLink[];
  };
  features: {
    key: string;
    heading: string;
    intro: string;
    items: readonly GuideFeatureCard[];
  };
  troubleshootFaq: {
    key: string;
    troubleshootHeading: string;
    troubleshootIntro: string;
    troubleshootItems: readonly GuideTroubleshootItem[];
    faqHeading: string;
    faqItems: readonly GuideFaqItem[];
  };
}

export const GUIDE_TABS: readonly GuideTabDefinition[] = Object.freeze([
  {
    id: "quick-start",
    key: "guide.tab.quick-start",
    label: "เริ่มเร็ว",
    description: "6 ขั้นตอนสู่การแปลคำและประโยคแรกให้สำเร็จ",
  },
  {
    id: "api-key",
    key: "guide.tab.api-key",
    label: "API Key",
    description: "ตั้งค่า Gemini และ Cloud AI หลายค่าย (OpenAI, OpenRouter, Groq, DeepSeek, Claude, Custom)",
  },
  {
    id: "zero-token",
    key: "guide.tab.zero-token",
    label: "Zero-Token",
    description: "เข้าใจแคชคำแปล พจนานุกรม 228k คำ, คำในประโยค 0 Token, แคช ScreenTranslator และ Local AI",
  },
  {
    id: "quota-errors",
    key: "guide.tab.quota-errors",
    label: "โควตา/Error",
    description: "Token คืออะไร และวิธีแก้เมื่อขึ้นข้อความแจ้งเตือนจาก Gemini, Cloud AI หรือ Local AI",
  },
  {
    id: "features",
    key: "guide.tab.features",
    label: "ฟีเจอร์",
    description: "วิธีใช้ Translation, OCR, ScreenTranslator, Saved Text, Flashcards, ธีม และจัดการข้อมูล",
  },
  {
    id: "troubleshoot-faq",
    key: "guide.tab.troubleshoot-faq",
    label: "แก้ปัญหา/FAQ",
    description: "วิธีแก้ปัญหาพบบ่อย (API, Local AI, OCR, ScreenTranslator) และคำถามยอดฮิต",
  },
]);

export const USER_GUIDE_CONTENT: UserGuideContent = {
  meta: {
    key: "guide.meta.root",
    title: "คู่มือการใช้งาน (User Guide)",
    subtitle:
      "ตั้งค่า Gemini & Cloud AI หลายค่าย, โหมดประหยัดโควตา (Zero-Token), OCR, ScreenTranslator แปลหน้าจอเกม และวิธีแก้ปัญหาพบบ่อย",
    backLabel: "Settings",
  },
  tabs: GUIDE_TABS,

  quickStart: {
    key: "guide.quick-start.section",
    heading: "เริ่มต้นใช้งานใน 6 ขั้นตอน",
    intro:
      "Kotoba แปลภาษาญี่ปุ่นหรืออังกฤษเป็นไทย โดยค้นจากข้อมูลในเครื่องก่อนเสมอ (ฟรี 0 Token) แล้วค่อยส่งให้ Local AI หรือผู้ให้บริการ Cloud AI ที่คุณเลือกเมื่อเป็นประโยคใหม่หรือคำที่ยังไม่เคยแปล",
    steps: [
      {
        key: "guide.quick-start.step-1",
        title: "1. เลือกภาษาต้นทางที่ต้องการ",
        body: "เข้าไปที่หมวด “ภาษาเริ่มต้น” แล้วเลือก Japanese (ญี่ปุ่น → ไทย) หรือ English (อังกฤษ → ไทย) เพื่อให้หน้าแปลเปิดขึ้นมาตรงกับภาษาที่คุณใช้ประจำ",
        action: {
          key: "guide.quick-start.action-language",
          label: "ไปที่ ภาษาเริ่มต้น",
          targetCategory: "language",
        },
      },
      {
        key: "guide.quick-start.step-2",
        title: "2. เลือกค่าย Cloud AI และขอ API Key",
        body: "แนะนำเริ่มต้นด้วย “Google Gemini (แนะนำ)” จาก Google AI Studio เพราะรองรับทั้งการแปลภาษาและ OCR อ่านภาพความแม่นยำสูง หรือจะเลือกค่ายอื่นอย่าง OpenAI, OpenRouter (มีโมเดล :free), Groq (มี Free Tier), DeepSeek, Claude (Anthropic) หรือ Custom (OpenAI-Compatible) ก็ได้เช่นกัน",
        externalLink: {
          key: "guide.quick-start.link-aistudio",
          label: "เปิด Google AI Studio (สร้าง Gemini API Key)",
          url: "https://aistudio.google.com/apikey",
          note: "ลิงก์ภายนอก · เงื่อนไข/หน้าตาเว็บอาจเปลี่ยนแปลงตามประกาศล่าสุดของผู้ให้บริการ",
          verifyExternal: true,
        },
        verifyExternal: true,
      },
      {
        key: "guide.quick-start.step-3",
        title: "3. วางคีย์ใน Kotoba แล้วกด Save",
        body: "บนแอป Windows Desktop เปิดหมวด “Gemini API Configuration” (หัวข้อ AI API Configuration (Gemini & Multi-Provider)) เลือกค่ายที่ต้องการใน “ผู้ให้บริการ Cloud AI หลัก (Active Provider)” — หากใช้ Gemini วางคีย์ในช่อง “วาง API Key จาก Google AI Studio” ใต้หัวข้อ “ตั้งค่า Gemini API Key สำหรับโปรแกรมนี้” แล้วกด “Save” (ส่วนค่ายอื่นให้วางคีย์ กด “Save” และเลือก “Model ID”)",
        tip: "เมื่อกด Save แล้วแอปจะขึ้น “บันทึก API Key แล้ว” (หรือบันทึก API Key ของค่ายที่เลือกแบบเข้ารหัส DPAPI) และรีสตาร์ตเซิร์ฟเวอร์ในเครื่องอัตโนมัติ",
        action: {
          key: "guide.quick-start.action-gemini",
          label: "ไปที่ Gemini API Configuration",
          targetCategory: "gemini",
        },
        screenshot: {
          key: "guide.quick-start.shot-gemini-key",
          caption: "ภาพตัวอย่าง: หน้า Gemini API Configuration และตัวเลือกผู้ให้บริการ Cloud AI หลักบน Desktop",
        },
      },
      {
        key: "guide.quick-start.step-4",
        title: "4. ตรวจสอบสถานะการเชื่อมต่อ",
        body: "สำหรับ Gemini รอสักครู่หรือกดปุ่ม “Recheck” จนกว่าจะเห็น “เชื่อมต่อ Gemini API สำเร็จ” ส่วนค่าย Cloud AI อื่นให้กดปุ่ม “ทดสอบการเชื่อมต่อ” หากขึ้น “ไม่สามารถเชื่อมต่อ Gemini API ได้” หรือเชื่อมต่อไม่สำเร็จ ให้ตรวจคีย์ ชื่อโมเดล หรืออินเทอร์เน็ตอีกครั้ง",
        tip: "การกด Save เป็นการบันทึกลงเครื่องเท่านั้น ควรตรวจสถานะด้วย “Recheck” หรือ “ทดสอบการเชื่อมต่อ” เพื่อยืนยันว่าคีย์ใช้งานได้จริง",
      },
      {
        key: "guide.quick-start.step-5",
        title: "5. ลองแปลคำหรือประโยคแรก",
        body: "เปิดหน้า Translation พิมพ์คำหรือประโยคแล้วกด Enter เพื่อแปลทันที (กด Shift+Enter เพื่อขึ้นบรรทัดใหม่ และรองรับปุ่ม Enter ยืนยันตัวคันจิของ IME ญี่ปุ่น) คำเดี่ยวพื้นฐานที่อยู่ในชุดเริ่มต้น (572 คำ) จะขึ้นป้าย “จากพจนานุกรมในเครื่อง (0 Token)” ทันทีโดยไม่เสียโควตา",
        tip: "ข้อควรรู้: โหมด “บริบทต่อเนื่อง (0/3)” ปิดเป็นค่าเริ่มต้นเพื่อให้คำเดี่ยวค้นจากพจนานุกรมในเครื่องได้เสมอ หากต้องการทดสอบการเชื่อมต่อ Cloud AI ให้ลองแปลประโยคใหม่ที่ยังไม่เคยอยู่ในแคช",
      },
      {
        key: "guide.quick-start.step-6",
        title: "6. (ทางเลือก) เปิดโหมดประหยัดโควตา, OCR และ ScreenTranslator แปลเกม",
        body: "เข้าไปที่ “Local Cloud & Zero-Token Mode” เพื่อกดดาวน์โหลดชุดพจนานุกรมเสริม (รวมสูงสุด 228,401 คำ + Grammar Pack N5–N1) หรือเชื่อม Ollama / LM Studio, ตั้งค่า “Windows OCR” และคีย์ลัดอิสระ (รองรับปุ่มข้างเมาส์ Mouse3–Mouse5) ในหมวด “Desktop App” และเปิดเมนู “ScreenTranslator” ด้านซ้ายเพื่อแปลหน้าจอเกม / Visual Novel แบบเรียลไทม์ด้วย Google/Bing Free (0 Quota) หรือ AI Streaming",
        action: {
          key: "guide.quick-start.action-local-cloud",
          label: "ไปที่ Local Cloud & Zero-Token Mode",
          targetCategory: "local-cloud",
        },
      },
    ],
    callout: {
      key: "guide.quick-start.callout-no-key",
      tone: "tip",
      title: "ยังไม่มี API Key ก็ใช้งาน Kotoba และ ScreenTranslator ได้ทันที",
      body: "คำศัพท์เดี่ยวในพจนานุกรมชุดเริ่มต้น (572 คำ) + ชุดพจนานุกรมเสริมกว่า 228,000 คำที่กดดาวน์โหลดเพิ่มได้ในคลิกเดียว, การ์ด “คำในประโยค (0 Token)”, ScreenTranslator โหมด Google Free / Bing Free (0 Quota), แคชคำแปลเดิม, Saved Text และ Flashcards ใช้งานได้โดยไม่ต้องใส่ API Key และหากติดตั้ง Ollama / LM Studio ก็เปิด “เปิดใช้งาน Local AI Mode (Zero-Token)” เพื่อแปลประโยคยาวแบบออฟไลน์ได้ด้วย",
    },
  },

  apiKey: {
    key: "guide.gemini-key.section",
    heading: "การตั้งค่า API Key (Gemini & Cloud AI หลายค่าย)",
    intro:
      "Kotoba รองรับการใช้ API Key ของคุณเอง (BYOK) ทั้งหมด 7 ผู้ให้บริการ ได้แก่ Google Gemini (แนะนำ), OpenAI, OpenRouter, Groq, DeepSeek, Claude (Anthropic) และ Custom (OpenAI-Compatible) เพื่อให้คุณควบคุมโควตา โมเดล และค่าใช้จ่ายเองได้ทั้งหมด",
    steps: [
      {
        key: "guide.gemini-key.step-create",
        title: "ขั้นที่ 1: เลือกผู้ให้บริการและสร้าง API Key",
        body: "ไปที่ Settings → “Gemini API Configuration” แล้วเลือกค่ายที่ต้องการใน “ผู้ให้บริการ Cloud AI หลัก (Active Provider)” จากนั้นกดสร้างคีย์จากผู้ให้บริการ (Google AI Studio สำหรับ Gemini หรือกดปุ่ม “รับ API Key” ในหน้าตั้งค่าของ OpenAI / OpenRouter / Groq / DeepSeek / Claude) แล้วคัดลอกคีย์โดยระวังอย่าให้มีช่องว่างติดหัวหรือท้าย",
        externalLink: {
          key: "guide.gemini-key.link-aistudio",
          label: "ไปที่ Google AI Studio (Gemini)",
          url: "https://aistudio.google.com/apikey",
          note: "เงื่อนไขบัญชีและหน้าตาเว็บอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google",
          verifyExternal: true,
        },
        verifyExternal: true,
      },
      {
        key: "guide.gemini-key.step-enter",
        title: "ขั้นที่ 2: บันทึกคีย์และตั้งค่าโมเดลในแอป Desktop",
        body: "สำหรับ Gemini: วางคีย์ลงในช่อง “วาง API Key จาก Google AI Studio” (หรือ “ใส่คีย์ใหม่เพื่อแทนที่คีย์เดิม”) ใต้หัวข้อ “ตั้งค่า Gemini API Key สำหรับโปรแกรมนี้” แล้วกด “Save” — สำหรับค่ายอื่น: วางคีย์แล้วกด “Save” จากนั้นเลือกหรือพิมพ์ “Model ID” (กด “โหลดรายชื่อโมเดล” ได้สำหรับค่ายที่รองรับ OpenAI API) และกรณีเลือก “Custom (OpenAI-Compatible)” ให้กรอก “Endpoint Base URL (HTTPS)” ด้วย",
        action: {
          key: "guide.gemini-key.action-open",
          label: "เปิดหน้า Gemini API Configuration",
          targetCategory: "gemini",
        },
        screenshot: {
          key: "guide.gemini-key.shot-key-form",
          caption: "ภาพตัวอย่าง: ตัวเลือกผู้ให้บริการ Cloud AI, ช่อง Model ID และปุ่ม Save / Remove / Recheck",
        },
      },
      {
        key: "guide.gemini-key.step-verify",
        title: "ขั้นที่ 3: รอข้อความยืนยันและทดสอบการเชื่อมต่อ",
        body: "หลังบันทึก Gemini จะเห็นข้อความ “บันทึก API Key แล้ว” และตรวจสถานะอัตโนมัติจนขึ้น “เชื่อมต่อ Gemini API สำเร็จ” (กด “Recheck” เพื่อตรวจซ้ำได้ตลอด) ส่วนค่าย Cloud AI อื่นจะบันทึกแบบเข้ารหัส DPAPI และสามารถกด “ทดสอบการเชื่อมต่อ” เพื่อตรวจความพร้อมใช้งานทันที",
      },
      {
        key: "guide.gemini-key.step-remove",
        title: "ขั้นที่ 4: วิธีลบคีย์ที่บันทึกไว้",
        body: "หากต้องการลบคีย์ของค่ายใดออกจากเครื่อง ให้เลือกค่ายนั้นแล้วกดปุ่ม “Remove” (แสดงเฉพาะเมื่อคีย์ถูกบันทึกผ่านแอป) ระบบจะขึ้น “ลบ API Key ที่บันทึกไว้แล้ว” (หรือแจ้งลบคีย์ของค่ายนั้นแล้ว) และรีสตาร์ตเซิร์ฟเวอร์ในเครื่องให้ทันที",
        tip: "หมายเหตุ: หากเครื่องของคุณตั้งค่าตัวแปรระบบหรือไฟล์ .env.local ไว้ด้วย ระบบอาจยังดึงคีย์จากแหล่งนั้นมาใช้ต่อแม้ลบคีย์ที่บันทึกในแอปแล้ว",
      },
    ],
    desktopVsWeb: [
      {
        key: "guide.gemini-key.desktop-mode",
        tone: "info",
        title: "แอป Windows Desktop vs เวอร์ชันเว็บ",
        body: "แอป Windows Desktop มีช่องกรอกคีย์แยกแต่ละค่ายในหน้า “Gemini API Configuration” โดยตรง ส่วนเวอร์ชันเว็บไม่มีช่องกรอกคีย์ในเบราว์เซอร์ แต่จะอ่านจากตัวแปรฝั่งเซิร์ฟเวอร์ใน .env.local (GEMINI_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, DEEPSEEK_API_KEY, ANTHROPIC_API_KEY หรือ CUSTOM_AI_API_KEY) และซ่อนค่าจริงไว้เสมอ",
      },
      {
        key: "guide.gemini-key.model-note",
        tone: "info",
        title: "การเลือกโมเดลของแต่ละค่าย",
        body: "สำหรับ Gemini แอปใช้โมเดลค่าเริ่มต้นของระบบ (gemini-flash-lite-latest หรือค่า GEMINI_MODEL ฝั่งเซิร์ฟเวอร์) ส่วน OpenAI, OpenRouter, Groq, DeepSeek, Claude และ Custom สามารถเลือกจากปุ่มโมเดลแนะนำ กด “โหลดรายชื่อโมเดล” หรือพิมพ์ “Model ID” เองได้ในหน้า “Gemini API Configuration” — ขณะที่ช่อง “โมเดลที่ใช้แปล (Model)” ในหน้า Local Cloud ใช้สำหรับ Local AI เท่านั้น",
      },
      {
        key: "guide.gemini-key.ocr-compat",
        tone: "warning",
        title: "หมายเหตุสำคัญเรื่อง OCR เมื่อใช้ค่ายอื่นที่ไม่ใช่ Gemini",
        body: "ผู้ให้บริการ OpenAI, OpenRouter, Groq, DeepSeek, Claude และ Custom ใช้สำหรับการแปลข้อความและวิเคราะห์คำศัพท์เท่านั้น ส่วนการอ่านข้อความจากภาพ (OCR) ยังใช้ “Windows OCR” (ออฟไลน์ 0 Quota) หรือ “Gemini AI” — หากไม่ได้ใส่ Gemini API Key แอปจะมีปุ่ม “สลับ OCR เป็น Windows OCR” ให้สลับได้ในคลิกเดียว เพื่อจับภาพหน้าจอแล้วส่งแปลด้วยค่าย AI ที่เลือกไว้",
      },
    ],
    safetyNotes: [
      {
        key: "guide.gemini-key.safety-encryption",
        tone: "tip",
        title: "การเก็บคีย์บน Windows Desktop (DPAPI) และความปลอดภัยของ Custom URL",
        body: "API Key ของทุกค่ายที่คุณกด Save จะถูกเข้ารหัสผ่าน Windows DPAPI (Electron safeStorage) แยกเก็บในโฟลเดอร์ข้อมูลผู้ใช้เท่านั้น (gemini-key.bin และ cloud-ai-keys.bin) ไม่เก็บใน localStorage และไม่ถูกส่งกลับมาแสดงในหน้าจอ นอกจากนี้โหมด “Custom (OpenAI-Compatible)” อนุญาตเฉพาะ URL แบบ https:// สาธารณะเท่านั้น (บล็อก HTTP, localhost และ IP ภายในเครื่องเพื่อป้องกัน SSRF)",
      },
      {
        key: "guide.gemini-key.safety-share",
        tone: "warning",
        title: "ข้อควรระวังเรื่องความปลอดภัย",
        body: "อย่าแชร์ API Key ให้ผู้อื่น อย่าแคปหน้าจอคีย์ขณะคัดลอก และหากสงสัยว่าคีย์รั่วไหล ให้รีบเข้าไปยกเลิก (Revoke) และสร้างคีย์ใหม่ที่หน้าผู้ให้บริการทันที",
      },
    ],
    links: [
      {
        key: "guide.gemini-key.link-limits",
        label: "ดูรายละเอียด Rate Limit และโควตาจาก Google Gemini",
        url: "https://ai.google.dev/gemini-api/docs/rate-limits",
        note: "เงื่อนไขและตัวเลขโควตาอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google",
        verifyExternal: true,
      },
      {
        key: "guide.gemini-key.link-openrouter",
        label: "สร้าง API Key ที่ OpenRouter (รวมหลายค่าย มีโมเดล :free)",
        url: "https://openrouter.ai/keys",
        note: "ลิงก์ภายนอก · เงื่อนไขโควตาและโมเดลฟรีอาจเปลี่ยนแปลงตามประกาศของ OpenRouter",
        verifyExternal: true,
      },
      {
        key: "guide.gemini-key.link-groq",
        label: "สร้าง API Key ที่ Groq (มี Free Tier ความเร็วสูง)",
        url: "https://console.groq.com/keys",
        note: "ลิงก์ภายนอก · เงื่อนไขโควตาฟรีอาจเปลี่ยนแปลงตามประกาศของ Groq",
        verifyExternal: true,
      },
    ],
  },

  zeroToken: {
    key: "guide.zero-token.section",
    heading: "Local Cloud & Zero-Token Mode ทำงานอย่างไร?",
    intro:
      "หมวด “Local Cloud & Zero-Token Mode” รวมเครื่องมือประหยัดโควตาไว้ 3 ระบบแยกกันในเครื่องของคุณ เพื่อให้แปลได้ไวขึ้นและลดการส่งคำขอไปหา Cloud AI (Gemini / OpenAI / OpenRouter / Groq / DeepSeek / Claude / Custom) โดยไม่จำเป็น",
    analogyCallout: {
      key: "guide.zero-token.analogy",
      tone: "tip",
      title: "เปรียบเทียบง่าย ๆ เหมือนโต๊ะทำงานของคุณ",
      body: "1) แคชคำแปล = สมุดจดที่จดคำแปลเก่าไว้ เปิดดูซ้ำได้ทันที (แยกเก็บตามโมเดลและบริบท)\n2) พจนานุกรมในเครื่อง (Offline) = พจนานุกรมเล่มเล็กบนโต๊ะ เปิดหาคำเดี่ยวและคำผันได้ทันทีโดยไม่พึ่งเน็ตและไม่ใช้การ์ดจอ\n3) Local AI = ผู้ช่วย AI ที่ลงไว้ในคอมคุณเอง (Ollama / LM Studio) ช่วยแปลประโยคใหม่แบบไม่เสียโควตาคลาวด์ แต่ใช้ RAM/GPU เครื่องของคุณ\n4) Cloud AI (Gemini หรือค่ายอื่นที่เลือก) = ผู้เชี่ยวชาญบนคลาวด์ เรียกใช้เมื่อข้อมูลในเครื่องไม่พบหรือเมื่อคุณกดขอแปลละเอียด",
    },
    lookupOrder: [
      "1. Saved Text — ข้อความที่คุณเคยบันทึกไว้เอง (เมื่อไม่ได้เปิดบริบทต่อเนื่อง)",
      "2. แคชคำแปลบนเครื่อง (IndexedDB) — ข้อความที่เคยแปลมาก่อนแล้ว (แยกรายการตามบริบทและผู้ให้บริการ/โมเดล)",
      "3. พจนานุกรมในเครื่อง (Offline) — เปิดดูคำเดี่ยว/คำผัน เมื่อเปิด “เปิดใช้งานพจนานุกรมในเครื่อง” และไม่ได้เปิดบริบทต่อเนื่อง",
      "4. Local AI หรือ Cloud AI หลัก — ใช้เมื่อไม่พบใน 3 ด่านแรก หรือเมื่อคุณกดแปลใหม่/แปลละเอียด",
    ],
    layers: [
      {
        key: "guide.zero-token.layer-cache",
        order: "ระบบที่ 1",
        name: "แคชคำแปลบนเครื่อง (IndexedDB)",
        analogy: "จำคำแปลเดิมที่คุณเคยแปลไปแล้ว (ทั้งจาก Gemini, Cloud AI ค่ายอื่น และ Local AI) เพื่อไม่ต้องเสียโควตาซ้ำ",
        whenUsed: "ทำงานอัตโนมัติเมื่อแปลข้อความเดิมซ้ำ (รวมถึงประโยคยาวและการวิเคราะห์คำศัพท์)",
        usesGeminiTokens: "ไม่ใช้ (0 Token) เมื่อพบในแคช",
        hardwareNote: "เบามาก ไม่ต้องใช้การ์ดจอ ตั้งขนาดสูงสุดและอายุแคช (TTL) ได้ รวมถึงส่งออก/นำเข้าไฟล์ .json",
        controls: [
          "ปรับขนาดแคชสูงสุดและอายุแคช (TTL) ได้ในหมวด “Local Cloud & Zero-Token Mode”",
          "กด “จัดการรายการ”, “ส่งออก (.json)”, “นำเข้า (.json)” หรือ “ล้างแคชคำแปล” ได้ทุกเมื่อ",
        ],
        limitations: [
          "จำได้เฉพาะข้อความที่เคยแปลไปแล้วเท่านั้น ไม่สามารถแปลประโยคใหม่ที่ไม่เคยเจอมาก่อน",
          "หากล้างข้อมูลเบราว์เซอร์/โปรไฟล์ แคชใน IndexedDB จะหายไปด้วย (แนะนำให้ส่งออกสำรองไว้ถ้าต้องการเก็บ)",
        ],
      },
      {
        key: "guide.zero-token.layer-dict",
        order: "ระบบที่ 2",
        name: "พจนานุกรมในเครื่อง (Offline)",
        analogy: "พจนานุกรมศัพท์ญี่ปุ่น/อังกฤษในเครื่องที่รองรับการผันคำ (เช่น 食べなかった → 食べる), คำพ้องเสียง (เช่น はし) และคำหลายเสียงอ่าน (เช่น 辛い)",
        whenUsed: "เปิดเป็นค่าเริ่มต้น ทำงานกับคำศัพท์เดี่ยวและคำผันเมื่อไม่ได้เปิดโหมดบริบทต่อเนื่องที่มีประโยคค้างอยู่",
        usesGeminiTokens: "ไม่ใช้ (0 Token) เมื่อพบคำในชุดพจนานุกรมที่เปิดอยู่",
        hardwareNote: "ไม่ต้องใช้การ์ดจอ ใช้งานได้บนโน้ตบุ๊กทั่วไป มาพร้อมชุดเริ่มต้น 572 คำในตัว (ผ่านการตรวจทานแล้ว)",
        controls: [
          "เปิด/ปิดได้ตลอดเวลาที่สวิตช์ “เปิดใช้งานพจนานุกรมในเครื่อง” (การปิดพจนานุกรมไม่กระทบแคชคำแปล)",
          "กด “จัดการชุดพจนานุกรม” เพื่อกดปุ่มดาวน์โหลดและติดตั้งชุดพจนานุกรมเสริมอัตโนมัติ (ชุด JMdict แปลไทยรวมสูงสุด 228,401 คำ + Grammar Pack N5–N1), เปิด/ปิด ลบ กด “กู้คืนชุดเริ่มต้น” หรือใช้ช่อง “ทดสอบค้นหาแบบออฟไลน์ (0 Token)”",
          "รองรับกฎผันคำญี่ปุ่นขั้นสูง (กริยา คุณศัพท์ คำนาม+Copula และภาษาพูดในเกม/อนิเมะ เช่น 食べちゃった → 食べる, 学生だった → 学生) และใช้ร่วมกับการ์ด “คำในประโยค (0 Token)” และป๊อปอัปชี้คำบน ScreenTranslator Overlay",
          "กด “นำเข้า Pack (.json)” เพื่อเพิ่มชุดคำศัพท์รูปแบบ kotoba-dictionary-pack เวอร์ชัน 1 (รองรับสูงสุด 25 MB / 50,000 คำต่อไฟล์; ชุดเริ่มต้นมี priority 0 และชุดนำเข้ามีค่าเริ่มต้น priority 100)",
        ],
        limitations: [
          "แปลประโยคยาว อ่านภาพ OCR หรือวิเคราะห์บริบทซับซ้อนไม่ได้",
          "ป้าย “จากพจนานุกรมในเครื่อง (0 Token)” บอกแหล่งที่มาเท่านั้น ไม่ได้รับรองว่าชุดนำเข้าทุกชุดผ่านการตรวจทานแล้ว — ในตัวจัดการจะแสดงป้าย “AI ยังไม่ตรวจ” ให้เห็นชัดหากชุดนำเข้ายังไม่ผ่านการตรวจ",
          "คำที่ค้นจากเสียงอ่าน (ฮิรางานะ) หรือคันจิหลายเสียงอ่านอาจมีหลายความหมาย หากต้องการความหมายตรงบริบทให้กด “แปลละเอียดด้วย AI”",
        ],
      },
      {
        key: "guide.zero-token.layer-local-ai",
        order: "ระบบที่ 3",
        name: "Local AI Engine (Ollama / LM Studio)",
        analogy: "ให้คอมพิวเตอร์ของคุณรันโมเดล AI แปลประโยคยาวและวิเคราะห์คำศัพท์เองโดยไม่ส่งไปคลาวด์",
        whenUsed: "ปิดเป็นค่าเริ่มต้น (Opt-in) ต้องติดตั้งและเปิด Ollama หรือ LM Studio แยกต่างหากก่อน",
        usesGeminiTokens: "ไม่ใช้ (0 Token) เมื่อแปลผ่าน Local AI สำเร็จ",
        hardwareNote: "ต้องใช้ RAM และแนะนำให้มีการ์ดจอ (GPU) ตามขนาดโมเดล — กด “ดูสเปกคอมที่แนะนำ (3 ระดับ)” เพื่อเทียบสเปกได้ตลอด (บน Desktop จะตรวจ RAM และจำนวนคอร์ CPU ให้ดูด้วย)",
        controls: [
          "เปิดที่สวิตช์ “เปิดใช้งาน Local AI Mode (Zero-Token)” แล้วเลือก Preset (Ollama 11434 / LM Studio 1234 / Custom Localhost)",
          "สำหรับ Ollama: ติดตั้งแล้วรันคำสั่งโหลดโมเดลใน PowerShell เช่น ollama pull qwen2.5:7b (RAM 16 GB แนะนำ) หรือ ollama pull qwen2.5:3b (RAM 8 GB) โดยค้นหาโมเดลเพิ่มได้ที่ ollama.com/library — ส่วน LM Studio ให้ไปที่แท็บ Developer แล้วกด Start Server ก่อนเชื่อม",
          "รองรับเฉพาะที่อยู่ในเครื่อง (http://127.0.0.1:<port> หรือ http://localhost:<port>) เท่านั้นเพื่อความปลอดภัย",
          "กด “ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล” แล้วเลือกโมเดลในช่อง “โมเดลที่ใช้แปล (Model)”",
          "สวิตช์ “สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง” ปิดเป็นค่าเริ่มต้น เพื่อกันไม่ให้เสียโควตาคลาวด์โดยไม่รู้ตัว (หากเปิดไว้ ระบบจะสลับไปใช้ผู้ให้บริการ Cloud AI หลักที่คุณเลือกอยู่)",
          "หลังแปลด้วย Local AI ยังสามารถกด “แปลละเอียดด้วย Gemini AI” หรือเมื่อ Local AI ขัดข้องกด “ลองแปลด้วย Gemini AI แทน” / “ลองวิเคราะห์ด้วย Gemini AI แทน” ได้เองทีละครั้ง",
        ],
        limitations: [
          "ความเร็วและคุณภาพคำแปลขึ้นอยู่กับสเปกคอมและขนาดโมเดลที่เลือก (การเรียกครั้งแรกหลังเปิดเครื่องอาจใช้เวลาโหลดโมเดลเข้าหน่วยความจำนานกว่าปกติ)",
          "หากไม่ได้เปิด Ollama / LM Studio หรือยังไม่ได้เลือกโมเดล ระบบจะแจ้งเตือนแทนการแอบใช้ Cloud AI (เว้นแต่คุณจะเปิดสวิตช์สลับอัตโนมัติเอง)",
          "การอ่านภาพ OCR ยังใช้ Windows OCR หรือ Gemini OCR ตามการตั้งค่าใน Desktop App",
        ],
      },
    ],
    matrix: [
      {
        key: "guide.zero-token.matrix-word",
        feature: "แปลคำศัพท์เดี่ยว / คำผัน",
        needsKey: "เฉพาะกรณีส่งไป Cloud AI",
        usesTokens: "0 Token ถ้าพบในเครื่อง / ใช้เมื่อส่ง Cloud AI",
        offlineSupport: "ได้ (พจนานุกรม / แคช / Local AI)",
      },
      {
        key: "guide.zero-token.matrix-sentence",
        feature: "แปลประโยคยาว",
        needsKey: "เฉพาะกรณีส่งไป Cloud AI",
        usesTokens: "0 Token ถ้าพบในแคชหรือใช้ Local AI",
        offlineSupport: "ได้ (แคชเดิม หรือ Local AI)",
      },
      {
        key: "guide.zero-token.matrix-vocab",
        feature: "วิเคราะห์คำศัพท์และไวยากรณ์เชิงลึก",
        needsKey: "เฉพาะกรณีส่งไป Cloud AI",
        usesTokens: "0 Token ถ้าพบในแคชหรือใช้ Local AI",
        offlineSupport: "ได้ (แคชเดิม หรือ Local AI)",
      },
      {
        key: "guide.zero-token.matrix-ocr",
        feature: "Text Extractor (อ่านข้อความจากภาพ/จอ)",
        needsKey: "เฉพาะ Gemini OCR (ไม่ใช้ค่าย Cloud อื่น)",
        usesTokens: "Windows OCR หรือแคชภาพซ้ำ = 0 Token / Gemini OCR = ใช้ Token",
        offlineSupport: "Windows OCR ออฟไลน์ได้ (ต้องมีชุดภาษา Windows)",
      },
      {
        key: "guide.zero-token.matrix-sentence-words",
        feature: "คำในประโยค (0 Token) & ชี้คำบน Overlay",
        needsKey: "ไม่ต้องใช้",
        usesTokens: "0 Token (พจนานุกรมในเครื่อง + แคชศัพท์ ST)",
        offlineSupport: "ใช้งานออฟไลน์ได้ 100%",
      },
      {
        key: "guide.zero-token.matrix-screen-translator",
        feature: "ScreenTranslator (แปลหน้าจอเกม / VN)",
        needsKey: "ไม่ต้องใช้หากเลือก Google/Bing Free หรือ Local AI",
        usesTokens: "0 Quota (Google/Bing Free, WinOCR, แคช ST) / ใช้เมื่อเลือก Cloud AI",
        offlineSupport: "WinOCR + Hook + แคช ST + Local AI ออฟไลน์ได้",
      },
      {
        key: "guide.zero-token.matrix-saved",
        feature: "Saved Text & Flashcards (ข้อมูลเดิม)",
        needsKey: "ไม่ต้องใช้",
        usesTokens: "0 Token",
        offlineSupport: "ใช้งานออฟไลน์ได้ 100%",
      },
    ],
    honestLimits: {
      key: "guide.zero-token.honest-limits",
      tone: "warning",
      title: "ข้อจำกัดที่ควรรู้ตรงไปตรงมา",
      body: "คำว่า “ออฟไลน์” หมายถึงไม่ต้องใช้เน็ตเมื่อมีข้อมูล/โมเดลพร้อมอยู่ในเครื่องแล้ว ชุดพจนานุกรมที่ติดมาอัตโนมัติมี 572 คำ และคุณสามารถกดดาวน์โหลดชุดพจนานุกรมเสริม (รวมสูงสุด 228,401 คำ + Grammar Pack N5–N1) จากปุ่มในหน้าจัดการพจนานุกรมได้ในคลิกเดียว โดยพจนานุกรมในเครื่องใช้สำหรับเปิดคำศัพท์/แยกคำในประโยค ส่วนการแปลประโยคยาวออฟไลน์ต้องใช้ Local AI (Ollama / LM Studio)",
    },
    actions: [
      {
        key: "guide.zero-token.action-local-cloud",
        label: "ไปที่ Local Cloud & Zero-Token Mode",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.zero-token.action-desktop",
        label: "ไปที่ Desktop App (ตั้งค่า Windows OCR)",
        targetCategory: "desktop",
      },
    ],
    links: [
      {
        key: "guide.zero-token.link-ollama",
        label: "ดาวน์โหลด Ollama (สำหรับรัน Local AI)",
        url: "https://ollama.com",
        note: "โปรแกรมภายนอกติดตั้งแยกจาก Kotoba · ตรวจสอบความต้องการระบบจากเว็บผู้พัฒนา",
        verifyExternal: true,
      },
      {
        key: "guide.zero-token.link-ollama-library",
        label: "คลังโมเดล Ollama (ค้นหาคำสั่ง ollama pull เช่น qwen2.5:7b)",
        url: "https://ollama.com/library",
        note: "ลิงก์ภายนอก · เลือกขนาดโมเดลตาม RAM/VRAM เครื่องแล้วคัดลอกคำสั่งมารันใน PowerShell",
        verifyExternal: true,
      },
      {
        key: "guide.zero-token.link-lmstudio",
        label: "ดาวน์โหลด LM Studio (สำหรับรัน Local AI)",
        url: "https://lmstudio.ai",
        note: "โปรแกรมภายนอกติดตั้งแยกจาก Kotoba · ตรวจสอบความต้องการระบบจากเว็บผู้พัฒนา",
        verifyExternal: true,
      },
    ],
  },

  quotaErrors: {
    key: "guide.quota-errors.section",
    heading: "เข้าใจ Token โควตา และข้อความ Error",
    intro:
      "เมื่อเรียก Cloud AI (ทั้ง Gemini และค่ายอื่นอย่าง OpenAI, OpenRouter, Groq, DeepSeek, Claude) ผู้ให้บริการจะนับการใช้งานเป็น “คำขอ (Request)” และ “Token” ด้านล่างคือคำอธิบายแบบเข้าใจง่ายพร้อมตารางข้อความแจ้งเตือนจริงจากระบบ",
    concepts: [
      {
        key: "guide.quota-errors.concept-token",
        tone: "info",
        title: "Token กับโควตาคืออะไร?",
        body: "คิดง่าย ๆ ว่า Token คือชิ้นส่วนข้อความ (คำสั้น ๆ ใช้ไม่กี่ Token ส่วนประโยคยาวหรือภาพ OCR จะใช้มากขึ้น) ผู้ให้บริการแต่ละค่ายมีเพดานต่อนาที (RPM), ต่อวัน (RPD) หรือเครดิตเติมเงินต่างกัน ซึ่งตัวเลขและเงื่อนไขอาจเปลี่ยนแปลงตามประกาศล่าสุดของแต่ละค่าย",
        verifyExternal: true,
      },
      {
        key: "guide.quota-errors.concept-save-quota",
        tone: "tip",
        title: "วิธีประหยัดโควตาให้ใช้ได้นานที่สุด",
        body: "1) เปิด “เปิดใช้งานพจนานุกรมในเครื่อง” ไว้เสมอ และปิด “บริบทต่อเนื่อง” เมื่อแปลคำเดี่ยว\n2) ไม่ล้างแคชคำแปลและแคชภาพ OCR โดยไม่จำเป็น\n3) บน Windows ตั้ง OCR Engine เป็น “Windows OCR” หรือ “Auto (Hybrid)” พร้อมลงชุดภาษาญี่ปุ่น\n4) หากโควตา Gemini เต็ม สามารถสลับไปใช้ OpenRouter (:free) / Groq หรือ Local AI (Ollama / LM Studio) ได้ทันที",
      },
    ],
    desktopEnvHint: {
      key: "guide.quota-errors.desktop-env-hint",
      tone: "warning",
      title: "หมายเหตุสำหรับผู้ใช้แอป Desktop",
      body: "ข้อความแจ้งเตือนบางข้อจากฝั่งเซิร์ฟเวอร์ยังกล่าวถึงไฟล์ “.env.local” ซึ่งเป็นข้อความกลางของโหมดนักพัฒนา — หากคุณใช้แอป Windows Desktop ไม่ต้องสร้างไฟล์ .env.local ให้เข้าไปตั้งค่าคีย์ที่ Settings → “Gemini API Configuration” แทนได้เลย",
    },
    errors: [
      {
        key: "guide.err.missing-key",
        group: "gemini",
        cause: "ยังไม่ได้ตั้งค่า API Key",
        exactMessage: "เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า GEMINI_API_KEY กรุณาตรวจสอบไฟล์ .env.local",
        meaning: "Kotoba ยังไม่พบ Gemini API Key ที่ใช้งานได้",
        action: "บน Desktop: ไปที่ “Gemini API Configuration” วางคีย์แล้วกด “Save” / บนเว็บ: ให้ผู้ดูแลเซิร์ฟเวอร์ตั้งค่า GEMINI_API_KEY",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.invalid-key",
        group: "gemini",
        cause: "API Key ไม่ถูกต้องหรือถูกยกเลิก",
        exactMessage: "API Key ของ Gemini ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน กรุณาตรวจสอบใน .env.local",
        meaning: "คีย์ที่ใส่อาจคัดลอกมาไม่ครบ หมดอายุ หรือถูกยกเลิกใน Google AI Studio",
        action: "คัดลอกหรือสร้างคีย์ใหม่จาก Google AI Studio แล้วนำไปแทนที่ใน “Gemini API Configuration” จากนั้นกด “Recheck”",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.permission",
        group: "gemini",
        cause: "ไม่มีสิทธิ์เข้าถึงโมเดลหรือบริการ",
        exactMessage: "ไม่มีสิทธิ์เข้าถึงบริการหรือโมเดล Gemini API นี้ กรุณาตรวจสอบสิทธิ์ของ API Key",
        meaning: "คีย์หรือโปรเจกต์ Google Cloud ยังไม่ได้เปิดสิทธิ์ใช้งาน Gemini API หรือโมเดลดังกล่าว",
        action: "ตรวจสอบสิทธิ์ของคีย์และโปรเจกต์ใน Google AI Studio หรือสร้างคีย์ใหม่ในโปรเจกต์ที่เปิด Gemini API แล้ว",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.model-not-found",
        group: "gemini",
        cause: "ไม่พบชื่อโมเดล Gemini ที่ระบุ",
        exactMessage: "ไม่พบโมเดล Gemini ที่ระบุในระบบ กรุณาตรวจสอบค่า GEMINI_MODEL ใน .env.local",
        meaning: "ชื่อโมเดลที่ตั้งไว้ฝั่งเซิร์ฟเวอร์อาจพิมพ์ผิดหรือถูกถอดออกแล้ว",
        action: "ตรวจค่า GEMINI_MODEL (หรือปล่อยว่างเพื่อใช้ค่าเริ่มต้นของ Kotoba) หากใช้เวอร์ชันเว็บให้แจ้งผู้ดูแลระบบ",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.rate-limit-transient",
        group: "gemini",
        cause: "ส่งคำขอถี่เกินกำหนดชั่วคราว (Rate Limit)",
        exactMessage: "เรียกใช้ Gemini API ถี่เกินกำหนดชั่วคราว (Rate Limit) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
        meaning: "กดแปลหรือจับภาพรัว ๆ จนเกินจำนวนคำขอต่อนาทีชั่วคราว",
        action: "รอประมาณ 30–60 วินาทีแล้วลองใหม่ ระหว่างนี้พจนานุกรมในเครื่องและแคชเดิมยังใช้งานได้",
      },
      {
        key: "guide.err.daily-quota",
        group: "gemini",
        cause: "โควตาประจำวันหมดแล้ว",
        exactMessage: "โควตาการใช้งาน Gemini API ประจำวันหมดแล้ว กรุณารอรีเซ็ตโควตาหรือตรวจสอบแผนการใช้งาน",
        meaning: "ใช้ครบจำนวนคำขอประจำวันของแผนปัจจุบันแล้ว",
        action: "รอให้โควตารีเซ็ตในวันถัดไป สลับไปใช้ Cloud AI ค่ายอื่น (เช่น OpenRouter / Groq) หรือใช้พจนานุกรมในเครื่อง / Local AI แทนชั่วคราว",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.zero-quota",
        group: "gemini",
        cause: "โควตาของโปรเจกต์/โมเดลเป็น 0",
        exactMessage: "โควตาการใช้งาน Gemini API สำหรับโปรเจกต์หรือโมเดลนี้มีค่าเป็น 0 ไม่สามารถส่งคำขอได้",
        meaning: "โปรเจกต์หรือพื้นที่ใช้งานของคุณไม่ได้รับโควตาสำหรับโมเดลนี้",
        action: "ตรวจสอบสถานะโปรเจกต์และโควตาใน Google AI Studio หรือสลับไปใช้ผู้ให้บริการ Cloud AI ค่ายอื่น",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.billing",
        group: "gemini",
        cause: "ติดข้อจำกัดด้านบัญชีหรือ Billing",
        exactMessage: "บัญชีหรือโปรเจกต์ Gemini API ยังไม่เปิดใช้งานการเรียกเก็บเงินหรือถูกจำกัดสิทธิ์การใช้งาน",
        meaning: "โปรเจกต์ Google Cloud ถูกจำกัดสิทธิ์หรือต้องเปิดการเรียกเก็บเงินตามเงื่อนไขของโมเดล",
        action: "ตรวจสอบสถานะบัญชี/โปรเจกต์ใน Google AI Studio หรือ Google Cloud Console",
      },
      {
        key: "guide.err.other-quota",
        group: "gemini",
        cause: "โควตาเต็ม",
        exactMessage: "โควตาการเรียกใช้ Gemini API เต็ม กรุณารอสักครู่หรือตรวจสอบโควตาการใช้งานของคุณ",
        meaning: "Gemini แจ้งเตือนโควตาเต็มโดยไม่ระบุชนิดย่อย",
        action: "พักการส่งคำขอสักครู่แล้วลองใหม่ หรือตรวจหน้าโควตาใน Google AI Studio",
      },
      {
        key: "guide.err.blocked-content",
        group: "gemini",
        cause: "เนื้อหาถูกจำกัดโดยนโยบายความปลอดภัย",
        exactMessage: "เนื้อหาไม่สามารถประมวลผลได้เนื่องจากถูกจำกัดโดยนโยบายความปลอดภัยของ Gemini",
        meaning: "ข้อความหรือภาพบางส่วนไปตรงกับตัวกรองความปลอดภัยของ Gemini",
        action: "ลองตัดแปลเฉพาะคำหรือประโยคสั้น ๆ หรือใช้พจนานุกรมในเครื่อง / Local AI / ค่าย Cloud AI อื่นแทน",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.timeout",
        group: "gemini",
        cause: "เชื่อมต่อ Gemini นานเกินกำหนด",
        exactMessage: "การเชื่อมต่อไปยัง Gemini API ใช้เวลานานเกินกำหนด",
        meaning: "อินเทอร์เน็ตช้าหรือเซิร์ฟเวอร์ Google ตอบกลับช้ากว่าเวลาที่กำหนด (ค่าเริ่มต้น 25 วินาที)",
        action: "ตรวจสัญญาณอินเทอร์เน็ต ลดความยาวข้อความหรือขนาดภาพ แล้วลองกดแปลใหม่อีกครั้ง",
      },
      {
        key: "guide.err.network",
        group: "gemini",
        cause: "เชื่อมต่อเครือข่ายไม่สำเร็จชั่วคราว",
        exactMessage: "ไม่สามารถเชื่อมต่อเครือข่ายไปยัง Gemini API ได้ชั่วคราว กรุณาลองใหม่อีกครั้ง",
        meaning: "เน็ตหลุด, VPN/ไฟร์วอลล์บล็อก หรือเครือข่ายขัดข้องชั่วคราว",
        action: "เช็กการเชื่อมต่ออินเทอร์เน็ต ปิด/สลับ VPN แล้วลองกด “Recheck”",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.service-unavailable",
        group: "gemini",
        cause: "บริการ Gemini ไม่พร้อมใช้งานชั่วคราว",
        exactMessage: "บริการ Gemini API ไม่พร้อมใช้งานชั่วคราว กรุณาลองใหม่อีกครั้งในอีกสักครู่",
        meaning: "เซิร์ฟเวอร์ฝั่ง Google ทำงานหนักหรือปิดปรับปรุงชั่วคราว (HTTP 502/503/504)",
        action: "รอสัก 1–2 นาทีแล้วลองส่งคำขอใหม่",
      },
      {
        key: "guide.err.invalid-request",
        group: "gemini",
        cause: "คำขอไม่ถูกต้องหรือไม่รองรับเนื้อหานี้",
        exactMessage: "คำขอที่ส่งไปยัง Gemini API ไม่ถูกต้องหรือไม่รองรับเนื้อหานี้",
        meaning: "รูปแบบข้อความหรือไฟล์ภาพที่ส่งไม่รองรับหรือใหญ่เกินไป",
        action: "ลองลดขนาดภาพ ลบอักขระแปลกปลอม หรือแบ่งข้อความเป็นท่อนสั้นลง",
      },
      {
        key: "guide.err.queue-full",
        group: "gemini",
        cause: "คิวคำขอในแอปเต็ม",
        exactMessage: "มีคำขอรอคิวประมวลผลจำนวนมาก กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
        meaning: "มีคำขอค้างอยู่ในคิวของเซิร์ฟเวอร์แอปมากเกินไป",
        action: "รอให้คำขอที่กำลังประมวลผลเสร็จก่อน แล้วค่อยกดแปลต่อทีละรายการ",
      },
      {
        key: "guide.err.queue-timeout",
        group: "gemini",
        cause: "รอคิวประมวลผลนานเกินไป",
        exactMessage: "รอคิวประมวลผล Gemini นานเกินกำหนด กรุณาลองใหม่อีกครั้ง",
        meaning: "คำขอรอคิวเกินกำหนดก่อนจะได้ส่งออกไป",
        action: "รอสักครู่แล้วกดส่งคำขอใหม่อีกครั้ง",
      },
      {
        key: "guide.err.aborted",
        group: "gemini",
        cause: "คำขอถูกยกเลิก",
        exactMessage: "คำขอถูกยกเลิกแล้ว",
        meaning: "คุณกดยกเลิก เปลี่ยนหน้า หรือเริ่มคำขอใหม่ทับคำขอเดิม",
        action: "ไม่ต้องกังวล หากยังต้องการคำแปลให้กดแปลใหม่ได้เลย",
      },
      {
        key: "guide.err.upstream",
        group: "gemini",
        cause: "ข้อผิดพลาดอื่นจากฝั่ง Gemini",
        exactMessage: "เกิดข้อผิดพลาดในการประมวลผลจาก Gemini API กรุณาลองใหม่อีกครั้ง",
        meaning: "ฝั่ง Gemini ตอบกลับผิดพลาดหรือไม่สามารถจัดรูปแบบคำแปลได้",
        action: "ลองกดแปลอีกครั้ง หากเป็นซ้ำกับประโยคเดิมให้ลองตัดประโยคให้สั้นลง",
      },
      {
        key: "guide.err.cloud-missing-key",
        group: "cloud-ai",
        cause: "ยังไม่ได้ใส่ API Key ของ Cloud AI ค่ายที่เลือก",
        exactMessage:
          "ยังไม่ได้ตั้งค่า API Key สำหรับผู้ให้บริการ AI ที่เลือก กรุณาใส่คีย์ในหน้า Settings ก่อนใช้งาน",
        meaning: "เลือกผู้ให้บริการค่ายอื่น (เช่น OpenAI, OpenRouter, Groq, DeepSeek, Claude, Custom) แต่ยังไม่ได้บันทึกคีย์ของค่ายนั้น",
        action: "ไปที่ “Gemini API Configuration” เลือกค่ายดังกล่าว วาง API Key แล้วกด “Save”",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-invalid-key",
        group: "cloud-ai",
        cause: "API Key ของ Cloud AI ไม่ถูกต้อง",
        exactMessage:
          "API Key ของผู้ให้บริการ AI ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน กรุณาตรวจสอบคีย์ในหน้า Settings",
        meaning: "คีย์ของค่ายที่เลือกผิด คัดลอกไม่ครบ หมดอายุ หรือไม่มีสิทธิ์เข้าถึง API",
        action: "สร้างหรือคัดลอกคีย์ใหม่จากหน้าผู้ให้บริการ แล้วแทนที่ใน “Gemini API Configuration” จากนั้นกด “ทดสอบการเชื่อมต่อ”",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-quota",
        group: "cloud-ai",
        cause: "เครดิตหรือโควตา Cloud AI เต็ม",
        exactMessage:
          "เครดิตหรือโควตาของผู้ให้บริการ AI เต็มชั่วคราว กรุณารอสักครู่หรือสลับผู้ให้บริการ (พจนานุกรมในเครื่องยังใช้งานได้)",
        meaning: "ติด Rate Limit (HTTP 429) หรือเครดิตในบัญชีผู้ให้บริการหมด (HTTP 402)",
        action: "รอสักครู่ เติมเครดิต/ตรวจสอบโควตากับผู้ให้บริการ หรือสลับไปใช้ค่ายอื่น / Local AI แทน",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-model-not-found",
        group: "cloud-ai",
        cause: "ไม่พบโมเดลในบัญชีผู้ให้บริการ Cloud AI",
        exactMessage:
          "ไม่พบโมเดลที่ระบุในบัญชีผู้ให้บริการนี้ กรุณาตรวจสอบชื่อโมเดลหรือกดโหลดรายชื่อโมเดลในหน้า Settings",
        meaning: "ชื่อ Model ID พิมพ์ผิด ถูกถอดออก หรือบัญชีของคุณไม่มีสิทธิ์ใช้โมเดลนั้น",
        action: "ไปที่ “Gemini API Configuration” กด “โหลดรายชื่อโมเดล” หรือเลือกจากปุ่มโมเดลแนะนำ",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-missing-model",
        group: "cloud-ai",
        cause: "ยังไม่ได้ระบุชื่อโมเดลของ Cloud AI",
        exactMessage:
          "ยังไม่ได้ระบุชื่อโมเดลสำหรับผู้ให้บริการ Cloud AI ที่เลือก กรุณาตั้งค่าในหน้า Settings",
        meaning: "ช่อง “Model ID” ของผู้ให้บริการที่เลือกยังว่างอยู่ (พบบ่อยเมื่อเลือก Custom)",
        action: "ไปที่ “Gemini API Configuration” พิมพ์หรือเลือกชื่อ Model ID ก่อนเริ่มแปล",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-invalid-url",
        group: "cloud-ai",
        cause: "Base URL ของ Custom AI ไม่ถูกต้อง",
        exactMessage:
          "Base URL ของผู้ให้บริการ AI ไม่ถูกต้อง (รองรับเฉพาะ https:// สาธารณะ ไม่อนุญาต HTTP หรือ IP ภายในเครื่อง)",
        meaning: "URL ที่กรอกใน Custom AI ไม่ใช่ https:// สาธารณะ หรือชี้ไปที่ localhost / IP ภายใน",
        action: "กรอก Endpoint Base URL ที่ขึ้นต้นด้วย https:// (หากต้องการใช้เซิร์ฟเวอร์ในเครื่อง ให้ตั้งค่าใน Local AI แทน)",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-missing-base-url",
        group: "cloud-ai",
        cause: "ยังไม่ได้ระบุ Base URL ของ Custom AI",
        exactMessage:
          "ยังไม่ได้ระบุ Base URL (https://...) สำหรับ Custom AI ในหน้า Settings",
        meaning: "เลือกผู้ให้บริการ “Custom (OpenAI-Compatible)” แต่ช่อง Endpoint Base URL ยังว่างอยู่",
        action: "ไปที่ “Gemini API Configuration” แล้วกรอก Endpoint Base URL (เช่น https://api.example.com/v1)",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-timeout",
        group: "cloud-ai",
        cause: "ผู้ให้บริการ Cloud AI ตอบสนองช้าเกินกำหนด",
        exactMessage: "ผู้ให้บริการ AI ตอบสนองช้าเกินกำหนด กรุณาลองใหม่อีกครั้ง",
        meaning: "เซิร์ฟเวอร์ปลายทางตอบกลับเกินเวลาที่กำหนด (60 วินาทีสำหรับการแปล)",
        action: "ลองกดแปลใหม่ หรือเปลี่ยนไปใช้โมเดลที่ตอบเร็วกว่า",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-upstream",
        group: "cloud-ai",
        cause: "ติดต่อเซิร์ฟเวอร์ Cloud AI ไม่ได้ชั่วคราว",
        exactMessage:
          "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ผู้ให้บริการ AI ได้ชั่วคราว กรุณาตรวจสอบอินเทอร์เน็ตหรือ Base URL",
        meaning: "เครือข่ายขัดข้อง เซิร์ฟเวอร์ค่ายนั้นล่มชั่วคราว หรือ Base URL ของ Custom ไม่ถูกต้อง",
        action: "เช็กอินเทอร์เน็ตและกด “ทดสอบการเชื่อมต่อ” ในหน้าตั้งค่าอีกครั้ง",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.cloud-bad-json",
        group: "cloud-ai",
        cause: "โมเดล Cloud AI ตอบไม่ตรงรูปแบบ JSON",
        exactMessage:
          "โมเดลตอบกลับไม่ตรงรูปแบบ JSON ที่รองรับ แนะนำให้ลองเปลี่ยนโมเดลหรือใช้ Gemini AI",
        meaning: "โมเดลปลายทางตอบข้อความนอกโครงสร้าง JSON ที่แอปต้องการ",
        action: "ลองกดแปลอีกครั้ง หรือเปลี่ยนไปใช้โมเดลที่แนะนำ (เช่น gpt-4o-mini, llama-3.3-70b, claude-3-5-haiku-latest หรือ Gemini)",
        targetCategory: "gemini",
      },
      {
        key: "guide.err.client-offline",
        group: "client",
        cause: "เชื่อมต่อเซิร์ฟเวอร์ AI ไม่ได้ (ออฟไลน์)",
        exactMessage:
          "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ AI ได้ในขณะนี้ (ออฟไลน์หรือเครือข่ายขัดข้อง) — พจนานุกรมในเครื่องยังใช้งานได้ตามปกติ",
        meaning: "หน้าเว็บ/แอปติดต่อเซิร์ฟเวอร์ AI ไม่ได้ แต่พจนานุกรมในเครื่องและแคชเดิมยังทำงานได้",
        action: "ตรวจสอบอินเทอร์เน็ต หรือใช้งานคำศัพท์เดี่ยวผ่านพจนานุกรมในเครื่องต่อไปได้ทันที",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.local-ai-offline",
        group: "local-ai",
        cause: "ติดต่อ Local AI (Ollama / LM Studio) ไม่ได้",
        exactMessage:
          "ไม่สามารถเชื่อมต่อ Local AI (Ollama / LM Studio) ได้ กรุณาตรวจสอบว่าเปิดโปรแกรมและเซิร์ฟเวอร์ในเครื่องอยู่",
        meaning: "เปิด Local AI Mode อยู่ แต่ Ollama หรือ LM Studio ยังไม่ได้เปิด หรือพอร์ตไม่ตรง",
        action: "เปิด Ollama / LM Studio แล้วไปกด “ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล” หรือกด “ลองแปลด้วย Gemini AI แทน”",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.local-ai-timeout",
        group: "local-ai",
        cause: "Local AI ประมวลผลช้าเกินกำหนด",
        exactMessage:
          "Local AI ตอบสนองช้าเกินกำหนด (โมเดลอาจกำลังโหลดเข้าหน่วยความจำหรือเครื่องทำงานหนัก)",
        meaning: "โมเดลอาจกำลังโหลดเข้า RAM/GPU ครั้งแรก หรือโมเดลใหญ่เกินสเปกเครื่อง",
        action: "รอสักครู่แล้วลองใหม่ หรือเปลี่ยนไปใช้โมเดลขนาดเล็กลง (เช่น 3B–4B Q4) หรือกด “ลองแปลด้วย Gemini AI แทน”",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.local-ai-model-not-found",
        group: "local-ai",
        cause: "ไม่พบโมเดลที่เลือกใน Ollama / LM Studio",
        exactMessage:
          "ไม่พบโมเดลที่เลือกใน Ollama / LM Studio กรุณากดโหลดรายชื่อโมเดลใหม่ในหน้า Settings",
        meaning: "โมเดลที่เคยบันทึกไว้อาจถูกลบ เปลี่ยนชื่อ หรือยังไม่ได้โหลดใน LM Studio / Ollama",
        action: "ไปที่ “Local Cloud & Zero-Token Mode” แล้วกด “ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล” เพื่อเลือกโมเดลที่มีอยู่จริง",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.local-ai-missing-model",
        group: "local-ai",
        cause: "เปิด Local AI แต่ยังไม่ได้เลือกโมเดล",
        exactMessage:
          "เปิดใช้งาน Local AI Mode อยู่ แต่ยังไม่ได้เลือกโมเดลในหน้า Settings กรุณาเลือกโมเดลก่อน หรือกดลองใช้ Gemini AI แทน",
        meaning: "สวิตช์ Local AI เปิดอยู่แต่ช่อง “โมเดลที่ใช้แปล (Model)” ยังว่างอยู่",
        action: "ไปที่ “Local Cloud & Zero-Token Mode” กด “ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล” แล้วเลือกโมเดล",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.local-ai-invalid-url",
        group: "local-ai",
        cause: "URL ของ Local AI ไม่ใช่ที่อยู่ในเครื่อง",
        exactMessage:
          "URL ของ Local AI ไม่ถูกต้อง (รองรับเฉพาะ http://127.0.0.1:<port> หรือ http://localhost:<port> เท่านั้น)",
        meaning: "ช่อง URL ของ Local AI มีรูปแบบไม่ถูกต้องหรือชี้ไปที่เซิร์ฟเวอร์ภายนอก",
        action: "เลือก Preset Ollama (11434) / LM Studio (1234) หรือกรอก http://127.0.0.1:<port> (หากใช้เซิร์ฟเวอร์คลาวด์ HTTPS ให้ใช้ Custom ในหมวด API Configuration)",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.local-ai-bad-json",
        group: "local-ai",
        cause: "โมเดลในเครื่องตอบรูปแบบไม่ตรง",
        exactMessage:
          "โมเดลในเครื่องตอบกลับไม่ตรงรูปแบบ JSON ที่รองรับ แนะนำให้ลองโมเดลขนาดใหญ่ขึ้นหรือแปลด้วย Gemini",
        meaning: "โมเดลขนาดเล็กบางตัวตอบข้อความไม่ครบโครงสร้าง JSON ที่แอปต้องการ",
        action: "ลองกดแปลใหม่ เปลี่ยนโมเดลในช่อง “โมเดลที่ใช้แปล (Model)” หรือกด “ลองแปลด้วย Gemini AI แทน”",
        targetCategory: "local-cloud",
      },
    ],
    links: [
      {
        key: "guide.quota-errors.link-rate-limits",
        label: "คู่มือ Rate Limits และโควตาอย่างเป็นทางการของ Gemini API",
        url: "https://ai.google.dev/gemini-api/docs/rate-limits",
        note: "เงื่อนไข/ตัวเลขโควตาอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google",
        verifyExternal: true,
      },
    ],
  },

  features: {
    key: "guide.features.section",
    heading: "คู่มือใช้งานแต่ละฟีเจอร์ใน Kotoba",
    intro: "สรุปวิธีใช้งานหน้าหลักและการตั้งค่าต่าง ๆ ที่มีพร้อมใช้งานจริงในแอปตอนนี้",
    items: [
      {
        key: "guide.features.translation",
        title: "Translation (แปลข้อความ & วิเคราะห์คำศัพท์)",
        subtitle: "แปลคำเดี่ยว ประโยคยาว และเจาะลึกคำศัพท์/ไวยากรณ์ญี่ปุ่นและอังกฤษเป็นไทย",
        bullets: [
          "กด Enter เพื่อแปลทันที และ Shift+Enter เพื่อขึ้นบรรทัดใหม่ (รองรับ IME ภาษาญี่ปุ่น) หรือลากคลุมเฉพาะคำที่ต้องการแล้วกดแปลเพื่อแปลเฉพาะส่วนที่เลือก",
          "ระบบค้นหาจาก Saved Text → แคชในเครื่อง → พจนานุกรมในเครื่องก่อนเสมอ (0 Token) เมื่อพบคำในพจนานุกรมจะขึ้นป้าย “จากพจนานุกรมในเครื่อง (0 Token)” และกด “แปลละเอียดด้วย AI” เพิ่มได้",
          "การ์ด “คำในประโยค (0 Token)” ใต้ผลแปลภาษาญี่ปุ่น (หลักการ Yomitan Longest-Match): แยกประโยคยาวเป็นคำศัพท์พร้อมคำอ่าน ความหมายไทย รูปผันกริยา และระดับ JLPT คลิกสร้าง Flashcard ได้ทันทีโดยไม่เปลือง AI Token",
          "โหมด “บริบทต่อเนื่อง (0/3)” ปิดเป็นค่าเริ่มต้นเพื่อให้คำเดี่ยวค้นจากพจนานุกรมได้ทันที เปิดเมื่อต้องการให้ AI จำบทสนทนาก่อนหน้าสูงสุด 3 ประโยค (กด “ล้างบริบท” ได้ทุกเมื่อ)",
          "รองรับการแปลและ “วิเคราะห์คำศัพท์และไวยากรณ์เชิงลึก” ผ่านทั้ง Local AI, Gemini และผู้ให้บริการ Cloud AI ค่ายอื่น (OpenAI, OpenRouter, Groq, DeepSeek, Claude, Custom) พร้อมปุ่ม “แปลละเอียดด้วย Gemini AI” เมื่อใช้ Local AI",
        ],
        offlineNote: "ออฟไลน์ได้สำหรับคำในพจนานุกรม แคชเดิม Saved Text หรือเมื่อเชื่อม Local AI สำเร็จ",
        action: {
          key: "guide.features.action-translation-local",
          label: "ตั้งค่าโหมด Zero-Token",
          targetCategory: "local-cloud",
        },
      },
      {
        key: "guide.features.ocr",
        title: "Text Extractor / OCR (จับภาพเกม / มังงะ / รูปภาพ)",
        subtitle: "ลากครอบหน้าจอแบบ PowerToys หรืออัปโหลดรูป แก้ไขข้อความ แล้วแปลได้ทันทีในหน้าเดียว",
        bullets: [
          "มี 3 โหมด: Screen Region Capture (กด Ctrl+Shift+E หรือคีย์ลัดที่ตั้งเอง รวมถึงปุ่มข้างเมาส์ Mouse3–Mouse5 จากแอปใดก็ได้บน Windows Desktop), Upload Image (JPG/PNG/WEBP สูงสุด 8MB) และ Manual Text Extractor พร้อมระบบกันภาพพื้นหลังเรียบ (Blank Guard)",
          "เลือก OCR Engine ได้ 3 แบบในหมวด “Desktop App”: “Auto (Hybrid)” (ค่าเริ่มต้น: Windows OCR 0 Quota ก่อนแล้วค่อยสลับไป Gemini อัตโนมัติ), “Windows OCR” (0 Quota เท่านั้น) และ “Gemini AI” (แม่นยำสูงสุด)",
          "ระบบล้างข้อความ OCR อัตโนมัติ 2 ชั้น: ชั้นที่ 1 ล้างขยะ OCR แบบ 0 Token อัตโนมัติ (ตัดตัวอักษรภาษาอื่นหลงมา, เศษตัวพิมพ์เล็กติดคำ, ลูกศร UI เกม ▼ พร้อมปุ่มคืนค่าต้นฉบับ) และชั้นที่ 2 ปุ่ม “แก้คำผิดด้วย AI” สำหรับคำที่อ่านเพี้ยนหนัก",
          "บน Desktop มีแคชภาพ OCR ในเครื่อง (ขึ้นป้าย “จากแคช (0 Token)” เมื่อจับภาพเดิมซ้ำ) มีการ์ด “คำในประโยค (0 Token)” ใต้ผลแปล และปุ่ม “อ่านใหม่ด้วย AI (Gemini)” ในคลิกเดียวหาก Windows OCR อ่านเพี้ยน",
          "สามารถกดแปลตรงจากหน้า Text Extractor ได้ทันที โดยใช้ระบบค้นหาในเครื่อง (Saved Text → แคช → พจนานุกรม) และผู้ให้บริการ Local AI / Cloud AI ที่เลือกไว้ หากใช้ Cloud AI ค่ายอื่นโดยไม่มี Gemini Key ให้ตั้ง OCR เป็น “Windows OCR” พร้อมติดตั้งชุดภาษาญี่ปุ่น (Windows Settings → Time & language → Language & region → Add Japanese)",
        ],
        offlineNote: "Windows OCR และแคชภาพ OCR ทำงานออฟไลน์และไม่ใช้ Token เมื่อเครื่องมีชุดภาษาที่ต้องการ",
        action: {
          key: "guide.features.action-ocr-desktop",
          label: "ไปที่ Desktop App (ตั้งค่า OCR)",
          targetCategory: "desktop",
        },
        screenshot: {
          key: "guide.features.shot-ocr-engine",
          caption: "ภาพตัวอย่าง: ตัวเลือก OCR Engine และสถานะ Windows Language Packs ใน Desktop App",
        },
      },
      {
        key: "guide.features.screen-translator",
        title: "ScreenTranslator (แปลหน้าจอเกม & Visual Novel แบบเรียลไทม์)",
        subtitle: "หน้าต่าง Overlay ลอยทับเกม พร้อมเมนูตั้งค่าแยก 6 หมวดหมู่, Auto-OCR, Game Hook, AI Streaming และชี้คำแปลไทย 0 Token",
        bullets: [
          "จัดการง่ายผ่าน 6 หมวดหมู่ด้านซ้าย: การตั้งค่าหลัก (ภาษา + ช่องทางรับข้อความ OCR / HOOK / Clipboard), เครื่องมือแปลภาษา, การแสดงผล Overlay, กรองข้อความ & โปรไฟล์เกม (.exe), เสียงอ่าน & Anki และ ประวัติ & ทดสอบ",
          "3 ช่องทางรับข้อความจากเกม: 1) Auto-OCR ปักหมุดกรอบจับภาพเปลี่ยนอัตโนมัติ (dHash + Typewriter Debounce + Windows OCR 0 Token + Contrast Enhance + Local Neural MangaOCR), 2) Game Text Hook Bridge (Server 127.0.0.1:9009 WS/HTTP และ Client ต่อ Textractor/Agent/LunaHook แบบไม่ฉีด DLL พร้อมล็อก Thread และป้ายชื่อตัวละคร Speaker Badge), 3) Clipboard Auto-Translate",
          "เครื่องมือแปลเร็วและเทียบคู่ได้: เลือก Google Free / Bing Free (0 Quota, ~150–300ms) หรือ AI ที่ตั้งไว้ พร้อมโหมดเทียบคู่ 2 เครื่องพร้อมกัน และ “โหมด Streaming คำแปล AI” ให้คำแปลไทยไหลขึ้นทีละคำบน Overlay ทันทีไม่ต้องรอจบประโยค",
          "Floating Overlay ครบเครื่อง: ปรับสีตัวอักษรต้นฉบับ/คำแปล ขนาดฟอนต์ จัดชิดซ้าย/กึ่งกลาง ความเข้มพื้นหลัง และโหมดคลิกทะลุ (Click-Through) บนแถบหัว Overlay กดได้ทันทีทั้ง ปักหมุดกรอบ OCR ใหม่ (ลบกรอบเก่าแทนที่ทันที), เริ่ม/หยุด Auto-OCR, สแกนทันที, Reload แปลใหม่ข้ามแคช, Save Text ทั้งประโยค, ย้อนดู/ลบประวัติเฉพาะรายการ และล้างประวัติทั้งหมด",
          "ชี้คำศัพท์บน Overlay (0 Token): เอาเมาส์ชี้หรือคลิกคำญี่ปุ่นเพื่อดูความหมายไทย + รูปผันกริยา พร้อมกดปุ่ม “Save Text” (เลือกเก็บเฉพาะคำนั้นเข้า Saved Text สดๆ), “สร้าง Flashcard” หรือส่งเข้า “Anki” (AnkiConnect แนบภาพหน้าจอเกม + เสียงอ่าน TTS จาก Web Speech / VOICEVOX / Windows SAPI5)",
          "แคชแยกเฉพาะของ ScreenTranslator (kotoba-screen-translator-cache-v1): แยกจากแคชหลักของ Kotoba 100% — ในหน้าประวัติจะสแกนหาคำใหม่ที่ไม่มีในพจนานุกรมแบบ 0 Token แล้วขึ้นถามให้กดเก็บเข้าแคช ScreenTranslator (มีปุ่มให้ AI ช่วยเติมความหมาย) เพื่อนำมาชี้แปลบน Overlay ได้ทันที",
        ],
        offlineNote:
          "โหมด WinOCR + Game Hook + พจนานุกรม 228k คำ + แคช ScreenTranslator + Local AI ทำงานออฟไลน์ 0 Token ได้ครบ (Google/Bing Free ใช้เน็ตแต่ไม่เสียโควตา API)",
        action: {
          key: "guide.features.action-screen-translator-desktop",
          label: "ไปที่ Desktop App (ตรวจ Windows OCR)",
          targetCategory: "desktop",
        },
      },
      {
        key: "guide.features.saved-flashcards",
        title: "Saved Text & Flashcards (คลังข้อความและบัตรคำทบทวน)",
        subtitle: "เก็บบทสนทนาหรือคำศัพท์ที่ชอบไว้ค้นหา แก้ไข วิเคราะห์เชิงลึก และทบทวนแบบออฟไลน์",
        bullets: [
          "กด “บันทึกข้อความ (Save Text)” หรือ “สร้าง Flashcard” จากหน้า Translation, Text Extractor และบน ScreenTranslator Floating Overlay (เลือกบันทึกได้ทั้งแบบ “ทั้งประโยค” จากแถบหัว Overlay หรือชี้คำแล้วกด “Save Text” เพื่อเก็บเฉพาะคำศัพท์นั้น) โดยหน้า Saved Text จะซิงก์รายการใหม่ขึ้นมาแสดงทันที",
          "หน้า Saved Text รองรับค้นหา กรองตามภาษา แก้ไขข้อความ และสั่งวิเคราะห์คำศัพท์เชิงลึกเพิ่มเติมจากรายการที่บันทึกไว้ได้",
          "หน้า Flashcards รองรับสลับลำดับการ์ด (Shuffle), เปิด/ปิดเสียงอ่าน (Furigana), พลิกดูคำตอบ และทำเครื่องหมายจำได้แล้วโดยไม่ต้องต่อเน็ต",
          "ข้อความที่บันทึกไว้ใน Saved Text ยังช่วยให้หน้าแปลดึงคำตอบเดิมขึ้นมาแสดงได้ทันทีโดยไม่เสียโควตา",
        ],
        offlineNote: "เปิดอ่าน แก้ไข และทบทวนข้อมูลที่บันทึกไว้ได้ 100% แบบออฟไลน์และ 0 Token",
      },
      {
        key: "guide.features.personalization",
        title: "Personalization · Motion & Animation (ธีม พื้นหลัง และแอนิเมชัน)",
        subtitle: "ปรับแต่งหน้าตา Kotoba ให้สบายตาและเหมาะกับเครื่องของคุณ",
        bullets: [
          "แท็บ Background: ตั้งพื้นหลังเป็นรูปภาพ (Picture), สีพื้น (Solid Color) หรือสไลด์โชว์ (Slideshow) พร้อมปรับ Dark Overlay และ Overlay Opacity ให้ข้อความอ่านง่าย",
          "แท็บ Colors: เลือกโหมดสี Light / Dark / System, เปิด/ปิด Transparency effects และเลือก Accent color ตามต้องการ",
          "สวิตช์ “Enable Animations”: เปิด/ปิดแอนิเมชันทั่วทั้งโปรแกรม (เมื่อปิด ไอคอน GIF ในหน้า Settings จะหยุดค้างที่เฟรมแรกเพื่อความสบายตาและลดการใช้ทรัพยากร)",
          "ปุ่ม “Reset Personalization” จะรีเซ็ตเฉพาะพื้นหลัง สี และความโปร่งแสงเท่านั้น ไม่ลบคำศัพท์ Flashcards หรือ API Key",
        ],
        offlineNote: "การปรับแต่งทั้งหมดเก็บอยู่ในเครื่องของคุณและทำงานออฟไลน์ได้ 100%",
        action: {
          key: "guide.features.action-personalization",
          label: "ไปที่ Personalization · Motion & Animation",
          targetCategory: "personalization",
        },
      },
      {
        key: "guide.features.data",
        title: "Data (แคชภาพ OCR และล้างข้อมูล)",
        subtitle: "จัดการพื้นที่จัดเก็บและล้างข้อมูลเมื่อต้องการเริ่มต้นใหม่",
        bullets: [
          "บนแอป Desktop สามารถกด “ล้างแคชภาพ OCR” แยกต่างหากได้โดยไม่ลบคำศัพท์ที่บันทึกไว้",
          "แคชของ ScreenTranslator (ทั้งแคชคำแปลเกมและคำศัพท์ใหม่ที่กดเก็บไว้ใน kotoba-screen-translator-cache-v1) ถูกแยกออกจากแคชคำแปลหลัก สามารถจัดการหรือล้างเฉพาะส่วนได้ที่เมนู ScreenTranslator → ประวัติ & ทดสอบ",
          "ปุ่ม “Clear All Data” ในหมวด “Data” จะลบคำศัพท์ ข้อความที่บันทึก Flashcards และแคชคำแปลทั้งหมด (ไม่สามารถย้อนกลับได้) แต่จะยังคงการตั้งค่าหลัก API Key และชุดพจนานุกรมในเครื่องไว้",
        ],
        offlineNote: "ข้อมูลทั้งหมดเก็บอยู่ในเครื่องของคุณเท่านั้น",
        action: {
          key: "guide.features.action-data",
          label: "ไปที่ Data",
          targetCategory: "data",
        },
      },
    ],
  },

  troubleshootFaq: {
    key: "guide.trouble-faq.section",
    troubleshootHeading: "แก้ปัญหาที่พบบ่อย",
    troubleshootIntro: "คลิกที่อาการที่พบเพื่อดูสาเหตุและวิธีแก้ไขแบบเร็ว",
    troubleshootItems: [
      {
        key: "guide.trouble.disconnected",
        symptom: "ใส่ API Key แล้วแต่ยังขึ้น “ไม่สามารถเชื่อมต่อ Gemini API ได้”",
        causes: [
          "คัดลอกคีย์มาไม่ครบ มีช่องว่างเกิน หรือคีย์ถูกยกเลิกไปแล้ว",
          "อินเทอร์เน็ตหลุด หรือ VPN/ไฟร์วอลล์บล็อกการเชื่อมต่อหา Google",
          "โควตาโปรเจกต์หมดหรือถูกจำกัดสิทธิ์",
        ],
        fixes: [
          "รอ 2–3 วินาทีหลังกด Save แล้วลองกดปุ่ม “Recheck” อีกครั้ง",
          "ตรวจคีย์ใน Google AI Studio แล้ววางใหม่ในช่อง “ใส่คีย์ใหม่เพื่อแทนที่คีย์เดิม” และกด “Save”",
          "ลองปิด VPN ชั่วคราวแล้วกด “Recheck”",
        ],
        action: {
          key: "guide.trouble.action-gemini",
          label: "ไปที่ Gemini API Configuration",
          targetCategory: "gemini",
        },
      },
      {
        key: "guide.trouble.cloud-ai-fail",
        symptom: "เลือก Cloud AI ค่ายอื่น (OpenAI / OpenRouter / Groq / DeepSeek / Claude / Custom) แล้วแปลไม่ได้",
        causes: [
          "ยังไม่ได้บันทึก API Key ของค่ายนั้น หรือคีย์หมดอายุ/เครดิตหมด",
          "ชื่อ “Model ID” ว่างอยู่ พิมพ์ผิด หรือบัญชีไม่มีสิทธิ์เข้าถึงโมเดลนั้น",
          "กรณี Custom AI: กรอก Base URL ที่ไม่ใช่ https:// สาธารณะ (เช่น http:// หรือ localhost)",
        ],
        fixes: [
          "ไปที่ “Gemini API Configuration” เลือกค่ายที่ต้องการ วาง API Key แล้วกด “Save”",
          "กด “โหลดรายชื่อโมเดล” หรือเลือกจากปุ่มโมเดลแนะนำ จากนั้นกด “ทดสอบการเชื่อมต่อ”",
          "หากใช้เซิร์ฟเวอร์ AI บนเครื่องตัวเอง (localhost) ให้ไปตั้งค่าใน “Local Cloud & Zero-Token Mode” แทน Custom Cloud AI",
        ],
        action: {
          key: "guide.trouble.action-cloud-ai",
          label: "ไปตั้งค่า Cloud AI",
          targetCategory: "gemini",
        },
      },
      {
        key: "guide.trouble.cloud-ai-ocr",
        symptom: "ใช้ Cloud AI ค่ายอื่น (ไม่ใช่ Gemini) แล้วจับภาพ OCR ไม่ได้",
        causes: [
          "ผู้ให้บริการอย่าง OpenAI, OpenRouter, Groq, DeepSeek, Claude และ Custom ใช้สำหรับแปลข้อความและวิเคราะห์คำศัพท์เท่านั้น ไม่ได้ใช้เป็น OCR Engine",
          "OCR Engine ยังตั้งเป็น “Gemini AI” ทั้งที่ไม่ได้ใส่ Gemini API Key",
        ],
        fixes: [
          "กดปุ่ม “สลับ OCR เป็น Windows OCR” ในหน้าตั้งค่า Cloud AI หรือไปที่หมวด “Desktop App” แล้วเลือก “Windows OCR” (0 Quota)",
          "ติดตั้งชุดภาษาญี่ปุ่นใน Windows (Windows Settings → Time & language → Language & region → Add Japanese) เพื่อให้ Windows OCR อ่านภาษาญี่ปุ่นได้ แล้วส่งข้อความไปแปลด้วย Cloud AI ค่ายที่เลือกไว้ตามปกติ",
        ],
        action: {
          key: "guide.trouble.action-cloud-ocr",
          label: "ไปตั้งค่า OCR ใน Desktop App",
          targetCategory: "desktop",
        },
      },
      {
        key: "guide.trouble.dict-not-matching",
        symptom: "แปลคำเดี่ยวแต่ไม่ขึ้น “จากพจนานุกรมในเครื่อง (0 Token)”",
        causes: [
          "ปิดสวิตช์ “เปิดใช้งานพจนานุกรมในเครื่อง” อยู่ หรือลบชุดเริ่มต้นออกไปแล้ว",
          "เปิดปุ่ม “บริบทต่อเนื่อง” พร้อมมีประโยคก่อนหน้าค้างอยู่ หรือพิมพ์เป็นประโยคยาวมากกว่าคำเดี่ยว",
          "คำดังกล่าวไม่อยู่ในชุดเริ่มต้น 572 คำ (และยังไม่ได้นำเข้า Pack เพิ่ม)",
        ],
        fixes: [
          "ตรวจว่าปิด “บริบทต่อเนื่อง” หรือกด “ล้างบริบท” บนหน้า Translation แล้ว",
          "ตรวจว่าสวิตช์ “เปิดใช้งานพจนานุกรมในเครื่อง” เปิดอยู่ และลองทดสอบคำใน “จัดการชุดพจนานุกรม” → “ทดสอบค้นหาแบบออฟไลน์ (0 Token)” (หรือกด “กู้คืนชุดเริ่มต้น”)",
          "หากเป็นคำนอกชุดเริ่มต้น สามารถนำเข้าไฟล์เสริมผ่าน “นำเข้า Pack (.json)” หรือปล่อยให้ AI ช่วยแปล (และเก็บลงแคชไว้ใช้ซ้ำครั้งหน้า)",
        ],
        action: {
          key: "guide.trouble.action-dict",
          label: "ไปที่ Local Cloud & Zero-Token Mode",
          targetCategory: "local-cloud",
        },
      },
      {
        key: "guide.trouble.local-ai-fail",
        symptom: "เปิด Local AI แล้วแปลไม่ได้หรือขึ้นว่าเชื่อมต่อไม่สำเร็จ",
        causes: [
          "ยังไม่ได้เปิดโปรแกรม Ollama หรือ LM Studio (หรือยังไม่ได้กด Start Server ใน LM Studio)",
          "ยังไม่ได้เลือกโมเดลในช่อง “โมเดลที่ใช้แปล (Model)”",
          "พิมพ์ URL ที่ไม่ใช่ http://127.0.0.1:<port> หรือ http://localhost:<port>",
        ],
        fixes: [
          "เปิด Ollama (ตรวจสอบไอคอนที่ System Tray หรือรัน ollama pull qwen2.5:7b ใน PowerShell เพื่อโหลดโมเดลก่อน) หรือเปิด LM Studio → แท็บ Developer → กด Start Server",
          "เลือก Preset ที่ตรงกับโปรแกรมแล้วกด “ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล” จากนั้นเลือกโมเดล",
          "หากอยากให้สลับไปใช้ Cloud AI อัตโนมัติตอนปิด Ollama ให้เปิดสวิตช์ “สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง” หรือกด “ลองแปลด้วย Gemini AI แทน” เป็นครั้ง ๆ",
        ],
        action: {
          key: "guide.trouble.action-local-ai",
          label: "ไปตั้งค่า Local AI",
          targetCategory: "local-cloud",
        },
      },
      {
        key: "guide.trouble.win-ocr-jp",
        symptom: "Windows OCR อ่านภาษาญี่ปุ่นไม่ได้ หรือสลับไปใช้ Gemini ตลอด",
        causes: [
          "เครื่อง Windows ยังไม่ได้ติดตั้งชุดภาษาญี่ปุ่น (ja-JP)",
          "ตัวอักษรในภาพเล็กเกินไป ฟอนต์แต่งจัด แนวตั้ง หรือฉากหลังรก",
        ],
        fixes: [
          "เช็กป้ายสถานะ Windows Language Packs ในหมวด “Desktop App” ว่า ja-JP ขึ้นเครื่องหมาย ✓ หรือไม่",
          "ถ้ายังไม่ขึ้น ให้ติดตั้งที่ Windows Settings → Time & language → Language & region → Add Japanese แล้วเปิดแอปใหม่",
          "หากภาพฟอนต์อ่านยาก (เช่น มังงะลายมือหรือข้อความแนวตั้ง) แนะนำให้เลือก “Auto (Hybrid)”, “Gemini AI” หรือกดปุ่ม “อ่านใหม่ด้วย AI (Gemini)” หลังจับภาพ",
        ],
        action: {
          key: "guide.trouble.action-desktop",
          label: "ไปที่ Desktop App",
          targetCategory: "desktop",
        },
      },
      {
        key: "guide.trouble.shortcut-conflict",
        symptom: "คีย์ลัดจับภาพหน้าจอบน Desktop (Ctrl+Shift+E) กดไม่ติด",
        causes: [
          "คีย์ลัดซ้ำกับโปรแกรมอื่นที่เปิดอยู่ (ในหมวด Desktop App จะขึ้นว่า “ถูกโปรแกรมอื่นใช้งานอยู่”)",
        ],
        fixes: [
          "ไปที่หมวด “Desktop App” → “ตั้งค่าคีย์ลัด (Keybinds)” แล้วคลิกที่ปุ่มคีย์ลัดเพื่อกดตั้งปุ่มใหม่ได้ทันที (รองรับทั้งคีย์บอร์ด เช่น Alt+Q, F8 และปุ่มข้างเมาส์ Mouse3 / Mouse4 / Mouse5) หรือกดรีเซ็ตกลับเป็นค่าเริ่มต้น",
          "หรือเปิดหน้า Text Extractor แล้วกดปุ่ม “Capture Screen Text” จากในแอปแทน",
        ],
        action: {
          key: "guide.trouble.action-shortcut",
          label: "เช็กคีย์ลัดใน Desktop App",
          targetCategory: "desktop",
        },
      },
      {
        key: "guide.trouble.screen-translator-slow",
        symptom: "ScreenTranslator แปลหน้าจอเกมช้า หรืออยากให้เด้งไวระดับเรียลไทม์",
        causes: [
          "ตั้งเครื่องมือแปลหลัก (Primary) เป็น AI แบบไม่เปิด Streaming หรือใช้ Local AI โมเดลใหญ่บน CPU",
          "ค่า “ความถี่ตรวจจับภาพเปลี่ยน” และ “รอข้อความนิ่ง (Typewriter)” ใน Auto-OCR ตั้งไว้สูงเกินไป",
        ],
        fixes: [
          "ไปที่เมนู ScreenTranslator → หมวด “เครื่องมือแปลภาษา” เลือกเครื่องมือหลักเป็น “Google Free” หรือ “Bing Free” (เร็ว ~150–300ms, 0 Quota) หรือเปิด “โหมด Streaming คำแปล AI” ให้คำแปลไหลขึ้นทีละคำ",
          "หากต้องการทั้งเร็วและสละสลวย ให้ตั้ง Primary = Google Free + Secondary = AI (ซับ Google เด้งให้อ่านก่อนทันที แล้วซับ AI ขึ้นแถวที่ 2 ตามมา)",
          "ในหมวด “การตั้งค่าหลัก” → แท็บ OCR ลองลด “ความถี่ตรวจจับภาพเปลี่ยน” เป็น 150–200ms และ “รอข้อความนิ่ง (Typewriter)” เป็น 0–60ms หากเกมไม่ได้พิมพ์ไหลทีละตัว",
        ],
      },
      {
        key: "guide.trouble.screen-translator-overlay",
        symptom: "อัปเดต Kotoba-Setup.exe แล้วไม่เห็นหน้าจอใหม่ หรือเผลอล็อกคลิกทะลุบน Overlay",
        causes: [
          "Kotoba ตัวเก่ายังเปิดค้างอยู่ใน System Tray (มุมขวาล่าง) ขณะติดตั้งทับ",
          "เปิดโหมด “คลิกทะลุ (Click-Through)” อยู่ ทำให้คลิกที่หน้าต่าง Overlay ไม่ได้",
        ],
        fixes: [
          "คลิกขวาที่ไอคอน Kotoba ใน System Tray มุมขวาล่าง → เลือก Quit / ออกจากโปรแกรมให้สนิทก่อนติดตั้งทับหรือเปิดใหม่",
          "หากล็อกคลิกทะลุอยู่ ให้ปลดล็อกได้จากเมนู ScreenTranslator (ปุ่ม “ล็อกคลิกทะลุ” ด้านบน) หรือจากเมนูคลิกขวาใน System Tray",
        ],
      },
    ],
    faqHeading: "คำถามที่พบบ่อย (FAQ)",
    faqItems: [
      {
        key: "guide.faq.free-to-use",
        question: "ต้องเสียเงินซื้อแพ็กเกจหรือพจนานุกรมกับ Kotoba ไหม?",
        answer:
          "ไม่ต้องซื้อแพ็กเกจใด ๆ กับแอปครับ Kotoba ออกแบบให้คุณใช้ API Key ของตัวเอง (เช่น Gemini, OpenRouter โมเดล :free หรือ Groq ที่มีระดับใช้งานฟรีตามเงื่อนไขล่าสุดของแต่ละค่าย) ควบคู่กับแคช พจนานุกรมในเครื่อง และ Local AI เพื่อลดการใช้โควตาให้น้อยที่สุด",
        verifyExternal: true,
      },
      {
        key: "guide.faq.multi-cloud-providers",
        question: "ใช้ OpenAI, OpenRouter, Groq, DeepSeek หรือ Claude แทน Gemini ได้ไหม?",
        answer:
          "ได้ครับ ไปที่ Settings → “Gemini API Configuration” แล้วเลือกค่ายที่ต้องการใน “ผู้ให้บริการ Cloud AI หลัก (Active Provider)” ใส่ API Key และ Model ID ได้เลย (คีย์ทุกค่ายเข้ารหัสด้วย Windows DPAPI บน Desktop) ทั้งนี้ค่ายอื่นใช้สำหรับการแปลและวิเคราะห์คำศัพท์ ส่วน OCR บน Windows ให้เลือก “Windows OCR” เพื่อใช้งานฟรี 0 Quota ได้ทันที",
        action: {
          key: "guide.faq.action-cloud-providers",
          label: "ไปเลือกผู้ให้บริการ Cloud AI",
          targetCategory: "gemini",
        },
      },
      {
        key: "guide.faq.context-mode",
        question: "ปุ่ม “บริบทต่อเนื่อง (0/3)” บนหน้า Translation คืออะไร?",
        answer:
          "คือการแนบประโยคที่คุณแปลล่าสุด (สูงสุด 3 ประโยค เก็บเฉพาะในเซสชันปัจจุบัน) ส่งให้ AI ช่วยตีความสรรพนามและน้ำเสียงของบทสนทนาต่อเนื่อง ค่าเริ่มต้นถูกปิดไว้เพื่อให้การค้นคำเดี่ยวใช้พจนานุกรมในเครื่อง (0 Token) ได้เสมอ และคุณสามารถเปิดตอนแปลนิยาย/บทสนทนาหรือกด “ล้างบริบท” ได้ตลอดเวลา",
      },
      {
        key: "guide.faq.local-dict-vs-local-ai",
        question: "“พจนานุกรมในเครื่อง” กับ “Local AI” ต่างกันอย่างไร?",
        answer:
          "พจนานุกรมในเครื่องใช้เปิดคำเดี่ยวและคำผัน ตอบทันทีและไม่ต้องใช้การ์ดจอ ส่วน Local AI คือการให้คอมของคุณรันโมเดล AI (ผ่าน Ollama / LM Studio) เพื่อแปลประโยคยาวและวิเคราะห์บริบทแบบ 0 Token โดยใช้ RAM/GPU ของเครื่อง",
        action: {
          key: "guide.faq.action-local-cloud",
          label: "ดูทั้งสองระบบใน Local Cloud & Zero-Token Mode",
          targetCategory: "local-cloud",
        },
      },
      {
        key: "guide.faq.dict-badge-meaning",
        question: "ป้าย “จากพจนานุกรมในเครื่อง (0 Token)” แปลว่าคำแปลถูก 100% ใช่ไหม?",
        answer:
          "ป้ายนี้บอกว่าผลลัพธ์มาจากฐานข้อมูลในเครื่องโดยไม่ใช้โควตา AI เท่านั้น หากคำนั้นมีหลายความหมาย คำพ้องเสียง หรือมาจากชุดนำเข้าที่มีป้าย “AI ยังไม่ตรวจ” คุณสามารถกดปุ่ม “แปลละเอียดด้วย AI” เพื่อตรวจซ้ำตามบริบทได้ทันที",
      },
      {
        key: "guide.faq.silent-gemini-spend",
        question: "เปิด Local AI ไว้แล้วลืมเปิด Ollama แอปจะแอบใช้โควตาคลาวด์ไหม?",
        answer:
          "ไม่ครับ ค่าเริ่มต้นของสวิตช์ “สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง” ถูกปิดไว้เพื่อป้องกันการใช้โควตาโดยไม่ตั้งใจ แอปจะขึ้นแจ้งเตือนและให้คุณตัดสินใจกด “ลองแปลด้วย Gemini AI แทน” เอง (และหากคุณเลือกเปิดสวิตช์สลับอัตโนมัติไว้ ระบบจะสลับไปใช้ผู้ให้บริการ Cloud AI หลักที่คุณตั้งค่าไว้)",
        action: {
          key: "guide.faq.action-local-ai-fallback",
          label: "ตรวจสอบสวิตช์ใน Local Cloud & Zero-Token Mode",
          targetCategory: "local-cloud",
        },
      },
      {
        key: "guide.faq.reinstall-data",
        question: "ถอนการติดตั้งหรืออัปเดต Kotoba ข้อมูลคำศัพท์และ API Key จะหายไหม?",
        answer:
          "บนแอป Desktop ข้อมูลผู้ใช้และคีย์ที่เข้ารหัส (gemini-key.bin, cloud-ai-keys.bin) เก็บแยกไว้ในโฟลเดอร์โปรไฟล์ (เปิดดูได้จากหมวด “Desktop App”) การอัปเดตปกติจะไม่ลบข้อมูลของคุณ แต่หากล้างโปรไฟล์/ข้อมูลเบราว์เซอร์ แคชและพจนานุกรมใน IndexedDB จะถูกล้างไปด้วย (ชุดเริ่มต้น 572 คำสามารถกู้คืนได้ใหม่เมื่อเปิดแอป)",
      },
      {
        key: "guide.faq.screen-translator-cache",
        question: "แคชของ ScreenTranslator กับแคชคำแปลหลักของ Kotoba ใช้ร่วมกันไหม?",
        answer:
          "แยกออกจากกัน 100% ครับ ScreenTranslator ใช้ฐานข้อมูลเฉพาะชื่อ kotoba-screen-translator-cache-v1 แยกเก็บทั้งคำแปลประโยคเกมและคำศัพท์ใหม่ที่คุณกดบันทึกจากหน้าประวัติ ScreenTranslator เพื่อไม่ให้บทสนทนาเกมมาปนกับแคชหน้า Translation/OCR หลัก และคำศัพท์ที่เก็บไว้ในแคช ScreenTranslator จะถูกนำไปแสดงป๊อปอัปตอนชี้คำบน Floating Overlay ด้วย",
      },
      {
        key: "guide.faq.screen-translator-hook-safe",
        question: "Game Text Hook Bridge ใน ScreenTranslator ปลอดภัยกับ Antivirus และเกมที่มี Anti-Cheat ไหม?",
        answer:
          "ปลอดภัยครับ เพราะ Kotoba ไม่ได้ฉีด DLL เข้าโปรเซสเกมเอง แต่ใช้การเชื่อมต่อแบบ Loopback WebSocket/HTTP ภายในเครื่อง (127.0.0.1 เท่านั้น) เพื่อรับข้อความจาก Textractor, Agent หรือ LunaHook จึงไม่ทำให้ Antivirus ลบไฟล์หรือกระทบ Anti-Cheat ของเกมออนไลน์",
      },
      {
        key: "guide.faq.pack-import-limits",
        question: "นำเข้าไฟล์พจนานุกรม (.json) ได้ใหญ่สุดแค่ไหน และมีชุดพร้อมดาวน์โหลดไหม?",
        answer:
          "รองรับไฟล์รูปแบบ kotoba-dictionary-pack เวอร์ชัน 1 ขนาดไม่เกิน 25 MB และสูงสุด 50,000 คำต่อ 1 ไฟล์ นอกจากนี้ในหน้า “จัดการชุดพจนานุกรม” ยังมีปุ่มดาวน์โหลดและติดตั้งอัตโนมัติสำหรับชุดคำศัพท์ JMdict แปลไทย (รวมสูงสุด 228,401 คำ แยก Pack ไม่ซ้ำกัน) และ Grammar Pack N5–N1 ให้ใช้งานทันทีแบบ 0 Token ครับ",
      },
    ],
  },
};

/**
 * Validates that a Guide external URL strictly uses `https://` with no embedded credentials.
 */
export function isSafeGuideExternalUrl(url: string): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed !== url) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.length > 0 &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

export interface GuideElectronExternalApi {
  isElectron?: boolean;
  openExternal?: (url: string) => Promise<void>;
}

/**
 * Opens an external `https://` link via Electron IPC when running on Desktop.
 * Returns `true` if handled via Electron `openExternal`, or `false` when the caller
 * should let a standard `<a target="_blank" rel="noopener noreferrer">` handle it (or ignore invalid URLs).
 */
export function openGuideExternalUrl(
  url: string,
  electronApi?: GuideElectronExternalApi | null
): boolean {
  if (!isSafeGuideExternalUrl(url)) return false;
  if (electronApi?.isElectron && typeof electronApi.openExternal === "function") {
    void electronApi.openExternal(url);
    return true;
  }
  return false;
}
