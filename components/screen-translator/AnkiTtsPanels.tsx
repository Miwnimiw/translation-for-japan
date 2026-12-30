"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Database,
  Loader2,
  RefreshCw,
  Volume2,
} from "lucide-react";
import {
  DEFAULT_TTS_SETTINGS,
  getTtsSettings,
  saveTtsSettings,
  speakWithConfiguredTts,
  type TtsEngineId,
  type TtsSettings,
  type VoicevoxSpeakerOption,
} from "@/lib/tts-engine";
import {
  DEFAULT_ANKI_SETTINGS,
  getAnkiSettings,
  saveAnkiSettings,
  type AnkiFieldMapping,
  type AnkiSettings,
} from "@/lib/anki-connect";

export default function AnkiTtsPanels() {
  // TTS State
  const [tts, setTts] = useState<TtsSettings>(DEFAULT_TTS_SETTINGS);
  const [webVoices, setWebVoices] = useState<string[]>([]);
  const [voicevoxSpeakers, setVoicevoxSpeakers] = useState<VoicevoxSpeakerOption[]>([]);
  const [sapiVoices, setSapiVoices] = useState<string[]>([]);
  const [ttsLoading, setTtsLoading] = useState(false);
  const [ttsStatus, setTtsStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  // AnkiConnect State
  const [anki, setAnki] = useState<AnkiSettings>(DEFAULT_ANKI_SETTINGS);
  const [ankiDecks, setAnkiDecks] = useState<string[]>([]);
  const [ankiModels, setAnkiModels] = useState<string[]>([]);
  const [ankiFieldNames, setAnkiFieldNames] = useState<string[]>([]);
  const [ankiLoading, setAnkiLoading] = useState(false);
  const [ankiStatus, setAnkiStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    setTts(getTtsSettings());
    setAnki(getAnkiSettings());

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const loadWebVoices = () => {
        const list = window.speechSynthesis
          .getVoices()
          .filter((v) => v.lang.toLowerCase().startsWith("ja") || v.lang.toLowerCase().startsWith("en"))
          .map((v) => v.name);
        setWebVoices(Array.from(new Set(list)));
      };
      loadWebVoices();
      window.speechSynthesis.addEventListener?.("voiceschanged", loadWebVoices);
      return () => {
        window.speechSynthesis.removeEventListener?.("voiceschanged", loadWebVoices);
      };
    }
  }, []);

  function updateTts<K extends keyof TtsSettings>(key: K, val: TtsSettings[K]) {
    const next = saveTtsSettings({ [key]: val } as Partial<TtsSettings>);
    setTts(next);
  }

  function updateAnki<K extends keyof AnkiSettings>(key: K, val: AnkiSettings[K]) {
    const next = saveAnkiSettings({ [key]: val } as Partial<AnkiSettings>);
    setAnki(next);
  }

  function updateAnkiField<K extends keyof AnkiFieldMapping>(key: K, val: string) {
    const next = saveAnkiSettings({ fields: { ...anki.fields, [key]: val } });
    setAnki(next);
  }

  async function handleLoadTtsVoices() {
    if (tts.engine === "web-speech") return;
    setTtsLoading(true);
    setTtsStatus(null);
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "speakers",
          engine: tts.engine,
          voicevoxUrl: tts.voicevoxUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setTtsStatus({ ok: false, msg: data?.error?.message || "โหลดรายชื่อเสียงไม่สำเร็จ" });
        return;
      }
      if (tts.engine === "voicevox" && Array.isArray(data.speakers)) {
        setVoicevoxSpeakers(data.speakers);
        setTtsStatus({
          ok: true,
          msg: `เชื่อมต่อ VOICEVOX สำเร็จ (พบ ${data.speakers.length} เสียง)`,
        });
      } else if (tts.engine === "windows-sapi" && Array.isArray(data.voices)) {
        setSapiVoices(data.voices);
        setTtsStatus({
          ok: true,
          msg: `โหลดเสียง Windows SAPI5 สำเร็จ (พบ ${data.voices.length} เสียง)`,
        });
      }
    } catch {
      setTtsStatus({ ok: false, msg: "เชื่อมต่อระบบเสียง TTS ไม่สำเร็จ" });
    } finally {
      setTtsLoading(false);
    }
  }

  async function handleTestTts() {
    setTtsLoading(true);
    setTtsStatus(null);
    try {
      const res = await speakWithConfiguredTts("こんにちは、ことばです。", "Japanese", tts);
      if (!res.ok) {
        setTtsStatus({ ok: false, msg: res.error || "ทดสอบเสียงไม่สำเร็จ" });
      } else {
        setTtsStatus({ ok: true, msg: "เล่นเสียงทดสอบแล้ว!" });
      }
    } finally {
      setTtsLoading(false);
    }
  }

  async function handleFetchAnkiMeta(modelOverride?: string) {
    setAnkiLoading(true);
    setAnkiStatus(null);
    try {
      const res = await fetch("/api/anki", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "meta",
          endpointUrl: anki.endpointUrl,
          modelName: modelOverride ?? anki.modelName,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setAnkiStatus({ ok: false, msg: data?.error?.message || "เชื่อมต่อ AnkiConnect ไม่สำเร็จ" });
        return;
      }
      const decks: string[] = Array.isArray(data.deckNames) ? data.deckNames : [];
      const models: string[] = Array.isArray(data.modelNames) ? data.modelNames : [];
      const fields: string[] = Array.isArray(data.fieldNames) ? data.fieldNames : [];
      setAnkiDecks(decks);
      setAnkiModels(models);
      setAnkiFieldNames(fields);
      if (decks.length > 0 && !decks.includes(anki.deckName)) {
        updateAnki("deckName", decks[0]);
      }
      if (data.selectedModel && data.selectedModel !== anki.modelName) {
        updateAnki("modelName", data.selectedModel);
      }
      setAnkiStatus({
        ok: true,
        msg: `เชื่อมต่อ AnkiConnect v${data.version} สำเร็จ (พบ ${decks.length} Deck · ${models.length} Note Type)`,
      });
    } catch {
      setAnkiStatus({
        ok: false,
        msg: "เชื่อมต่อ AnkiConnect ไม่สำเร็จ กรุณาเปิดโปรแกรม Anki ในเครื่องก่อน",
      });
    } finally {
      setAnkiLoading(false);
    }
  }

  return (
    <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Phase 4.1: Multi-Engine TTS Panel */}
      <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-ink dark:text-ink-dark flex items-center gap-1.5">
            <Volume2 size={15} className="text-emerald-600 dark:text-emerald-400" />
            ระบบเสียงอ่านออกเสียง (TTS · 0 Token)
          </h2>
          <label className="inline-flex items-center gap-1.5 text-ink dark:text-ink-dark cursor-pointer">
            <input
              type="checkbox"
              checked={tts.autoSpeak}
              onChange={(e) => updateTts("autoSpeak", e.target.checked)}
              className="accent-emerald-600"
            />
            อ่านประโยคใหม่อัตโนมัติ
          </label>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: "web-speech", label: "Web Speech" },
              { id: "voicevox", label: "VOICEVOX" },
              { id: "windows-sapi", label: "Windows SAPI5" },
            ] as Array<{ id: TtsEngineId; label: string }>
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => updateTts("engine", opt.id)}
              className={`kotoba-btn focus-ring rounded-md border px-2 py-1.5 text-xs font-medium ${
                tts.engine === opt.id
                  ? "bg-emerald-600 border-emerald-600 text-white"
                  : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {tts.engine === "web-speech" && (
          <div className="space-y-1">
            <span className="text-ink-soft dark:text-ink-dark/70">เลือกเสียง (Windows / เบราว์เซอร์)</span>
            <select
              value={tts.webVoiceName}
              onChange={(e) => updateTts("webVoiceName", e.target.value)}
              className="focus-ring w-full rounded-md border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark"
            >
              <option value="">เลือกอัตโนมัติตามภาษา (ja-JP / en-US)</option>
              {webVoices.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        )}

        {tts.engine === "voicevox" && (
          <div className="space-y-2">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={tts.voicevoxUrl}
                onChange={(e) => updateTts("voicevoxUrl", e.target.value)}
                placeholder="http://127.0.0.1:50021"
                className="focus-ring flex-1 rounded-md border border-line dark:border-line-dark bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink dark:text-ink-dark"
              />
              <button
                type="button"
                disabled={ttsLoading}
                onClick={() => void handleLoadTtsVoices()}
                className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md border border-line dark:border-line-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark hover:bg-ai-50 dark:hover:bg-ai-700/20"
              >
                <RefreshCw size={12} className={ttsLoading ? "animate-spin" : ""} />
                โหลดเสียง
              </button>
            </div>
            {voicevoxSpeakers.length > 0 ? (
              <select
                value={tts.voicevoxSpeakerId}
                onChange={(e) => updateTts("voicevoxSpeakerId", Number(e.target.value))}
                className="focus-ring w-full rounded-md border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark"
              >
                {voicevoxSpeakers.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    #{sp.id} · {sp.label}
                  </option>
                ))}
              </select>
            ) : (
              <label className="flex items-center justify-between gap-2">
                <span className="text-ink-soft dark:text-ink-dark/70">Speaker ID (VOICEVOX)</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={tts.voicevoxSpeakerId}
                  onChange={(e) => updateTts("voicevoxSpeakerId", Number(e.target.value))}
                  className="focus-ring w-24 rounded-md border border-line dark:border-line-dark bg-transparent px-2 py-1 font-mono text-xs text-ink dark:text-ink-dark"
                />
              </label>
            )}
          </div>
        )}

        {tts.engine === "windows-sapi" && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-soft dark:text-ink-dark/70">เสียง Windows SAPI5 (รองรับส่งออก WAV เข้า Anki)</span>
              <button
                type="button"
                disabled={ttsLoading}
                onClick={() => void handleLoadTtsVoices()}
                className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded border border-line dark:border-line-dark px-2 py-0.5 text-[11px] text-ink dark:text-ink-dark"
              >
                <RefreshCw size={11} className={ttsLoading ? "animate-spin" : ""} />
                โหลดรายชื่อ
              </button>
            </div>
            <select
              value={tts.sapiVoiceName}
              onChange={(e) => updateTts("sapiVoiceName", e.target.value)}
              className="focus-ring w-full rounded-md border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark"
            >
              <option value="">เลือกอัตโนมัติตามภาษา</option>
              {sapiVoices.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 pt-1">
          <label className="space-y-1">
            <div className="flex justify-between">
              <span className="text-ink-soft dark:text-ink-dark/70">ความเร็ว</span>
              <span className="font-mono text-ink dark:text-ink-dark">{tts.rate.toFixed(2)}x</span>
            </div>
            <input
              type="range"
              min={60}
              max={160}
              step={5}
              value={Math.round(tts.rate * 100)}
              onChange={(e) => updateTts("rate", Number(e.target.value) / 100)}
              className="w-full accent-emerald-600"
            />
          </label>
          <label className="space-y-1">
            <div className="flex justify-between">
              <span className="text-ink-soft dark:text-ink-dark/70">ระดับเสียง</span>
              <span className="font-mono text-ink dark:text-ink-dark">
                {Math.round(tts.volume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={Math.round(tts.volume * 100)}
              onChange={(e) => updateTts("volume", Number(e.target.value) / 100)}
              className="w-full accent-emerald-600"
            />
          </label>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            disabled={ttsLoading}
            onClick={() => void handleTestTts()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 text-xs font-medium disabled:opacity-50"
          >
            {ttsLoading ? <Loader2 size={12} className="animate-spin" /> : <Volume2 size={12} />}
            ทดสอบฟังเสียง
          </button>
          {ttsStatus && (
            <span
              className={`text-[11px] truncate ${
                ttsStatus.ok
                  ? "text-emerald-700 dark:text-emerald-300"
                  : "text-vermilion"
              }`}
            >
              {ttsStatus.msg}
            </span>
          )}
        </div>
      </div>

      {/* Phase 4.2: AnkiConnect Sentence Mining Panel */}
      <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-ink dark:text-ink-dark flex items-center gap-1.5">
            <Database size={15} className="text-sky-600 dark:text-sky-400" />
            AnkiConnect Sentence Mining (ภาพเกม + เสียง)
          </h2>
          <label className="inline-flex items-center gap-1.5 text-ink dark:text-ink-dark cursor-pointer">
            <input
              type="checkbox"
              checked={anki.enabled}
              onChange={(e) => updateAnki("enabled", e.target.checked)}
              className="accent-sky-600"
            />
            เปิดใช้งานส่งเข้า Anki
          </label>
        </div>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={anki.endpointUrl}
            onChange={(e) => updateAnki("endpointUrl", e.target.value)}
            placeholder="http://127.0.0.1:8765"
            className="focus-ring flex-1 rounded-md border border-line dark:border-line-dark bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink dark:text-ink-dark"
          />
          <button
            type="button"
            disabled={ankiLoading}
            onClick={() => void handleFetchAnkiMeta()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 text-xs font-medium disabled:opacity-50"
          >
            {ankiLoading ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <CheckCircle2 size={12} />
            )}
            เชื่อมต่อ / โหลด Deck
          </button>
        </div>

        {ankiStatus && (
          <p
            className={`text-[11px] rounded px-2.5 py-1.5 border ${
              ankiStatus.ok
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-vermilion/30 bg-vermilion/10 text-vermilion"
            }`}
          >
            {ankiStatus.msg}
          </p>
        )}

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-ink-soft dark:text-ink-dark/70">Deck ปลายทาง</span>
            {ankiDecks.length > 0 ? (
              <select
                value={anki.deckName}
                onChange={(e) => updateAnki("deckName", e.target.value)}
                className="focus-ring w-full rounded-md border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-2 py-1.5 text-xs text-ink dark:text-ink-dark"
              >
                {ankiDecks.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={anki.deckName}
                onChange={(e) => updateAnki("deckName", e.target.value)}
                className="focus-ring w-full rounded-md border border-line dark:border-line-dark bg-transparent px-2 py-1.5 text-xs text-ink dark:text-ink-dark"
              />
            )}
          </label>

          <label className="space-y-1">
            <span className="text-ink-soft dark:text-ink-dark/70">Note Type (Model)</span>
            {ankiModels.length > 0 ? (
              <select
                value={anki.modelName}
                onChange={(e) => {
                  updateAnki("modelName", e.target.value);
                  void handleFetchAnkiMeta(e.target.value);
                }}
                className="focus-ring w-full rounded-md border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-2 py-1.5 text-xs text-ink dark:text-ink-dark"
              >
                {ankiModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={anki.modelName}
                onChange={(e) => updateAnki("modelName", e.target.value)}
                className="focus-ring w-full rounded-md border border-line dark:border-line-dark bg-transparent px-2 py-1.5 text-xs text-ink dark:text-ink-dark"
              />
            )}
          </label>
        </div>

        {/* Field Mapping (compact grid) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 pt-1 border-t border-line dark:border-line-dark">
          {(
            [
              ["word", "คำศัพท์"],
              ["reading", "คำอ่าน"],
              ["meaning", "ความหมาย"],
              ["sentence", "ประโยคเกม"],
              ["picture", "รูปแคปเกม"],
              ["audio", "ไฟล์เสียง WAV"],
            ] as Array<[keyof AnkiFieldMapping, string]>
          ).map(([fieldKey, label]) => (
            <label key={fieldKey} className="space-y-0.5">
              <span className="text-[10px] text-ink-soft dark:text-ink-dark/65">{label}</span>
              {ankiFieldNames.length > 0 ? (
                <select
                  value={anki.fields[fieldKey]}
                  onChange={(e) => updateAnkiField(fieldKey, e.target.value)}
                  className="focus-ring w-full rounded border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-1.5 py-1 text-[11px] text-ink dark:text-ink-dark"
                >
                  <option value="">(ไม่ส่ง)</option>
                  {ankiFieldNames.map((fn) => (
                    <option key={fn} value={fn}>
                      {fn}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={anki.fields[fieldKey]}
                  onChange={(e) => updateAnkiField(fieldKey, e.target.value)}
                  placeholder="ชื่อ Field"
                  className="focus-ring w-full rounded border border-line dark:border-line-dark bg-transparent px-1.5 py-1 text-[11px] text-ink dark:text-ink-dark"
                />
              )}
            </label>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-ink dark:text-ink-dark">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={anki.includeScreenshot}
              onChange={(e) => updateAnki("includeScreenshot", e.target.checked)}
              className="accent-sky-600"
            />
            แนบภาพแคปเกมล่าสุด
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={anki.includeAudio}
              onChange={(e) => updateAnki("includeAudio", e.target.checked)}
              className="accent-sky-600"
            />
            แนบเสียง WAV (VOICEVOX/SAPI)
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={anki.allowDuplicate}
              onChange={(e) => updateAnki("allowDuplicate", e.target.checked)}
              className="accent-sky-600"
            />
            อนุญาตการ์ดซ้ำ
          </label>
        </div>
      </div>
    </section>
  );
}
