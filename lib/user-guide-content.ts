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
  group: "gemini" | "local-ai" | "client";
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
    description: "วิธีขอ ใส่ เปลี่ยน และดูแลความปลอดภัย Gemini API Key",
  },
  {
    id: "zero-token",
    key: "guide.tab.zero-token",
    label: "Zero-Token",
    description: "เข้าใจแคชคำแปล พจนานุกรมในเครื่อง และ Local AI แบบง่าย ๆ",
  },
  {
    id: "quota-errors",
    key: "guide.tab.quota-errors",
    label: "โควตา/Error",
    description: "Token คืออะไร และต้องทำอย่างไรเมื่อขึ้นข้อความแจ้งเตือน",
  },
  {
    id: "features",
    key: "guide.tab.features",
    label: "ฟีเจอร์",
    description: "วิธีใช้ Text Extractor (OCR), Saved Text, Flashcards และล้างข้อมูล",
  },
  {
    id: "troubleshoot-faq",
    key: "guide.tab.troubleshoot-faq",
    label: "แก้ปัญหา/FAQ",
    description: "ตารางอาการพบบ่อยและคำถามยอดฮิตสำหรับมือใหม่",
  },
]);

export const USER_GUIDE_CONTENT: UserGuideContent = {
  meta: {
    key: "guide.meta.root",
    title: "คู่มือการใช้งาน (User Guide)",
    subtitle: "ตั้งค่า Gemini API Key, โหมดประหยัดโควตา (Zero-Token) และวิธีแก้ปัญหาพบบ่อย",
    backLabel: "Settings",
  },
  tabs: GUIDE_TABS,

  quickStart: {
    key: "guide.quick-start.section",
    heading: "เริ่มต้นใช้งานใน 6 ขั้นตอน",
    intro:
      "Kotoba แปลภาษาญี่ปุ่นหรืออังกฤษเป็นไทย โดยค้นจากข้อมูลในเครื่องก่อนเสมอ (ฟรี 0 Token) แล้วค่อยส่งให้ AI เมื่อเป็นประโยคใหม่หรือคำที่ยังไม่เคยแปล",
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
        title: "2. ขอ Gemini API Key จาก Google AI Studio",
        body: "หากต้องการแปลประโยคยาว วิเคราะห์ไวยากรณ์ หรือใช้ Gemini OCR ให้สมัครและสร้าง API Key ส่วนตัวที่ Google AI Studio ก่อน (เงื่อนไขสิทธิ์ใช้งาน โควตาฟรี และหน้าตาเว็บอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google)",
        externalLink: {
          key: "guide.quick-start.link-aistudio",
          label: "เปิด Google AI Studio (สร้าง API Key)",
          url: "https://aistudio.google.com/apikey",
          note: "ลิงก์ภายนอก · เงื่อนไข/หน้าตาเว็บอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google",
          verifyExternal: true,
        },
        verifyExternal: true,
      },
      {
        key: "guide.quick-start.step-3",
        title: "3. วางคีย์ใน Kotoba แล้วกด Save",
        body: "บนแอป Windows Desktop เปิดหมวด “Gemini API Configuration” มองหาหัวข้อ “ตั้งค่า Gemini API Key สำหรับโปรแกรมนี้” วางคีย์ลงในช่อง “วาง API Key จาก Google AI Studio” แล้วกด “Save” (ส่วนเวอร์ชันเว็บจะใช้ค่าจากฝั่งเซิร์ฟเวอร์ ไม่ต้องกรอกในหน้านี้)",
        tip: "เมื่อกด Save แล้วแอปจะขึ้น “บันทึก API Key แล้ว” และรีสตาร์ตเซิร์ฟเวอร์ในเครื่องอัตโนมัติ",
        action: {
          key: "guide.quick-start.action-gemini",
          label: "ไปที่ Gemini API Configuration",
          targetCategory: "gemini",
        },
        screenshot: {
          key: "guide.quick-start.shot-gemini-key",
          caption: "ภาพตัวอย่าง: หน้า Gemini API Configuration และช่องกรอก API Key บน Desktop",
        },
      },
      {
        key: "guide.quick-start.step-4",
        title: "4. ตรวจสอบสถานะการเชื่อมต่อ",
        body: "รอสักครู่หรือกดปุ่ม “Recheck” จนกว่าจะเห็นข้อความ “เชื่อมต่อ Gemini API สำเร็จ” หากขึ้น “ไม่สามารถเชื่อมต่อ Gemini API ได้” ให้ตรวจสอบคีย์หรืออินเทอร์เน็ตอีกครั้ง",
        tip: "การกด Save เป็นการบันทึกลงเครื่องเท่านั้น ยังไม่ได้ตรวจสิทธิ์กับ Google จนกว่าสถานะจะขึ้นว่าเชื่อมต่อสำเร็จ",
      },
      {
        key: "guide.quick-start.step-5",
        title: "5. ลองแปลคำหรือประโยคแรก",
        body: "เปิดหน้า Translation พิมพ์คำหรือประโยคภาษาญี่ปุ่น/อังกฤษ แล้วกดแปล คำเดี่ยวพื้นฐานที่อยู่ในชุดเริ่มต้น (572 คำ) จะขึ้นป้าย “จากพจนานุกรมในเครื่อง (0 Token)” ทันทีโดยไม่เสียโควตา",
        tip: "ข้อควรรู้: ถ้าคำที่ทดสอบตรงกับพจนานุกรมหรือแคชในเครื่อง ระบบจะตอบจากเครื่องโดยไม่เรียก Gemini ดังนั้นการลองแปลประโยคใหม่จะช่วยยืนยันการเชื่อมต่อ Gemini ได้ชัดที่สุด",
      },
      {
        key: "guide.quick-start.step-6",
        title: "6. (ทางเลือก) เปิดโหมดประหยัดโควตาและ OCR",
        body: "เข้าไปที่ “Local Cloud & Zero-Token Mode” เพื่อจัดการแคช พจนานุกรมในเครื่อง หรือเชื่อม Ollama / LM Studio สำหรับแปลประโยคแบบ 0 Token และตั้งค่า “Windows OCR” ในหมวด “Desktop App” หากเล่นเกมหรืออ่านมังงะบน Windows",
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
      title: "ยังไม่มี API Key ก็เริ่มลองใช้งานบางส่วนได้ทันที",
      body: "คำศัพท์เดี่ยวในพจนานุกรมชุดเริ่มต้น (572 คำ), แคชคำแปลเดิม, Saved Text และ Flashcards ที่บันทึกไว้ใช้งานได้โดยไม่ต้องใช้ API Key และหากติดตั้ง Ollama / LM Studio ก็สามารถเปิด “เปิดใช้งาน Local AI Mode (Zero-Token)” เพื่อแปลประโยคยาวแบบไม่ใช้ Gemini ได้เช่นกัน",
    },
  },

  apiKey: {
    key: "guide.gemini-key.section",
    heading: "การตั้งค่าและดูแล Gemini API Key",
    intro:
      "Kotoba ให้ผู้ใช้ใช้ API Key ของตัวเองโดยตรง เพื่อให้คุณควบคุมโควตาและค่าใช้จ่ายเองได้ทั้งหมดโดยไม่ต้องซื้อแพ็กเกจผ่านแอป",
    steps: [
      {
        key: "guide.gemini-key.step-create",
        title: "ขั้นที่ 1: สร้างคีย์จาก Google AI Studio",
        body: "ลงชื่อเข้าใช้บัญชี Google ที่ Google AI Studio แล้วสร้าง API Key สำหรับ Gemini จากนั้นคัดลอกข้อความคีย์เก็บไว้ (ระวังอย่าให้มีช่องว่างติดหัวหรือท้ายข้อความ เพราะ Kotoba จะปฏิเสธคีย์ที่มีช่องว่างหรือยาวเกิน 256 ตัวอักษร)",
        externalLink: {
          key: "guide.gemini-key.link-aistudio",
          label: "ไปที่ Google AI Studio",
          url: "https://aistudio.google.com/apikey",
          note: "เงื่อนไขบัญชีและหน้าตาเว็บอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google",
          verifyExternal: true,
        },
        verifyExternal: true,
      },
      {
        key: "guide.gemini-key.step-enter",
        title: "ขั้นที่ 2: บันทึกหรือเปลี่ยนคีย์ในแอป Desktop",
        body: "ไปที่ Settings → “Gemini API Configuration” → หัวข้อ “ตั้งค่า Gemini API Key สำหรับโปรแกรมนี้” วางคีย์ลงในช่อง “วาง API Key จาก Google AI Studio” (หากเคยบันทึกไว้แล้วช่องจะขึ้นว่า “ใส่คีย์ใหม่เพื่อแทนที่คีย์เดิม”) แล้วกด “Save”",
        action: {
          key: "guide.gemini-key.action-open",
          label: "เปิดหน้า Gemini API Configuration",
          targetCategory: "gemini",
        },
        screenshot: {
          key: "guide.gemini-key.shot-key-form",
          caption: "ภาพตัวอย่าง: ปุ่ม Save, Remove และ Recheck ในหน้า Gemini API Configuration",
        },
      },
      {
        key: "guide.gemini-key.step-verify",
        title: "ขั้นที่ 3: รอข้อความยืนยันและตรวจการเชื่อมต่อ",
        body: "หลังบันทึกจะเห็นข้อความ “บันทึก API Key แล้ว” และระบบจะตรวจสถานะอัตโนมัติ หากพร้อมใช้งานจะแสดง “เชื่อมต่อ Gemini API สำเร็จ” คุณสามารถกด “Recheck” ได้ตลอดเวลาเพื่อตรวจซ้ำ",
      },
      {
        key: "guide.gemini-key.step-remove",
        title: "ขั้นที่ 4: วิธีลบคีย์ที่บันทึกไว้",
        body: "หากต้องการลบคีย์ออกจากเครื่อง กดปุ่ม “Remove” (ปุ่มนี้จะแสดงเฉพาะเมื่อคีย์มาจากแหล่งที่บันทึกผ่านแอป) ระบบจะขึ้น “ลบ API Key ที่บันทึกไว้แล้ว” และรีสตาร์ตเซิร์ฟเวอร์ในเครื่องให้ทันที",
        tip: "หมายเหตุ: หากเครื่องของคุณตั้งค่าตัวแปรระบบ GEMINI_API_KEY หรือไฟล์ .env.local ไว้ด้วย ระบบอาจยังดึงคีย์จากแหล่งนั้นมาใช้ต่อแม้ลบคีย์ที่บันทึกในแอปแล้ว",
      },
    ],
    desktopVsWeb: [
      {
        key: "guide.gemini-key.desktop-mode",
        tone: "info",
        title: "แอป Windows Desktop vs เวอร์ชันเว็บ",
        body: "แอป Windows Desktop มีช่องกรอกคีย์ในหน้า “Gemini API Configuration” โดยตรง ส่วนเวอร์ชันเว็บไม่มีช่องกรอกคีย์ในเบราว์เซอร์ แต่จะอ่านจากค่า GEMINI_API_KEY ฝั่งเซิร์ฟเวอร์ (เช่นไฟล์ .env.local สำหรับนักพัฒนา) และซ่อนค่าจริงไว้เสมอ",
      },
      {
        key: "guide.gemini-key.model-note",
        tone: "info",
        title: "โมเดล Gemini ที่แอปใช้",
        body: "Kotoba ใช้โมเดล Gemini ค่าเริ่มต้นของระบบ (gemini-flash-lite-latest หรือค่าที่ตั้งไว้ใน GEMINI_MODEL ฝั่งเซิร์ฟเวอร์) โดยไม่มีปุ่มเปลี่ยนโมเดล Gemini ในหน้า Settings — ตัวเลือก “โมเดลที่ใช้แปล (Model)” ในหน้า Local Cloud ใช้สำหรับ Local AI เท่านั้น",
      },
    ],
    safetyNotes: [
      {
        key: "guide.gemini-key.safety-encryption",
        tone: "tip",
        title: "การเก็บคีย์บน Windows Desktop",
        body: "คีย์ที่คุณกด Save จะถูกเข้ารหัสผ่าน Windows (Electron safeStorage) ลงในโฟลเดอร์ข้อมูลผู้ใช้ของคุณเท่านั้น และไม่ถูกส่งกลับมาแสดงในหน้าจอ (ช่องกรอกจะซ่อนเป็นจุดรหัสผ่านเสมอ) หากระบบเข้ารหัสไม่พร้อม แอปจะปฏิเสธการบันทึกแทนการเก็บแบบไม่เข้ารหัส",
      },
      {
        key: "guide.gemini-key.safety-share",
        tone: "warning",
        title: "ข้อควรระวังเรื่องความปลอดภัย",
        body: "อย่าแชร์ API Key ให้ผู้อื่น อย่าแคปหน้าจอคีย์ขณะคัดลอกจาก Google AI Studio และหากสงสัยว่าคีย์รั่วไหล ให้รีบเข้าไปยกเลิก (Revoke) และสร้างคีย์ใหม่ที่ Google AI Studio ทันที",
      },
    ],
    links: [
      {
        key: "guide.gemini-key.link-limits",
        label: "ดูรายละเอียด Rate Limit และโควตาจาก Google",
        url: "https://ai.google.dev/gemini-api/docs/rate-limits",
        note: "เงื่อนไขและตัวเลขโควตาอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google",
        verifyExternal: true,
      },
    ],
  },

  zeroToken: {
    key: "guide.zero-token.section",
    heading: "Local Cloud & Zero-Token Mode ทำงานอย่างไร?",
    intro:
      "หมวด “Local Cloud & Zero-Token Mode” รวมเครื่องมือประหยัดโควตาไว้ 3 ระบบแยกกันในเครื่องของคุณ เพื่อให้แปลได้ไวขึ้นและลดการส่งคำขอไปหา Gemini API โดยไม่จำเป็น",
    analogyCallout: {
      key: "guide.zero-token.analogy",
      tone: "tip",
      title: "เปรียบเทียบง่าย ๆ เหมือนโต๊ะทำงานของคุณ",
      body: "1) แคชคำแปล = สมุดจดที่จดคำแปลเก่าไว้ เปิดดูซ้ำได้ทันที\n2) พจนานุกรมในเครื่อง (Offline) = พจนานุกรมเล่มเล็กบนโต๊ะ เปิดหาคำเดี่ยวและคำผันได้ทันทีโดยไม่พึ่งเน็ตและไม่ใช้การ์ดจอ\n3) Local AI = ผู้ช่วย AI ที่ลงไว้ในคอมคุณเอง (Ollama / LM Studio) ช่วยแปลประโยคใหม่แบบไม่เสียโควตา Gemini แต่ใช้ RAM/GPU เครื่องของคุณ\n4) Gemini API = ผู้เชี่ยวชาญบนคลาวด์ เรียกใช้เมื่อข้อมูลในเครื่องไม่พบหรือเมื่อคุณกดขอแปลละเอียด",
    },
    lookupOrder: [
      "1. Saved Text — ข้อความที่คุณเคยบันทึกไว้เอง (กรณีแปลแบบไม่มีบริบทเพิ่มเติม)",
      "2. แคชคำแปลบนเครื่อง (IndexedDB) — ข้อความที่เคยแปลมาก่อนแล้ว (แยกรายการตามบริบทและโมเดล)",
      "3. พจนานุกรมในเครื่อง (Offline) — เปิดดูคำเดี่ยว/คำผัน เมื่อเปิด “เปิดใช้งานพจนานุกรมในเครื่อง” และไม่มีบริบทเพิ่มเติม",
      "4. Local AI หรือ Gemini API — ใช้เมื่อไม่พบใน 3 ด่านแรก หรือเมื่อคุณกดแปลใหม่/แปลละเอียด",
    ],
    layers: [
      {
        key: "guide.zero-token.layer-cache",
        order: "ระบบที่ 1",
        name: "แคชคำแปลบนเครื่อง (IndexedDB)",
        analogy: "จำคำแปลเดิมที่คุณเคยแปลไปแล้ว เพื่อไม่ต้องเสียโควตาซ้ำ",
        whenUsed: "ทำงานอัตโนมัติเมื่อแปลข้อความเดิมซ้ำ (รวมถึงประโยคยาว)",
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
        analogy: "พจนานุกรมศัพท์ญี่ปุ่น/อังกฤษในเครื่องที่รองรับการผันคำ (เช่น 食べた → 食べる)",
        whenUsed: "เปิดเป็นค่าเริ่มต้น ทำงานกับคำศัพท์เดี่ยวและคำผันเมื่อไม่ได้ใส่บริบทประโยคเพิ่ม",
        usesGeminiTokens: "ไม่ใช้ (0 Token) เมื่อพบคำในชุดพจนานุกรมที่เปิดอยู่",
        hardwareNote: "ไม่ต้องใช้การ์ดจอ ใช้งานได้บนโน้ตบุ๊กทั่วไป มาพร้อมชุดเริ่มต้น 572 คำในตัว",
        controls: [
          "เปิด/ปิดได้ตลอดเวลาที่สวิตช์ “เปิดใช้งานพจนานุกรมในเครื่อง” (การปิดพจนานุกรมไม่กระทบแคชคำแปล)",
          "กด “จัดการชุดพจนานุกรม” เพื่อเปิด/ปิด ลบ หรือกด “กู้คืนชุดเริ่มต้น”",
          "กด “นำเข้า Pack (.json)” เพื่อเพิ่มชุดคำศัพท์รูปแบบ kotoba-dictionary-pack เวอร์ชัน 1 (รองรับสูงสุด 25 MB / 50,000 คำต่อไฟล์; ชุดเริ่มต้นมี priority 0 และชุดนำเข้ามีค่าเริ่มต้น priority 100)",
        ],
        limitations: [
          "แปลประโยคยาว อ่านภาพ OCR หรือวิเคราะห์บริบทซับซ้อนไม่ได้",
          "ป้าย “จากพจนานุกรมในเครื่อง (0 Token)” บอกแหล่งที่มาเท่านั้น ไม่ได้รับรองว่าทุกชุดนำเข้าผ่านการตรวจทานแล้ว — ในตัวจัดการจะแสดงจำนวน “AI ยังไม่ตรวจ” ให้เห็นชัด",
          "คำที่ค้นจากเสียงอ่าน (ฮิรางานะ) อาจมีคำพ้องเสียงหลายความหมาย หากไม่ตรงบริบทให้กด “แปลละเอียดด้วย AI”",
        ],
      },
      {
        key: "guide.zero-token.layer-local-ai",
        order: "ระบบที่ 3",
        name: "Local AI Engine (Ollama / LM Studio)",
        analogy: "ให้คอมพิวเตอร์ของคุณรันโมเดล AI แปลประโยคยาวเองโดยไม่ส่งไป Google",
        whenUsed: "ปิดเป็นค่าเริ่มต้น (Opt-in) ต้องติดตั้งและเปิด Ollama หรือ LM Studio แยกต่างหากก่อน",
        usesGeminiTokens: "ไม่ใช้ (0 Token) เมื่อแปลผ่าน Local AI สำเร็จ",
        hardwareNote: "ต้องใช้ RAM และแนะนำให้มีการ์ดจอ (GPU) ที่เหมาะสมกับขนาดโมเดล — เปิดครั้งแรกจะมีหน้าต่างแนะนำสเปก 3 ระดับ",
        controls: [
          "เปิดที่สวิตช์ “เปิดใช้งาน Local AI Mode (Zero-Token)” แล้วเลือก Preset (Ollama 11434 / LM Studio 1234 / Custom Localhost)",
          "รองรับเฉพาะที่อยู่ในเครื่อง (http://127.0.0.1:<port> หรือ http://localhost:<port>) เท่านั้นเพื่อความปลอดภัย",
          "กด “ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล” แล้วเลือกโมเดลในช่อง “โมเดลที่ใช้แปล (Model)”",
          "สวิตช์ “สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง” ปิดเป็นค่าเริ่มต้น เพื่อกันไม่ให้เสียโควตา Gemini โดยไม่รู้ตัว",
          "หลังแปลด้วย Local AI ยังสามารถกด “แปลละเอียดด้วย Gemini AI” หรือเมื่อ Local AI ขัดข้องกด “ลองแปลด้วย Gemini AI แทน” ได้เองทีละครั้ง",
        ],
        limitations: [
          "ความเร็วและคุณภาพคำแปลขึ้นอยู่กับสเปกคอมและขนาดโมเดลที่เลือก (การเรียกครั้งแรกหลังเปิดเครื่องอาจใช้เวลาโหลดโมเดลเข้าหน่วยความจำนานกว่าปกติ)",
          "หากไม่ได้เปิด Ollama / LM Studio หรือยังไม่ได้เลือกโมเดล ระบบจะแจ้งเตือนแทนการแอบใช้ Gemini (เว้นแต่คุณจะเปิดสวิตช์สลับอัตโนมัติเอง)",
          "การแปลภาพ OCR ยังใช้ Windows OCR หรือ Gemini OCR ตามการตั้งค่าใน Desktop App",
        ],
      },
    ],
    matrix: [
      {
        key: "guide.zero-token.matrix-word",
        feature: "แปลคำศัพท์เดี่ยว / คำผัน",
        needsKey: "เฉพาะกรณีส่งไป Gemini",
        usesTokens: "0 Token ถ้าพบในเครื่อง / ใช้เมื่อส่ง Gemini",
        offlineSupport: "ได้ (พจนานุกรม / แคช / Local AI)",
      },
      {
        key: "guide.zero-token.matrix-sentence",
        feature: "แปลประโยคยาว",
        needsKey: "เฉพาะกรณีส่งไป Gemini",
        usesTokens: "0 Token ถ้าพบในแคชหรือใช้ Local AI",
        offlineSupport: "ได้ (แคชเดิม หรือ Local AI)",
      },
      {
        key: "guide.zero-token.matrix-vocab",
        feature: "วิเคราะห์คำศัพท์ละเอียด",
        needsKey: "เฉพาะกรณีส่งไป Gemini",
        usesTokens: "0 Token ถ้าพบในแคชหรือใช้ Local AI",
        offlineSupport: "ได้ (แคชเดิม หรือ Local AI)",
      },
      {
        key: "guide.zero-token.matrix-ocr",
        feature: "Text Extractor (อ่านข้อความจากภาพ/จอ)",
        needsKey: "เฉพาะ Gemini OCR",
        usesTokens: "Windows OCR = 0 Token / Gemini OCR = ใช้ Token",
        offlineSupport: "Windows OCR ออฟไลน์ได้ (ต้องมีชุดภาษา Windows)",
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
      body: "คำว่า “ออฟไลน์” หมายถึงไม่ต้องใช้เน็ตเมื่อมีข้อมูล/โมเดลพร้อมอยู่ในเครื่องแล้ว ชุดพจนานุกรมที่ติดมากับแอปมี 572 คำ (หากต้องการคลังคำใหญ่ขึ้นต้องนำเข้าไฟล์ .json เพิ่มเอง) และพจนานุกรมในเครื่องไม่สามารถแปลประโยคยาวหรืออ่านภาพ OCR แทน AI ได้",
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
      "เมื่อเรียก Gemini API ระบบของ Google จะนับปริมาณการใช้งานเป็น “คำขอ (Request)” และ “Token” (หน่วยย่อยของข้อความและภาพ) ด้านล่างคือคำอธิบายแบบเข้าใจง่ายพร้อมวิธีแก้เมื่อเจอข้อความแจ้งเตือน",
    concepts: [
      {
        key: "guide.quota-errors.concept-token",
        tone: "info",
        title: "Token กับโควตาคืออะไร?",
        body: "คิดง่าย ๆ ว่า Token คือชิ้นส่วนข้อความ (คำสั้น ๆ ใช้ไม่กี่ Token ส่วนประโยคยาวหรือภาพ OCR จะใช้มากขึ้น) โดย Google มีเพดานทั้งแบบ “ต่อนาที (Rate Limit / RPM)” และ “ต่อวัน (Daily Quota / RPD)” ซึ่งตัวเลขและเงื่อนไขอาจเปลี่ยนแปลงตามประกาศล่าสุดของ Google",
        verifyExternal: true,
      },
      {
        key: "guide.quota-errors.concept-save-quota",
        tone: "tip",
        title: "วิธีประหยัดโควตาให้ใช้ได้นานที่สุด",
        body: "1) เปิด “เปิดใช้งานพจนานุกรมในเครื่อง” ไว้เสมอสำหรับคำเดี่ยว\n2) ไม่ล้างแคชคำแปลโดยไม่จำเป็น\n3) บน Windows ตั้ง OCR Engine เป็น “Windows OCR” หรือ “Auto (Hybrid)” พร้อมลงชุดภาษาญี่ปุ่น\n4) หากคอมไหว เปิด Local AI สำหรับประโยคยาว",
      },
    ],
    desktopEnvHint: {
      key: "guide.quota-errors.desktop-env-hint",
      tone: "warning",
      title: "หมายเหตุสำหรับผู้ใช้แอป Desktop",
      body: "ข้อความแจ้งเตือนบางข้อจากระบบยังกล่าวถึงไฟล์ “.env.local” ซึ่งเป็นข้อความกลางของเซิร์ฟเวอร์ — หากคุณใช้แอป Windows Desktop ไม่ต้องสร้างไฟล์ .env.local ให้เข้าไปแก้คีย์ที่ Settings → “Gemini API Configuration” แทนได้เลย",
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
        action: "รอให้โควตารีเซ็ตในวันถัดไป ตรวจแผนใน Google AI Studio หรือสลับไปใช้พจนานุกรมในเครื่อง / Local AI แทนชั่วคราว",
        targetCategory: "local-cloud",
      },
      {
        key: "guide.err.zero-quota",
        group: "gemini",
        cause: "โควตาของโปรเจกต์/โมเดลเป็น 0",
        exactMessage: "โควตาการใช้งาน Gemini API สำหรับโปรเจกต์หรือโมเดลนี้มีค่าเป็น 0 ไม่สามารถส่งคำขอได้",
        meaning: "โปรเจกต์หรือพื้นที่ใช้งานของคุณไม่ได้รับโควตาสำหรับโมเดลนี้",
        action: "ตรวจสอบสถานะโปรเจกต์และโควตาใน Google AI Studio (เงื่อนไขสิทธิ์อาจเปลี่ยนตามนโยบายล่าสุดของ Google)",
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
        action: "ลองตัดแปลเฉพาะคำหรือประโยคสั้น ๆ หรือใช้พจนานุกรมในเครื่อง / Local AI แทน",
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
    intro: "สรุปวิธีใช้งานหน้าหลักต่าง ๆ ที่มีพร้อมใช้งานจริงในแอปตอนนี้",
    items: [
      {
        key: "guide.features.translation",
        title: "Translation (แปลข้อความ & วิเคราะห์คำศัพท์)",
        subtitle: "แปลคำเดี่ยว ประโยคยาว และเจาะลึกคำศัพท์ญี่ปุ่น/อังกฤษเป็นไทย",
        bullets: [
          "ระบบจะค้นหาจาก Saved Text → แคชในเครื่อง → พจนานุกรมในเครื่องก่อนเสมอเพื่อประหยัดโควตา",
          "เมื่อเจอคำในพจนานุกรมจะขึ้นป้าย “จากพจนานุกรมในเครื่อง (0 Token)” หากอยากได้คำอธิบายเชิงลึก กด “แปลละเอียดด้วย AI”",
          "หากเปิด Local AI และต้องการให้ Gemini ช่วยเช็กซ้ำ สามารถกด “แปลละเอียดด้วย Gemini AI” ได้ในคลิกเดียว",
        ],
        offlineNote: "ออฟไลน์ได้สำหรับคำในพจนานุกรม แคชเดิม หรือเมื่อเชื่อม Local AI สำเร็จ",
        action: {
          key: "guide.features.action-translation-local",
          label: "ตั้งค่าโหมด Zero-Token",
          targetCategory: "local-cloud",
        },
      },
      {
        key: "guide.features.ocr",
        title: "Text Extractor (OCR จับภาพเกม / มังงะ / รูปภาพ)",
        subtitle: "อ่านตัวอักษรจากภาพหรือลากครอบหน้าจอ แก้ไขข้อความ แล้วส่งแปลได้ทันที",
        bullets: [
          "อัปโหลดรูปภาพ หรือใช้ปุ่มจับภาพหน้าจอ (บน Windows Desktop รองรับคีย์ลัดจับภาพจากหน้าต่างเกม/มังงะได้ทันที ส่วนบนเว็บขึ้นอยู่กับสิทธิ์ Screen Capture ของเบราว์เซอร์)",
          "เลือก OCR Engine ได้ 3 แบบในหมวด “Desktop App”: “Gemini AI” (แม่นยำสูงสุด), “Auto (Hybrid)” (Windows OCR ก่อนแล้วค่อยสลับไป Gemini) และ “Windows OCR” (0 Quota)",
          "หากต้องการให้ “Windows OCR” อ่านภาษาญี่ปุ่นได้ ให้ติดตั้งชุดภาษาญี่ปุ่นที่ Windows Settings → Time & language → Language & region → Add Japanese",
          "หมายเหตุ: การอ่านข้อความด้วย Windows OCR ออฟไลน์ได้ แต่ตอนแปลประโยคที่อ่านมาจะยังต้องใช้แคช พจนานุกรม Local AI หรือ Gemini API",
        ],
        offlineNote: "Windows OCR ทำงานออฟไลน์และไม่ใช้ Token เมื่อเครื่องมีชุดภาษาที่ต้องการ",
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
        key: "guide.features.saved-flashcards",
        title: "Saved Text & Flashcards (คลังข้อความและบัตรคำทบทวน)",
        subtitle: "เก็บบทสนทนาหรือคำศัพท์ที่ชอบไว้ทบทวนเองแบบออฟไลน์",
        bullets: [
          "กดบันทึกจากผลคำแปลเพื่อเก็บเข้าหน้า Saved Text และสร้างบัตรคำไว้ทบทวนในหน้า Flashcards",
          "ในหน้า Flashcards สามารถพลิกดูคำตอบและทำเครื่องหมายความจำได้โดยไม่ต้องต่อเน็ต",
          "ข้อความที่บันทึกไว้ใน Saved Text ยังช่วยให้หน้าแปลดึงคำตอบเดิมขึ้นมาแสดงได้ทันทีโดยไม่เสียโควตา",
        ],
        offlineNote: "เปิดอ่านและทบทวนข้อมูลที่บันทึกไว้ได้ 100% แบบออฟไลน์และ 0 Token",
      },
      {
        key: "guide.features.data",
        title: "Data (แคชภาพ OCR และล้างข้อมูล)",
        subtitle: "จัดการพื้นที่จัดเก็บและล้างข้อมูลเมื่อต้องการเริ่มต้นใหม่",
        bullets: [
          "บนแอป Desktop สามารถกด “ล้างแคชภาพ OCR” แยกต่างหากได้โดยไม่ลบคำศัพท์ที่บันทึกไว้",
          "ปุ่ม “Clear All Data” ในหมวด “Data” จะลบคำศัพท์ ข้อความที่บันทึก Flashcards และแคชคำแปลทั้งหมด (ไม่สามารถย้อนกลับได้) แต่จะยังคงการตั้งค่าหลักของแอปไว้",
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
        key: "guide.trouble.dict-not-matching",
        symptom: "แปลคำเดี่ยวแต่ไม่ขึ้น “จากพจนานุกรมในเครื่อง (0 Token)”",
        causes: [
          "ปิดสวิตช์ “เปิดใช้งานพจนานุกรมในเครื่อง” อยู่ หรือลบชุดเริ่มต้นออกไปแล้ว",
          "ใส่บริบทเพิ่มเติม (Context) หรือพิมพ์เป็นประโยคยาวมากกว่าคำเดี่ยว",
          "คำดังกล่าวไม่อยู่ในชุดเริ่มต้น 572 คำ (และยังไม่ได้นำเข้า Pack เพิ่ม)",
        ],
        fixes: [
          "ตรวจว่าสวิตช์ “เปิดใช้งานพจนานุกรมในเครื่อง” เปิดอยู่",
          "เปิด “จัดการชุดพจนานุกรม” เพื่อเช็กว่าชุดพจนานุกรมเปิดใช้งานอยู่ หรือกด “กู้คืนชุดเริ่มต้น”",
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
          "เปิด Ollama หรือ LM Studio และเช็กว่าดาวน์โหลดโมเดลไว้แล้วอย่างน้อย 1 ตัว",
          "เลือก Preset ที่ตรงกับโปรแกรมแล้วกด “ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล” จากนั้นเลือกโมเดล",
          "หากอยากให้สลับไปใช้ Gemini อัตโนมัติตอนปิด Ollama ให้เปิดสวิตช์ “สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง” หรือกด “ลองแปลด้วย Gemini AI แทน” เป็นครั้ง ๆ",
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
          "ตัวอักษรในภาพเล็กเกินไป ฟอนต์แต่งจัด หรือฉากหลังรก",
        ],
        fixes: [
          "เช็กป้ายสถานะ Windows Language Packs ในหมวด “Desktop App” ว่า ja-JP ขึ้นเครื่องหมาย ✓ หรือไม่",
          "ถ้ายังไม่ขึ้น ให้ติดตั้งที่ Windows Settings → Time & language → Language & region → Add Japanese แล้วเปิดแอปใหม่",
          "หากภาพฟอนต์อ่านยาก (เช่น มังงะลายมือ) แนะนำให้เลือก “Auto (Hybrid)” หรือ “Gemini AI”",
        ],
        action: {
          key: "guide.trouble.action-desktop",
          label: "ไปที่ Desktop App",
          targetCategory: "desktop",
        },
      },
      {
        key: "guide.trouble.shortcut-conflict",
        symptom: "คีย์ลัดจับภาพหน้าจอบน Desktop กดไม่ติด",
        causes: [
          "คีย์ลัดซ้ำกับโปรแกรมอื่นที่เปิดอยู่ (ในหมวด Desktop App จะขึ้นว่า “ถูกโปรแกรมอื่นใช้งานอยู่”)",
        ],
        fixes: [
          "ตรวจสอบสถานะคีย์ลัดในหมวด “Desktop App” และปิดโปรแกรมที่แย่งคีย์ลัด หรือเปิดหน้า Text Extractor แล้วกดจับภาพจากในแอปแทน",
        ],
        action: {
          key: "guide.trouble.action-shortcut",
          label: "เช็กคีย์ลัดใน Desktop App",
          targetCategory: "desktop",
        },
      },
    ],
    faqHeading: "คำถามที่พบบ่อย (FAQ)",
    faqItems: [
      {
        key: "guide.faq.free-to-use",
        question: "ต้องเสียเงินซื้อแพ็กเกจหรือพจนานุกรมกับ Kotoba ไหม?",
        answer:
          "ไม่ต้องซื้อแพ็กเกจใด ๆ กับแอปครับ Kotoba ออกแบบให้คุณใช้ Gemini API Key ของตัวเอง (ซึ่ง Google มีระดับใช้งานฟรีตามเงื่อนไขล่าสุดของ Google) ควบคู่กับแคช พจนานุกรมในเครื่อง และ Local AI เพื่อลดการใช้โควตาให้น้อยที่สุด",
        verifyExternal: true,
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
          "ป้ายนี้บอกว่าผลลัพธ์มาจากฐานข้อมูลในเครื่องโดยไม่ใช้โควตา Gemini เท่านั้น หากคำนั้นมีหลายความหมาย คำพ้องเสียง หรือมาจากชุดนำเข้าที่มีป้าย “AI ยังไม่ตรวจ” คุณสามารถกดปุ่ม “แปลละเอียดด้วย AI” เพื่อตรวจซ้ำตามบริบทได้ทันที",
      },
      {
        key: "guide.faq.silent-gemini-spend",
        question: "เปิด Local AI ไว้แล้วลืมเปิด Ollama แอปจะแอบใช้โควตา Gemini ไหม?",
        answer:
          "ไม่ครับ ค่าเริ่มต้นของสวิตช์ “สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง” ถูกปิดไว้เพื่อป้องกันการใช้โควตาโดยไม่ตั้งใจ แอปจะขึ้นแจ้งเตือนและให้คุณตัดสินใจกด “ลองแปลด้วย Gemini AI แทน” เอง",
        action: {
          key: "guide.faq.action-local-ai-fallback",
          label: "ตรวจสอบสวิตช์ใน Local Cloud & Zero-Token Mode",
          targetCategory: "local-cloud",
        },
      },
      {
        key: "guide.faq.reinstall-data",
        question: "ถอนการติดตั้งหรืออัปเดต Kotoba ข้อมูลคำศัพท์จะหายไหม?",
        answer:
          "บนแอป Desktop ข้อมูลผู้ใช้เก็บแยกไว้ในโฟลเดอร์โปรไฟล์ (เปิดดูได้จากหมวด “Desktop App”) การอัปเดตปกติจะไม่ลบข้อมูลของคุณ แต่หากล้างโปรไฟล์/ข้อมูลเบราว์เซอร์ แคชและพจนานุกรมใน IndexedDB จะถูกล้างไปด้วย (ชุดเริ่มต้น 572 คำสามารถกู้คืนได้ใหม่เมื่อเปิดแอป)",
      },
      {
        key: "guide.faq.pack-import-limits",
        question: "นำเข้าไฟล์พจนานุกรม (.json) ได้ใหญ่สุดแค่ไหน?",
        answer:
          "รองรับไฟล์รูปแบบ kotoba-dictionary-pack เวอร์ชัน 1 ขนาดไม่เกิน 25 MB และสูงสุด 50,000 คำต่อ 1 ไฟล์ หากนำเข้าชุดที่มีรหัสซ้ำกับชุดเดิม แอปจะถามยืนยันก่อนแทนที่",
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
