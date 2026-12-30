"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Cpu,
  Gamepad2,
  KeyRound,
  Languages,
  MonitorPlay,
  ScanText,
  Settings,
  Sparkles,
  Wifi,
  X,
  Zap,
} from "lucide-react";
import {
  dismissOnboardingForSession,
  getOnboardingState,
  isOnboardingDismissedForSession,
  ONBOARDING_GOALS,
  ONBOARDING_OPEN_EVENT,
  saveOnboardingState,
  shouldAutoShowOnboarding,
  TUTORIAL_STEP_LABELS,
  type OnboardingGoalId,
  type OnboardingOpenMode,
} from "@/lib/onboarding";
import { getSettings, saveSettings } from "@/lib/storage";
import { ensureStarterSeeded, getDictionaryEnabled, getDictionaryStats } from "@/lib/dictionary-db";
import type { SourceLanguage } from "@/lib/types";

export default function OnboardingModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<OnboardingOpenMode>("welcome");
  const [stepIndex, setStepIndex] = useState(0);

  // User choices inside the FTUE wizard
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [defaultLang, setDefaultLang] = useState<SourceLanguage>("Japanese");
  const [selectedGoal, setSelectedGoal] = useState<OnboardingGoalId>("study");

  // Live readiness indicators
  const [dictWordCount, setDictWordCount] = useState<number | null>(null);
  const [aiReadyLabel, setAiReadyLabel] = useState<string>("กำลังตรวจสอบ...");
  const [aiConnected, setAiConnected] = useState<boolean>(false);

  // Initialize on mount & listen for manual replay requests
  useEffect(() => {
    const state = getOnboardingState();
    const appSettings = getSettings();
    setDefaultLang(appSettings.defaultLanguage);
    setSelectedGoal(state.selectedGoal);
    setDontShowAgain(state.dontShowAgain);

    if (shouldAutoShowOnboarding(state, isOnboardingDismissedForSession())) {
      setView("welcome");
      setStepIndex(0);
      setOpen(true);
    }

    const onOpenRequest = (ev: Event) => {
      const custom = ev as CustomEvent<{ mode?: OnboardingOpenMode }>;
      const mode: OnboardingOpenMode = custom.detail?.mode === "welcome" ? "welcome" : "tutorial";
      const latest = getOnboardingState();
      setDefaultLang(getSettings().defaultLanguage);
      setSelectedGoal(latest.selectedGoal);
      setDontShowAgain(latest.dontShowAgain);
      setView(mode);
      setStepIndex(0);
      setOpen(true);
    };

    window.addEventListener(ONBOARDING_OPEN_EVENT, onOpenRequest);
    return () => {
      window.removeEventListener(ONBOARDING_OPEN_EVENT, onOpenRequest);
    };
  }, []);

  // Load live dictionary count & AI readiness while modal is open
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    if (getDictionaryEnabled()) {
      void ensureStarterSeeded()
        .then(() => getDictionaryStats())
        .then((stats) => {
          if (!cancelled) setDictWordCount(stats.totalEntries);
        })
        .catch(() => {});
    }

    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    if (api?.getDesktopStatus) {
      void api
        .getDesktopStatus()
        .then((st) => {
          if (cancelled || !st) return;
          const hasAnyCloud =
            st.apiKeyConfigured ||
            (st.cloudKeyStatuses &&
              Object.values(st.cloudKeyStatuses).some((entry) => entry?.configured));
          setAiConnected(Boolean(hasAnyCloud));
          setAiReadyLabel(
            hasAnyCloud
              ? "ตั้งค่า API Key พร้อมใช้งานแล้ว"
              : "ยังไม่ได้ใส่ API Key (ใช้งานฟรี 0 Token / Google Free ได้ทันที)"
          );
        })
        .catch(() => {});
    } else {
      void fetch("/api/status")
        .then((r) => r.json())
        .then((data) => {
          if (cancelled) return;
          const ok = Boolean(data?.connected);
          setAiConnected(ok);
          setAiReadyLabel(
            ok
              ? "เชื่อมต่อ Gemini API พร้อมใช้งานแล้ว"
              : "ยังไม่ได้ตั้งค่า API Key (ใช้งานฟรี 0 Token / Google Free ได้ทันที)"
          );
        })
        .catch(() => {
          if (!cancelled) setAiReadyLabel("ใช้งานโหมดออฟไลน์ 0 Token ได้ทันที");
        });
    }

    return () => {
      cancelled = true;
    };
  }, [open]);

  // Escape key dismissal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleDismiss(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dontShowAgain, selectedGoal]);

  function handleSelectLanguage(lang: SourceLanguage) {
    setDefaultLang(lang);
    const current = getSettings();
    saveSettings({ ...current, defaultLanguage: lang });
  }

  function handleSelectGoal(goal: OnboardingGoalId) {
    setSelectedGoal(goal);
    saveOnboardingState({ selectedGoal: goal });
  }

  function handleDismiss(markCompleted: boolean, navigateTo?: string) {
    if (markCompleted) {
      saveOnboardingState({
        completed: true,
        dontShowAgain: true,
        selectedGoal,
        completedAt: Date.now(),
      });
    } else if (dontShowAgain) {
      saveOnboardingState({
        dontShowAgain: true,
        selectedGoal,
      });
    } else {
      saveOnboardingState({ selectedGoal });
      dismissOnboardingForSession();
    }

    setOpen(false);
    if (navigateTo) {
      router.push(navigateTo);
    }
  }

  if (!open) return null;

  const activeGoalMeta =
    ONBOARDING_GOALS.find((g) => g.id === selectedGoal) ?? ONBOARDING_GOALS[0];
  const totalSteps = TUTORIAL_STEP_LABELS.length;
  const isLastStep = stepIndex === totalSteps - 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kotoba-ftue-title"
    >
      <div className="kotoba-reveal relative w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark shadow-2xl overflow-hidden">
        {/* Top Close Button */}
        <button
          type="button"
          onClick={() => handleDismiss(false)}
          aria-label="ปิดหน้าต่างแนะนำการใช้งาน"
          className="kotoba-btn focus-ring absolute top-3.5 right-3.5 z-10 p-1.5 rounded-lg text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark hover:bg-surface dark:hover:bg-surface-dark"
        >
          <X size={16} />
        </button>

        {/* ════════════════════════════════════════════════════════════════════
            VIEW 1: FIRST-TIME WELCOME POPUP
           ════════════════════════════════════════════════════════════════════ */}
        {view === "welcome" && (
          <div className="p-6 sm:p-8 space-y-6 overflow-y-auto">
            <div className="space-y-2 pr-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-ai-200 dark:border-ai-700 bg-ai-50/70 dark:bg-ai-700/20 px-3 py-1 text-xs font-medium text-ai-700 dark:text-ai-200">
                <Sparkles size={13} />
                ยินดีต้อนรับสู่ Kotoba (ことば)
              </div>
              <h2
                id="kotoba-ftue-title"
                className="font-display text-2xl sm:text-3xl text-ink dark:text-ink-dark leading-tight"
              >
                ผู้ช่วยแปลภาษาญี่ปุ่น &amp; อังกฤษ → ไทย ครบจบในเครื่องเดียว
              </h2>
              <p className="text-sm text-ink-soft dark:text-ink-dark/70 leading-relaxed">
                ออกแบบมาเพื่อประหยัดโควตาแบบ <strong>0-Token First</strong> พร้อมพจนานุกรมในเครื่อง,
                OCR จับภาพมังงะ/หน้าจอ และ <strong>ScreenTranslator</strong> สำหรับแปลเกม &amp;
                Visual Novel แบบเรียลไทม์
              </p>
            </div>

            {/* 3 Highlight Feature Pills */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl border border-line dark:border-line-dark bg-surface/60 dark:bg-surface-dark/50 p-3 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                  <BookOpen size={14} className="text-emerald-600 dark:text-emerald-400" />
                  พจนานุกรม 0 Token
                </div>
                <p className="text-[11px] text-ink-soft dark:text-ink-dark/65">
                  แยกคำในประโยค ผันกริยาอัตโนมัติ พร้อมดาวน์โหลดเสริมได้สูงสุด 228,401 คำ
                </p>
              </div>
              <div className="rounded-xl border border-line dark:border-line-dark bg-surface/60 dark:bg-surface-dark/50 p-3 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                  <ScanText size={14} className="text-sky-600 dark:text-sky-400" />
                  OCR &amp; ล้างขยะอัตโนมัติ
                </div>
                <p className="text-[11px] text-ink-soft dark:text-ink-dark/65">
                  กด Ctrl+Shift+E หรือปุ่มข้างเมาส์จับข้อความจากจอ อ่านด้วย Windows OCR 0 Token
                </p>
              </div>
              <div className="rounded-xl border border-line dark:border-line-dark bg-surface/60 dark:bg-surface-dark/50 p-3 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                  <MonitorPlay size={14} className="text-violet-600 dark:text-violet-400" />
                  ScreenTranslator แปลเกม
                </div>
                <p className="text-[11px] text-ink-soft dark:text-ink-dark/65">
                  Overlay ลอยทับเกม, Auto-OCR, Game Hook, AI Streaming และชี้คำ Save Text / Anki
                </p>
              </div>
            </div>

            {/* Primary CTA Buttons */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setView("tutorial");
                  setStepIndex(0);
                }}
                className="kotoba-btn focus-ring flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-ai-600 hover:bg-ai-700 text-white px-5 py-3 text-sm font-medium shadow-sm transition-colors"
              >
                <Sparkles size={16} />
                เริ่ม Tutorial แนะนำการใช้งาน (1 นาที)
                <ArrowRight size={15} />
              </button>
              <button
                type="button"
                onClick={() => handleDismiss(false)}
                className="kotoba-btn focus-ring inline-flex items-center justify-center rounded-xl border border-line dark:border-line-dark px-5 py-3 text-sm font-medium text-ink-soft dark:text-ink-dark/75 hover:text-ink dark:hover:text-ink-dark hover:bg-surface dark:hover:bg-surface-dark"
              >
                ข้ามไปใช้งานเลย
              </button>
            </div>

            {/* Don't Show Again Checkbox */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-line dark:border-line-dark text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-ink dark:text-ink-dark select-none">
                <input
                  type="checkbox"
                  checked={dontShowAgain}
                  onChange={(e) => setDontShowAgain(e.target.checked)}
                  className="accent-ai-600 h-4 w-4 rounded"
                />
                <span className="font-medium">ไม่ขึ้นแสดงหน้านี้อีก</span>
              </label>
              <span className="text-[11px] text-ink-soft dark:text-ink-dark/55">
                เปิดดู Tutorial ซ้ำได้ตลอดที่หน้าแรก หรือ Settings → คู่มือการใช้งาน
              </span>
            </div>
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            VIEW 2: INTERACTIVE 5-STEP TUTORIAL WIZARD
           ════════════════════════════════════════════════════════════════════ */}
        {view === "tutorial" && (
          <>
            {/* Header & Stepper */}
            <div className="px-6 pt-5 pb-4 border-b border-line dark:border-line-dark bg-surface/50 dark:bg-surface-dark/40 space-y-3">
              <div className="pr-8">
                <p className="text-[11px] font-medium text-ai-600 dark:text-ai-300">
                  Kotoba Tutorial · ขั้นตอนที่ {stepIndex + 1} จาก {totalSteps}
                </p>
                <h2
                  id="kotoba-ftue-title"
                  className="font-display text-xl text-ink dark:text-ink-dark mt-0.5"
                >
                  {TUTORIAL_STEP_LABELS[stepIndex]}
                </h2>
              </div>

              {/* Clickable Progress Steps */}
              <div className="grid grid-cols-5 gap-1.5">
                {TUTORIAL_STEP_LABELS.map((label, idx) => {
                  const active = idx === stepIndex;
                  const done = idx < stepIndex;
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setStepIndex(idx)}
                      className="group text-left space-y-1 focus:outline-none"
                    >
                      <div
                        className={`h-1.5 rounded-full transition-colors ${
                          active
                            ? "bg-ai-600 dark:bg-ai-400"
                            : done
                              ? "bg-emerald-500"
                              : "bg-line dark:bg-line-dark group-hover:bg-ai-300"
                        }`}
                      />
                      <span
                        className={`hidden sm:block text-[10px] truncate ${
                          active
                            ? "font-semibold text-ai-700 dark:text-ai-200"
                            : "text-ink-soft dark:text-ink-dark/55"
                        }`}
                      >
                        {idx + 1}. {label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4 text-xs">
              {/* STEP 1: Language & Goal */}
              {stepIndex === 0 && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <p className="font-semibold text-sm text-ink dark:text-ink-dark">
                      1. เลือกภาษาต้นทางที่คุณใช้บ่อยที่สุด
                    </p>
                    <div className="grid grid-cols-2 gap-2.5">
                      {(
                        [
                          { id: "Japanese", title: "ภาษาญี่ปุ่น (日本語)", sub: "ญี่ปุ่น → ไทย · รองรับ Furigana & ผันกริยา" },
                          { id: "English", title: "ภาษาอังกฤษ (English)", sub: "อังกฤษ → ไทย · แปลและวิเคราะห์คำศัพท์" },
                        ] as const
                      ).map((opt) => {
                        const selected = defaultLang === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleSelectLanguage(opt.id)}
                            className={`kotoba-btn focus-ring rounded-xl border p-3.5 text-left transition-colors ${
                              selected
                                ? "border-ai-600 bg-ai-50/70 dark:bg-ai-700/20"
                                : "border-line dark:border-line-dark hover:border-ai-300"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-ink dark:text-ink-dark">
                                {opt.title}
                              </span>
                              {selected && (
                                <CheckCircle2 size={15} className="text-ai-600 dark:text-ai-300 shrink-0" />
                              )}
                            </div>
                            <p className="text-[11px] text-ink-soft dark:text-ink-dark/65 mt-1">
                              {opt.sub}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="font-semibold text-sm text-ink dark:text-ink-dark">
                      2. คุณอยากเริ่มใช้ Kotoba ทำอะไรมากที่สุด?
                    </p>
                    <div className="space-y-2">
                      {ONBOARDING_GOALS.map((goal) => {
                        const selected = selectedGoal === goal.id;
                        const Icon =
                          goal.id === "game"
                            ? Gamepad2
                            : goal.id === "ocr"
                              ? ScanText
                              : Languages;
                        return (
                          <button
                            key={goal.id}
                            type="button"
                            onClick={() => handleSelectGoal(goal.id)}
                            className={`kotoba-btn focus-ring w-full flex items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
                              selected
                                ? "border-ai-600 bg-ai-50/70 dark:bg-ai-700/20"
                                : "border-line dark:border-line-dark hover:border-ai-300"
                            }`}
                          >
                            <div
                              className={`rounded-lg p-2 shrink-0 ${
                                selected
                                  ? "bg-ai-600 text-white"
                                  : "bg-surface dark:bg-surface-dark text-ink-soft dark:text-ink-dark/70"
                              }`}
                            >
                              <Icon size={16} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-ink dark:text-ink-dark">
                                  {goal.title}
                                </span>
                                {selected && (
                                  <span className="text-[10px] font-semibold text-ai-700 dark:text-ai-200 bg-ai-500/15 px-2 py-0.5 rounded-full">
                                    เลือกอยู่
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-ink-soft dark:text-ink-dark/65 mt-0.5">
                                {goal.subtitle}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 2: Zero-Token & Offline Dictionary */}
              {stepIndex === 1 && (
                <div className="space-y-3.5">
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-ink dark:text-ink-dark flex items-center gap-1.5">
                        <Zap size={15} className="text-emerald-600 dark:text-emerald-400" />
                        หลักการ “0-Token First” ของ Kotoba
                      </span>
                      {dictWordCount !== null && (
                        <span className="rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2.5 py-0.5 text-[11px] font-semibold">
                          พจนานุกรมในเครื่องพร้อมใช้: {dictWordCount.toLocaleString()} คำ
                        </span>
                      )}
                    </div>
                    <p className="text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                      ทุกครั้งที่คุณแปล Kotoba จะค้นหาจากข้อมูลในเครื่องก่อนเสมอเพื่อความเร็วและไม่เสียโควตา API:
                    </p>
                    <ol className="list-decimal pl-5 space-y-1 text-ink/90 dark:text-ink-dark/85">
                      <li><strong>Saved Text</strong> — ข้อความ/คำศัพท์ที่คุณเคยบันทึกไว้เอง</li>
                      <li><strong>แคชคำแปลในเครื่อง</strong> — คำหรือประโยคที่เคยแปลแล้วตอบทันที (~1ms)</li>
                      <li><strong>พจนานุกรมออฟไลน์ + กฎผันกริยา</strong> — แยกคำในประโยค (เช่น <span className="font-jp">食べちゃった → 食べる</span>) แบบ 0 Token</li>
                      <li><strong>Local AI หรือ Cloud AI</strong> — เรียกใช้เฉพาะประโยคใหม่ที่ยังไม่เคยแปล</li>
                    </ol>
                  </div>

                  <div className="rounded-xl border border-line dark:border-line-dark bg-surface/50 dark:bg-surface-dark/40 p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5 min-w-0 flex-1">
                      <p className="font-semibold text-ink dark:text-ink-dark">
                        เคล็ดลับ: โหลดชุดพจนานุกรมเพิ่มได้สูงสุด 228,401 คำ + Grammar N5–N1
                      </p>
                      <p className="text-[11px] text-ink-soft dark:text-ink-dark/65">
                        ไปที่ <strong>Settings → Local Cloud &amp; Zero-Token Mode → จัดการชุดพจนานุกรม</strong> แล้วกดปุ่ม Download ด้านข้าง Pack เพื่อติดตั้งอัตโนมัติใน 1 คลิก
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDismiss(false, "/settings")}
                      className="kotoba-btn focus-ring rounded-lg border border-ai-300 dark:border-ai-600 px-3 py-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 hover:bg-ai-50 dark:hover:bg-ai-700/20 shrink-0"
                    >
                      เปิดหน้า Settings
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 3: Choose AI or Free Mode */}
              {stepIndex === 2 && (
                <div className="space-y-3.5">
                  <div
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 ${
                      aiConnected
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                        : "border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-medium">
                      <Wifi size={14} className="shrink-0" />
                      <span>สถานะ AI ตอนนี้: {aiReadyLabel}</span>
                    </div>
                  </div>

                  <p className="text-ink-soft dark:text-ink-dark/70 leading-relaxed">
                    คุณเลือกวิธีแปลที่เหมาะกับตัวเองได้ 3 แบบ (สลับเปลี่ยนได้ตลอดเวลา):
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="rounded-xl border border-line dark:border-line-dark p-3 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                        <Zap size={14} className="text-emerald-600 dark:text-emerald-400" />
                        1. แปลฟรีไม่ใช้คีย์
                      </div>
                      <p className="text-[11px] text-ink-soft dark:text-ink-dark/65 leading-relaxed">
                        ใน <strong>ScreenTranslator</strong> เลือก <strong>Google Free / Bing Free</strong> แปลไว ~200ms ไม่เสียโควตา และไม่ต้องสมัคร API Key
                      </p>
                    </div>

                    <div className="rounded-xl border border-line dark:border-line-dark p-3 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                        <KeyRound size={14} className="text-ai-600 dark:text-ai-300" />
                        2. Gemini / Cloud AI
                      </div>
                      <p className="text-[11px] text-ink-soft dark:text-ink-dark/65 leading-relaxed">
                        แปลเป็นธรรมชาติสุด รองรับ 7 ค่าย (Gemini, OpenAI, OpenRouter, Groq, DeepSeek, Claude, Custom) พร้อมโหมด <strong>AI Streaming</strong> และเข้ารหัสคีย์ด้วย Windows DPAPI
                      </p>
                    </div>

                    <div className="rounded-xl border border-line dark:border-line-dark p-3 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                        <Cpu size={14} className="text-sky-600 dark:text-sky-400" />
                        3. Local AI ออฟไลน์
                      </div>
                      <p className="text-[11px] text-ink-soft dark:text-ink-dark/65 leading-relaxed">
                        ต่อ <strong>Ollama</strong> (<code className="font-mono">ollama pull qwen2.5:7b</code>) หรือ <strong>LM Studio</strong> (กด Start Server) เพื่อแปลประโยคยาวแบบ 0 Token ในเครื่อง
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 4: 3 Core Tools Tour */}
              {stepIndex === 3 && (
                <div className="space-y-2.5">
                  <div className="rounded-xl border border-line dark:border-line-dark p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-ink dark:text-ink-dark">
                      <Languages size={15} className="text-ai-600 dark:text-ai-300" />
                      Translation — แปลข้อความ &amp; แยกคำในประโยค (0 Token)
                    </div>
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/70 leading-relaxed">
                      พิมพ์ข้อความแล้วกด <kbd className="px-1 py-0.5 rounded bg-surface dark:bg-surface-dark border border-line dark:border-line-dark font-mono text-[10px]">Enter</kbd> เพื่อแปลทันที ใต้คำแปลจะมีการ์ด <strong>คำในประโยค (0 Token)</strong> ให้คลิกดูความหมายและสร้าง Flashcard ได้โดยไม่เปลือง AI
                    </p>
                  </div>

                  <div className="rounded-xl border border-line dark:border-line-dark p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-ink dark:text-ink-dark">
                      <ScanText size={15} className="text-sky-600 dark:text-sky-400" />
                      Text Extractor (OCR) — จับภาพมังงะ / หน้าจอได้ทุกโปรแกรม
                    </div>
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/70 leading-relaxed">
                      กด <kbd className="px-1 py-0.5 rounded bg-surface dark:bg-surface-dark border border-line dark:border-line-dark font-mono text-[10px]">Ctrl+Shift+E</kbd> (ปรับเป็นปุ่มข้างเมาส์ Mouse3–5 ได้ใน Settings) ลากครอบข้อความ ระบบจะล้างขยะ OCR อัตโนมัติแบบ 0 Token และกดแปลต่อได้ทันที
                    </p>
                  </div>

                  <div className="rounded-xl border border-violet-500/35 bg-violet-500/[0.04] p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-ink dark:text-ink-dark">
                      <MonitorPlay size={15} className="text-violet-600 dark:text-violet-400" />
                      ScreenTranslator — แปลเกม &amp; Visual Novel ลอยทับหน้าจอ
                    </div>
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/70 leading-relaxed">
                      เปิด <strong>Floating Overlay</strong> แล้วกดปุ่ม <strong>ปักหมุดกรอบ OCR</strong> + <strong>เริ่ม Auto-OCR</strong> (หรือต่อ Game Hook / Clipboard) เอาเมาส์ชี้คำญี่ปุ่นบน Overlay เพื่อกด <strong>Save Text เฉพาะคำ</strong>, <strong>สร้าง Flashcard</strong> หรือส่งเข้า <strong>Anki</strong> ได้ทันที พร้อมแคชแยกเฉพาะของ ScreenTranslator
                    </p>
                  </div>
                </div>
              )}

              {/* STEP 5: Ready Launchpad */}
              {stepIndex === 4 && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] p-4 space-y-1.5">
                    <div className="flex items-center gap-2 font-semibold text-sm text-emerald-800 dark:text-emerald-200">
                      <CheckCircle2 size={16} />
                      พร้อมเริ่มใช้งาน Kotoba แล้ว!
                    </div>
                    <p className="text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                      ตั้งค่าภาษาหลักเป็น{" "}
                      <strong>
                        {defaultLang === "Japanese" ? "ภาษาญี่ปุ่น → ไทย" : "ภาษาอังกฤษ → ไทย"}
                      </strong>{" "}
                      เรียบร้อยแล้ว เลือกหน้าที่อยากเริ่มใช้งานด้านล่างได้เลยครับ
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleDismiss(true, activeGoalMeta.recommendedRoute)}
                      className="kotoba-btn focus-ring sm:col-span-2 flex items-center justify-between gap-3 rounded-xl bg-ai-600 hover:bg-ai-700 text-white px-4 py-3 text-left font-medium shadow-sm"
                    >
                      <div>
                        <p className="text-sm font-semibold">{activeGoalMeta.recommendedLabel}</p>
                        <p className="text-[11px] text-white/80">แนะนำตามเป้าหมายที่คุณเลือกไว้</p>
                      </div>
                      <ArrowRight size={16} className="shrink-0" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDismiss(true, "/screen-translator")}
                      className="kotoba-btn focus-ring flex items-center justify-between gap-2 rounded-xl border border-line dark:border-line-dark px-3.5 py-2.5 text-left hover:border-violet-400"
                    >
                      <span className="inline-flex items-center gap-2 font-medium text-ink dark:text-ink-dark">
                        <MonitorPlay size={14} className="text-violet-600 dark:text-violet-400" />
                        เปิด ScreenTranslator
                      </span>
                      <ArrowRight size={13} className="text-ink-soft" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDismiss(true, "/settings")}
                      className="kotoba-btn focus-ring flex items-center justify-between gap-2 rounded-xl border border-line dark:border-line-dark px-3.5 py-2.5 text-left hover:border-ai-400"
                    >
                      <span className="inline-flex items-center gap-2 font-medium text-ink dark:text-ink-dark">
                        <Settings size={14} className="text-ai-600 dark:text-ai-300" />
                        ตั้งค่า API Key / โหลดพจนานุกรม
                      </span>
                      <ArrowRight size={13} className="text-ink-soft" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Footer Controls */}
            <div className="px-6 py-3.5 border-t border-line dark:border-line-dark bg-surface/40 dark:bg-surface-dark/40 flex flex-wrap items-center justify-between gap-3 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-ink dark:text-ink-dark select-none">
                <input
                  type="checkbox"
                  checked={dontShowAgain}
                  onChange={(e) => setDontShowAgain(e.target.checked)}
                  className="accent-ai-600 h-4 w-4 rounded"
                />
                <span>ไม่ขึ้นแสดงหน้านี้อีก</span>
              </label>

              <div className="flex items-center gap-2">
                {stepIndex > 0 ? (
                  <button
                    type="button"
                    onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-lg border border-line dark:border-line-dark px-3 py-1.5 text-xs font-medium text-ink dark:text-ink-dark hover:bg-surface dark:hover:bg-surface-dark"
                  >
                    <ArrowLeft size={13} />
                    ย้อนกลับ
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setView("welcome")}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-lg border border-line dark:border-line-dark px-3 py-1.5 text-xs font-medium text-ink-soft hover:text-ink dark:hover:text-ink-dark"
                  >
                    <ArrowLeft size={13} />
                    หน้าต้อนรับ
                  </button>
                )}

                {!isLastStep ? (
                  <button
                    type="button"
                    onClick={() => setStepIndex((i) => Math.min(totalSteps - 1, i + 1))}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-lg bg-ai-600 hover:bg-ai-700 text-white px-4 py-1.5 text-xs font-medium"
                  >
                    ถัดไป
                    <ArrowRight size={13} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleDismiss(true)}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-1.5 text-xs font-medium"
                  >
                    <Check size={13} />
                    เสร็จสิ้น &amp; เริ่มใช้งาน
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
