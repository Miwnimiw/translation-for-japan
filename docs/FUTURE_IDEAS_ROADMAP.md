# Kotoba — Future Ideas & v2.0 Roadmap

บันทึกไอเดียสำหรับการพัฒนาต่อยอดในอนาคต เพื่อลดการใช้ Token และรองรับการเล่นเกมต่างประเทศแบบแปลขึ้นหน้าจออัตโนมัติ

---

## เป้าหมายหลักในอนาคต: Live Game Overlay Translator (Kotoba v2.0)

แนวคิดสำหรับใช้เล่นเกมภาษาต่างประเทศ (Visual Novel, RPG, เกมญี่ปุ่น/อังกฤษ) โดยไม่ต้องกดแปลเองทุกประโยค:

1. **Floating Overlay Window (`alwaysOnTop` + โปร่งใส + Click-through):**
   - ปักกรอบพื้นที่กล่องบทสนทนาเกมไว้ครั้งเดียว ไม่ต้องกด `Ctrl+Shift+E` ลากใหม่ทุกรอบ
   - แสดงคำแปลภาษาไทยลอยทับ/ใกล้กล่องข้อความบนหน้าจอเกมทันที
2. **Change Detection (Frame Diff / Perceptual Hash):**
   - ตรวจจับเฉพาะตอนข้อความในกรอบเปลี่ยนจริง ๆ เท่านั้น
   - ตราบใดที่บทสนทนาเดิมยังค้างบนจอ ระบบจะไม่ยิง OCR / ไม่กิน Token เลย (`0 Token`)
3. **ทำงานร่วมกับ 3 แนวทางลด Token ด้านล่าง** เพื่อให้เล่นเกมยาวหลายชั่วโมงได้โดยไม่สะดุดเรื่องโควตา

---

## 3 แนวทางหลักสำหรับประหยัด Token & ป้องกันโควตาหมด

### แนวทางที่ 1: ลดการใช้ Token / Request ของระบบ OCR
- **Quick Wins (P0):**
  - ย่อขนาดและบีบอัดรูปก่อนส่ง `POST /api/ocr` สำหรับการอัปโหลดรูป (`app/ocr/page.tsx`) และ Browser capture (ปัจจุบันส่งไฟล์ต้นฉบับสูงสุด 8 MB ไม่ย่อขนาด ทำให้กิน image tiles สูง)
  - เพิ่มการเช็ก `findLocalTranslation()` ในหน้า `/ocr` ก่อนส่งแปล (เหมือนหน้า `/translation`)
- **High Impact (P1):**
  - ใช้ **Windows OCR ในเครื่อง** (โหมด `auto`) เป็นตัวหลักสำหรับข้อความแนวนอน (`0 Token`, `0 Request`, เร็ว < 100ms) และคงปุ่มกด **"อ่านใหม่ด้วย AI"** สำหรับคำที่อ่านเพี้ยนหรือข้อความแนวตั้ง — ช่วยลดจำนวน Request ต่อวันบน Free tier ลงได้ ~50%
  - พิจารณาอัปเกรด SDK จาก `@google/generative-ai@0.21.0` เป็น `@google/genai` เพื่อตั้ง `thinkingConfig: { thinkingBudget: 0 }` สำหรับงาน OCR (ตัด hidden thinking tokens และลด latency)
- **Medium (P2):**
  - ตัดขอบว่าง (auto-trim padding) และข้ามภาพพื้นหลังว่าง/ไม่มีตัวอักษร ก่อน escalate ไป Gemini
  - แก้สูตรประมาณการ TPM สำหรับแถบข้อความยาวแคบใน `lib/gemini-rate-limiter.ts`

---

### แนวทางที่ 2: Model Switcher + Auto-Fallback (สไตล์ Antigravity)
- **Model Selector ใน Settings:** ให้ผู้ใช้เลือกสลับโมเดล AI ได้เอง (ใช้ประโยชน์จากที่ Google AI Studio Free tier แยกโควตา RPM/RPD ต่อโมเดล และหลังบ้าน `lib/gemini.ts` + `lib/gemini-rate-limiter.ts` รองรับ `modelName` แยก quota partition อยู่แล้ว)
- **Auto-Fallback เมื่อโควตาหมด:** ตั้งลำดับโมเดลสำรอง (`Model 1 → Model 2 → Model 3`) เมื่อเจอ `QUOTA_EXHAUSTED_DAILY` / `RATE_LIMIT_TRANSIENT` / `QUOTA_LIMIT_ZERO` ให้สลับไปโมเดลถัดไปอัตโนมัติและจำสถานะไว้ชั่วคราวเพื่อไม่ให้ยิงซ้ำ

---

### แนวทางที่ 3: เครื่องผู้ใช้เป็น "Local Cloud" (Local-First Persistent Cache & Offline AI)
- **ระดับที่ 1 — Persistent Local Cache ลงดิสก์ (ทำง่ายและคุ้มสุด):**
  - เก็บผลคำแปล + วิเคราะห์คำศัพท์ทุกครั้งลงดิสก์ใน `userData` (เช่น IndexedDB / SQLite / JSON) แม้ไม่ได้กด Save
  - เจอคำเดิม เมนูเดิม ชื่อสกิลเดิม หรือบทพูดซ้ำในเกม → ตอบจากเครื่องทันที `< 5ms` และใช้ **`0 Token`** (ไม่หายเมื่อปิดแอปเหมือน RAM cache เดิม)
  - รองรับ Export / Import ไฟล์สำรองไว้ย้ายเครื่องได้
- **ระดับที่ 2 — Local Dictionary + Perceptual OCR Cache:**
  - ฝังพจนานุกรมออฟไลน์ (เช่น JMdict / KanjiDict) สำหรับเปิดคำศัพท์เดี่ยว ๆ แบบ `0 Token`
  - ใช้ Perceptual Hash (dHash/aHash) เก็บผล OCR แทน SHA-256 เพื่อลดการยิงซ้ำเมื่อลากกรอบคลาดเคลื่อน 1–2 px
- **ระดับที่ 3 — Local AI Model บนเครื่อง (Ollama / LM Studio):**
  - เชื่อม Kotoba กับโมเดลที่รันบนเครื่องผู้ใช้เองสำหรับโหมดออฟไลน์ `0 Token` ตลอดไป (เหมาะกับเครื่องที่มี RAM/GPU เพียงพอ)

---

## หมายเหตุเพิ่มเติม
- **`KOTOBA_OCR_TOKEN`:** ปัจจุบันยังไม่ได้ถูกใช้งานในโค้ด หากนำมาใช้ในอนาคตสามารถใช้ได้ 2 แนวทางคือ (1) Auth Token ป้องกัน endpoint `/api/ocr` บน localhost หรือ (2) ตัวแปรคุมเพดาน Token สำหรับ OCR
