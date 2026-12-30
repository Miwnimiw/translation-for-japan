"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, ChevronDown, ChevronUp, Layers, X } from "lucide-react";
import type { FlashcardEntry, SourceLanguage } from "@/lib/types";
import {
  SENTENCE_SCAN_MAX_LENGTH,
  shouldScanJapaneseSentence,
  type SentenceScanResult,
  type SentenceTokenMatch,
} from "@/lib/jp-sentence-scanner";
import { scanJapaneseSentenceAsync } from "@/lib/dictionary-db";
import { addFlashcard, saveVocabulary } from "@/lib/storage";
import { generateId } from "@/lib/id";
import { getJlptBadgeClasses } from "@/components/GrammarReferenceModal";

interface SentenceWordsPanelProps {
  text: string;
  sourceLanguage: SourceLanguage;
  isSingleWordDictionaryHit?: boolean;
}

function getWordKey(word: SentenceTokenMatch): string {
  return word.matchedTerm + "\u001F" + (word.matchedReading ?? "");
}

export default function SentenceWordsPanel({
  text,
  sourceLanguage,
  isSingleWordDictionaryHit = false,
}: SentenceWordsPanelProps) {
  const eligible = shouldScanJapaneseSentence(text, sourceLanguage, {
    isSingleWordDictionaryHit,
  });

  const [scanResult, setScanResult] = useState<SentenceScanResult | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [addedKeys, setAddedKeys] = useState<Record<string, boolean>>({});
  const [pendingDupCard, setPendingDupCard] = useState<{
    key: string;
    card: FlashcardEntry;
  } | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    const reqId = ++reqIdRef.current;
    setPendingDupCard(null);
    setSelectedKey(null);

    if (!eligible) {
      setScanResult(null);
      return;
    }

    void scanJapaneseSentenceAsync(text).then((res) => {
      if (reqId !== reqIdRef.current) return;
      setScanResult(res);
    });
  }, [text, eligible]);

  if (!eligible || !scanResult || scanResult.words.length === 0) {
    return null;
  }

  const activeWord =
    selectedKey !== null
      ? scanResult.words.find((w) => getWordKey(w) === selectedKey) ?? null
      : null;
  const activeKey = activeWord ? getWordKey(activeWord) : null;
  const isActiveAdded = activeKey ? Boolean(addedKeys[activeKey]) : false;

  function handleCreateFlashcard(word: SentenceTokenMatch) {
    const key = getWordKey(word);
    const now = new Date().toISOString();
    const meanings =
      word.meanings.length > 0
        ? word.meanings
        : word.englishGloss && word.englishGloss.length > 0
          ? word.englishGloss.map((g) => `[EN] ${g}`)
          : [word.matchedTerm];
    const explanation = word.deinflectionLabel
      ? `รูปในประโยค: ${word.surface} (${word.deinflectionLabel}) · จากพจนานุกรมในเครื่อง (${word.packName})`
      : `จากพจนานุกรมในเครื่อง (${word.packName})`;

    const vocab = saveVocabulary({
      id: generateId("voc"),
      sourceLanguage: "Japanese",
      word: word.matchedTerm,
      reading: word.matchedReading,
      partOfSpeech: word.partOfSpeech,
      meaning: meanings,
      explanation,
      usageNote: word.jlptLevel ? `JLPT ${word.jlptLevel}` : null,
      examples: [],
      relatedWords: [],
      createdAt: now,
    });

    const card: FlashcardEntry = {
      id: generateId("fc"),
      vocabularyId: vocab.id,
      word: word.matchedTerm,
      reading: word.matchedReading,
      meaning: meanings,
      explanation,
      examples: [],
      language: "Japanese",
      createdAt: now,
      reviewStatus: "new",
    };

    const res = addFlashcard(card);
    if (res.duplicate) {
      setPendingDupCard({ key, card });
      return;
    }

    setPendingDupCard(null);
    setAddedKeys((prev) => ({ ...prev, [key]: true }));
  }

  function handleConfirmDuplicateCard() {
    if (!pendingDupCard) return;
    addFlashcard(pendingDupCard.card, { allowDuplicate: true });
    setAddedKeys((prev) => ({ ...prev, [pendingDupCard.key]: true }));
    setPendingDupCard(null);
  }

  const primaryMeaningsText = activeWord
    ? activeWord.meanings.length > 0
      ? activeWord.meanings.join(" · ")
      : activeWord.englishGloss && activeWord.englishGloss.length > 0
        ? `[EN] ${activeWord.englishGloss.join(" · ")}`
        : activeWord.matchedTerm
    : "";

  return (
    <div className="kotoba-reveal mt-4 border border-line dark:border-line-dark rounded-lg bg-paper dark:bg-paper-dark overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-line dark:border-line-dark bg-ai-50/40 dark:bg-ai-700/10">
        <div className="flex items-center gap-2">
          <BookOpen size={14} className="text-ai-600 dark:text-ai-300" />
          <span className="text-xs font-medium text-ink dark:text-ink-dark">
            คำในประโยค
          </span>
          <span className="inline-flex items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2 py-0.5 text-[10px] font-medium">
            0 Token · พบ {scanResult.words.length} คำ
          </span>
        </div>
        <span className="text-[11px] text-ink-soft dark:text-ink-dark/55">
          {scanResult.truncated
            ? `สแกน ${SENTENCE_SCAN_MAX_LENGTH} ตัวอักษรแรก · คลิกคำเพื่อดูความหมาย`
            : "คลิกคำเพื่อดูความหมาย / สร้าง Flashcard"}
        </span>
      </div>

      {/* Clickable Word Chips */}
      <div className="px-4 py-3 flex flex-wrap gap-1.5">
        {scanResult.words.map((word) => {
          const key = getWordKey(word);
          const isSelected = key === selectedKey;
          const showBaseHint = word.surface !== word.matchedTerm;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setSelectedKey(isSelected ? null : key);
                setPendingDupCard(null);
              }}
              className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs border transition-colors ${
                isSelected
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink dark:text-ink-dark hover:border-ai-300 dark:hover:border-ai-500"
              }`}
            >
              {word.jlptLevel && (
                <span
                  className={`text-[10px] font-semibold px-1 rounded ${
                    isSelected
                      ? "bg-white/20 text-white"
                      : getJlptBadgeClasses(word.jlptLevel)
                  }`}
                >
                  {word.jlptLevel}
                </span>
              )}
              <span className="font-jp font-medium">{word.surface}</span>
              {showBaseHint && (
                <span
                  className={`font-jp text-[11px] ${
                    isSelected ? "text-white/80" : "text-ink-soft dark:text-ink-dark/60"
                  }`}
                >
                  → {word.matchedTerm}
                </span>
              )}
              {isSelected ? (
                <ChevronUp size={12} />
              ) : (
                <ChevronDown size={12} className="opacity-60" />
              )}
            </button>
          );
        })}
      </div>

      {/* Expanded Word Detail Card */}
      {activeWord && (
        <div className="px-4 pb-4 pt-3 border-t border-line dark:border-line-dark bg-ai-50/20 dark:bg-ai-700/5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {activeWord.jlptLevel && (
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border ${getJlptBadgeClasses(activeWord.jlptLevel)}`}
                >
                  {activeWord.jlptLevel}
                </span>
              )}
              <span className="font-jp text-base font-semibold text-ink dark:text-ink-dark">
                {activeWord.matchedTerm}
              </span>
              {activeWord.matchedReading &&
                activeWord.matchedReading !== activeWord.matchedTerm && (
                  <span className="font-jp text-xs text-ink-soft dark:text-ink-dark/65">
                    ({activeWord.matchedReading})
                  </span>
                )}
              {activeWord.partOfSpeech && (
                <span className="text-[11px] rounded-full px-2 py-0.5 border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/65">
                  {activeWord.partOfSpeech}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => handleCreateFlashcard(activeWord)}
              className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium border transition-colors ${
                isActiveAdded
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                  : "border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-200 bg-paper dark:bg-paper-dark hover:bg-ai-50 dark:hover:bg-ai-700/20"
              }`}
            >
              {isActiveAdded ? (
                <>
                  <Check size={13} className="text-emerald-600 dark:text-emerald-400" />
                  เพิ่มลง Flashcards แล้ว
                </>
              ) : (
                <>
                  <Layers size={13} />
                  สร้าง Flashcard
                </>
              )}
            </button>
          </div>

          {activeWord.deinflectionLabel && (
            <div className="inline-flex flex-wrap items-center gap-1.5 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 px-2.5 py-0.5 text-[11px]">
              <span className="font-jp">「{activeWord.surface}」</span>
              <span>→ ผันจาก</span>
              <span className="font-jp font-medium">{activeWord.matchedTerm}</span>
              <span>· {activeWord.deinflectionLabel}</span>
            </div>
          )}

          <p className="text-sm font-medium text-ink dark:text-ink-dark leading-relaxed">
            {primaryMeaningsText}
          </p>

          {pendingDupCard && pendingDupCard.key === activeKey && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200">
              <span>มีการ์ดคำนี้อยู่แล้วใน Flashcards</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleConfirmDuplicateCard}
                  className="kotoba-btn focus-ring rounded px-2.5 py-0.5 text-[11px] font-medium bg-amber-600 text-white hover:bg-amber-700"
                >
                  เพิ่มอยู่ดี
                </button>
                <button
                  type="button"
                  onClick={() => setPendingDupCard(null)}
                  aria-label="ปิดการแจ้งเตือนการ์ดซ้ำ"
                  className="kotoba-btn focus-ring p-1 rounded hover:bg-amber-500/20"
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {activeWord.alternates.length > 0 && (
            <div className="pt-1 border-t border-line/60 dark:border-line-dark/60 space-y-1">
              <p className="text-[11px] text-ink-soft dark:text-ink-dark/60">
                คำพ้องเสียง / ความหมายอื่น:
              </p>
              <div className="flex flex-wrap gap-1.5">
                {activeWord.alternates.map((alt, idx) => {
                  const altMeaning =
                    alt.meanings.length > 0
                      ? alt.meanings.join(" · ")
                      : alt.englishGloss && alt.englishGloss.length > 0
                        ? `[EN] ${alt.englishGloss.join(" · ")}`
                        : alt.matchedTerm;
                  return (
                    <span
                      key={`${alt.matchedTerm}-${alt.matchedReading ?? ""}-${idx}`}
                      className="inline-flex items-center gap-1 rounded border border-line/80 dark:border-line-dark/80 bg-paper dark:bg-paper-dark px-2 py-0.5 text-[11px] text-ink dark:text-ink-dark"
                    >
                      <span className="font-jp font-medium">{alt.matchedTerm}</span>
                      {alt.matchedReading && alt.matchedReading !== alt.matchedTerm && (
                        <span className="font-jp text-ink-soft dark:text-ink-dark/60">
                          ({alt.matchedReading})
                        </span>
                      )}
                      <span className="text-ink-soft dark:text-ink-dark/80">
                        — {altMeaning}
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <p className="text-[10px] text-ink-soft/80 dark:text-ink-dark/45">
            แหล่งข้อมูล: {activeWord.packName}
          </p>
        </div>
      )}
    </div>
  );
}
