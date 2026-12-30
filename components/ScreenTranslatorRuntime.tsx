"use client";

import { useEffect, useRef } from "react";
import {
  broadcastScreenTranslatorMessage,
  extractScreenTranslatorSpeaker,
  findMatchingGameProfile,
  getGameProfiles,
  getScreenTranslatorHistory,
  getScreenTranslatorSettings,
  prepareScreenTranslatorText,
  pushScreenTranslatorHistory,
  saveScreenTranslatorSettings,
  subscribeScreenTranslatorMessages,
  translateForScreenTranslator,
  updateScreenTranslatorHistoryEntry,
} from "@/lib/screen-translator";
import { getTtsSettings, speakWithConfiguredTts } from "@/lib/tts-engine";

/**
 * Persistent background controller mounted in the main Kotoba window (never inside /overlay or /pin-region).
 * Owns:
 *  - Clipboard Auto-Translate + Phase 2 Pinned Auto-OCR translation runner (single source of truth)
 *  - Phase 3 Progressive Dual-Engine Compare updates
 *  - Phase 3 Per-Game Auto-Detect (.exe) Profile switching
 */
export default function ScreenTranslatorRuntime() {
  const abortRef = useRef<AbortController | null>(null);
  const lastTranslatedCleanedRef = useRef<string>("");

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    if (!api) return;

    // Sync active-window tracking state on startup
    const initSettings = getScreenTranslatorSettings();
    void api.setActiveGameWindowTracking?.(initSettings.autoDetectGameProfile);

    const runIncomingText = async (params: {
      rawText: string;
      source: "clipboard" | "ocr" | "hook" | "manual";
      forced?: boolean;
      bypassCache?: boolean;
      ocrPrefix?: string;
    }) => {
      const settings = getScreenTranslatorSettings();
      if (!params.forced && params.source === "clipboard" && !settings.clipboardAutoTranslate) {
        return;
      }

      const speakerExtracted = extractScreenTranslatorSpeaker(params.rawText, settings);
      const prepared = prepareScreenTranslatorText(speakerExtracted.dialogue, settings);
      if (!prepared.accepted) return;

      const dedupKey = (speakerExtracted.speaker ?? "") + "\u001F" + prepared.cleanedText;
      if (!params.forced && dedupKey === lastTranslatedCleanedRef.current) {
        return;
      }

      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
      broadcastScreenTranslatorMessage({
        type: "status-update",
        translating: true,
        error: null,
        pendingText: prepared.cleanedText,
      });

      const activeProfile = settings.activeProfileId
        ? getGameProfiles().find((p) => p.id === settings.activeProfileId) ?? null
        : null;

      let pushedProgressive = false;
      try {
        const recentContext = getScreenTranslatorHistory()
          .slice(0, 3)
          .map((h) => h.cleanedText)
          .reverse();

        const finalEntry = await translateForScreenTranslator({
          rawText: params.rawText.trim(),
          cleanedText: prepared.cleanedText,
          source: params.source,
          settings,
          recentContext,
          glossaryPairs: prepared.glossaryPairs,
          ocrPrefix: params.ocrPrefix,
          profileName: activeProfile?.name ?? null,
          speaker: speakerExtracted.speaker,
          bypassCache: params.bypassCache,
          signal: controller.signal,
          onStreamPreview: (preview) => {
            if (controller.signal.aborted) return;
            broadcastScreenTranslatorMessage({ type: "stream-update", preview });
          },
          onProgressiveEntry: (partialEntry) => {
            if (controller.signal.aborted) return;
            pushedProgressive = true;
            lastTranslatedCleanedRef.current = dedupKey;
            broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
            pushScreenTranslatorHistory(partialEntry, settings.maxHistory);
          },
        });

        if (controller.signal.aborted) return;
        lastTranslatedCleanedRef.current = dedupKey;
        broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
        if (pushedProgressive) {
          updateScreenTranslatorHistoryEntry(finalEntry);
        } else {
          pushScreenTranslatorHistory(finalEntry, settings.maxHistory);
        }
        broadcastScreenTranslatorMessage({ type: "cache-updated" });

        // Phase 4: Auto-Speak new dialogue line if enabled in TTS settings
        const ttsSettings = getTtsSettings();
        if (ttsSettings.autoSpeak) {
          void speakWithConfiguredTts(finalEntry.cleanedText, finalEntry.sourceLanguage, ttsSettings);
        }

        broadcastScreenTranslatorMessage({
          type: "status-update",
          translating: false,
          error: null,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
        broadcastScreenTranslatorMessage({
          type: "status-update",
          translating: false,
          error:
            err instanceof Error
              ? err.message
              : params.source === "hook"
                ? "แปลข้อความจาก Game Hook ไม่สำเร็จ"
                : params.source === "ocr"
                  ? "แปลข้อความจาก Auto-OCR ไม่สำเร็จ"
                  : "แปลข้อความจาก Clipboard ไม่สำเร็จ",
        });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    };

    const offClipboard = api.onScreenOverlayClipboardText?.((text) => {
      void runIncomingText({ rawText: text, source: "clipboard" });
    });

    const offOcrWatch = api.onScreenOcrWatchText?.((evt) => {
      const engineTag =
        evt.engine === "windows"
          ? `WinOCR ${evt.ocrMs}ms`
          : evt.engine === "local-ocr"
            ? `LocalOCR ${evt.ocrMs}ms`
            : `GeminiOCR ${evt.ocrMs}ms`;
      void runIncomingText({
        rawText: evt.text,
        source: "ocr",
        forced: evt.forced,
        ocrPrefix: engineTag,
      });
    });

    // Phase 5: Game Text Hook Bridge (WebSocket Server / HTTP /hook / Textractor-Agent-LunaHook Client)
    const offHookText = api.onScreenHookText?.((evt) => {
      const prefix = evt.threadName ? `Hook · ${evt.threadName}` : "Game Hook";
      void runIncomingText({
        rawText: evt.text,
        source: "hook",
        ocrPrefix: prefix,
      });
    });

    // Phase 3: Automatic Per-Game Profile switch when user focuses a known game .exe
    const offActiveWindow = api.onActiveGameWindowChanged?.((info) => {
      const currentSettings = getScreenTranslatorSettings();
      if (!currentSettings.autoDetectGameProfile) return;
      const profiles = getGameProfiles();
      const matched = findMatchingGameProfile(profiles, info.processName);
      if (!matched || matched.id === currentSettings.activeProfileId) return;

      saveScreenTranslatorSettings({
        activeProfileId: matched.id,
        sourceLanguage: matched.sourceLanguage,
        primaryEngine: matched.primaryEngine,
        secondaryEngine: matched.secondaryEngine,
        customReplaceRules: matched.customReplaceRules,
      });
      void api.updateScreenOcrWatchConfig?.({
        ocrMode: matched.ocrMode,
        language: matched.sourceLanguage === "English" ? "English" : "Japanese",
      });
      if (matched.regions.length > 0) {
        void api.setScreenOcrRegions?.(matched.regions);
      }
    });

    const unsubBroadcast = subscribeScreenTranslatorMessages((msg) => {
      if (msg.type === "history-cleared") {
        lastTranslatedCleanedRef.current = "";
      } else if (msg.type === "entry-deleted") {
        const latest = getScreenTranslatorHistory()[0];
        lastTranslatedCleanedRef.current = latest
          ? (latest.speaker ?? "") + "\u001F" + latest.cleanedText
          : "";
      } else if (msg.type === "entry-added" || msg.type === "entry-updated") {
        lastTranslatedCleanedRef.current =
          (msg.entry.speaker ?? "") + "\u001F" + msg.entry.cleanedText;
      } else if (msg.type === "request-reload") {
        void runIncomingText({
          rawText: msg.entry.rawText || msg.entry.cleanedText,
          source: msg.entry.source,
          forced: true,
          bypassCache: true,
        });
      } else if (msg.type === "settings-updated") {
        void api.setActiveGameWindowTracking?.(msg.settings.autoDetectGameProfile);
      }
    });

    return () => {
      offClipboard?.();
      offOcrWatch?.();
      offHookText?.();
      offActiveWindow?.();
      unsubBroadcast();
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, []);

  return null;
}
