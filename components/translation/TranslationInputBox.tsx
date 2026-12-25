"use client";

import type { KeyboardEvent, RefObject } from "react";
import { Loader2, Trash2, Copy, Check, Languages } from "lucide-react";
import { MAX_CONTEXT_SENTENCES } from "@/lib/schemas";
import type { LangChoice } from "@/hooks/useTranslationFlow";

interface TranslationInputBoxProps {
  text: string;
  onTextChange: (value: string) => void;
  language: LangChoice;
  onSelectLanguage: (lang: LangChoice) => void;
  contextMode: boolean;
  onToggleContextMode: () => void;
  sessionContextCount: number;
  onClearSessionContext: () => void;
  textareaRef: RefObject<HTMLTextAreaElement>;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  loading: boolean;
  loadingLang: LangChoice | null;
  hasTranslation: boolean;
  copiedInput: boolean;
  onTranslateJapan: () => void;
  onTranslateEnglish: () => void;
  onCopyInput: () => void;
  onClear: () => void;
}

export default function TranslationInputBox({
  text,
  onTextChange,
  language,
  onSelectLanguage,
  contextMode,
  onToggleContextMode,
  sessionContextCount,
  onClearSessionContext,
  textareaRef,
  onKeyDown,
  loading,
  loadingLang,
  hasTranslation,
  copiedInput,
  onTranslateJapan,
  onTranslateEnglish,
  onCopyInput,
  onClear,
}: TranslationInputBoxProps) {
  return (
    <>
      {/* Language Selection & Session Context Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap gap-2">
          {(["auto", "Japanese", "English"] as LangChoice[]).map((lang) => (
            <button
              key={lang}
              onClick={() => onSelectLanguage(lang)}
              className={`kotoba-btn focus-ring text-xs font-medium rounded-full px-3.5 py-1.5 border ${
                language === lang
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
              }`}
            >
              {lang === "auto" ? "ตรวจจับอัตโนมัติ" : lang}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleContextMode}
            title="ส่งประโยคก่อนหน้า (สูงสุด 3 ประโยคในเซสชันนี้) เพื่อช่วยแปลบทสนทนาต่อเนื่องให้แม่นยำขึ้น"
            className={`kotoba-btn focus-ring text-xs font-medium rounded-full px-3 py-1.5 border ${
              contextMode
                ? "bg-ai-50 dark:bg-ai-700/20 border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-200"
                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/50"
            }`}
          >
            บริบทต่อเนื่อง ({sessionContextCount}/{MAX_CONTEXT_SENTENCES})
          </button>
          {sessionContextCount > 0 && (
            <button
              type="button"
              onClick={onClearSessionContext}
              className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/50 hover:text-vermilion px-2 py-1 rounded"
            >
              ล้างบริบท
            </button>
          )}
        </div>
      </div>

      {/* Input Text Box */}
      <div className="border border-line dark:border-line-dark rounded-lg bg-paper dark:bg-paper-dark">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => onTextChange(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="พิมพ์หรือวางข้อความภาษาญี่ปุ่น/อังกฤษที่นี่... (Enter เพื่อแปล, Shift+Enter ขึ้นบรรทัดใหม่)"
          rows={5}
          className="focus-ring w-full resize-y bg-transparent px-4 py-3 text-[15px] text-ink dark:text-ink-dark placeholder:text-ink-soft/50 dark:placeholder:text-ink-dark/30 rounded-t-lg"
        />
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-t border-line dark:border-line-dark">
          <button
            onClick={onTranslateJapan}
            disabled={loading || !text.trim()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 bg-ai-600 hover:bg-ai-700 text-white text-sm font-medium rounded px-3.5 py-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {loading && loadingLang === "Japanese" ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Languages size={15} className="kotoba-icon-translate" />
            )}
            Translation for Japan
          </button>
          <button
            onClick={onTranslateEnglish}
            disabled={loading || !text.trim()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-sm text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {loading && loadingLang === "English" ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Languages size={15} className="kotoba-icon-translate" />
            )}
            Translation for English
          </button>
          <div className="flex-1" />
          <button
            onClick={onCopyInput}
            disabled={!text}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-sm text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark px-2 py-2 rounded disabled:opacity-40"
          >
            {copiedInput ? (
              <Check size={15} className="text-emerald-500 kotoba-icon-success-pop" />
            ) : (
              <Copy size={15} className="kotoba-icon-copy" />
            )}
            {copiedInput ? "Copied" : "Copy"}
          </button>
          <button
            onClick={onClear}
            disabled={!text && !hasTranslation}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-sm text-ink-soft dark:text-ink-dark/60 hover:text-vermilion px-2 py-2 rounded disabled:opacity-40"
          >
            <Trash2 size={15} className="kotoba-icon-trash" />
            Clear
          </button>
        </div>
      </div>
    </>
  );
}
