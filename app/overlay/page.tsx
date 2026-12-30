"use client";

import { useEffect, useState } from "react";
import OverlaySurface from "@/components/screen-translator/OverlaySurface";
import {
  broadcastScreenTranslatorMessage,
  clearScreenTranslatorHistory,
  DEFAULT_SCREEN_TRANSLATOR_SETTINGS,
  deleteScreenTranslatorHistoryEntry,
  getScreenTranslatorHistory,
  getScreenTranslatorSettings,
  saveScreenTranslatorSettings,
  subscribeScreenTranslatorMessages,
  type ScreenTranslatorEntry,
  type ScreenTranslatorSettings,
  type ScreenTranslatorStreamPreview,
} from "@/lib/screen-translator";

export default function ScreenTranslatorOverlayPage() {
  const [settings, setSettings] = useState<ScreenTranslatorSettings>(
    DEFAULT_SCREEN_TRANSLATOR_SETTINGS
  );
  const [history, setHistory] = useState<ScreenTranslatorEntry[]>([]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [streamingPreview, setStreamingPreview] =
    useState<ScreenTranslatorStreamPreview | null>(null);
  const [translating, setTranslating] = useState(false);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocrWatchState, setOcrWatchState] = useState<DesktopScreenOcrWatchState | null>(null);

  useEffect(() => {
    // Ensure pure transparency on the dedicated Electron Overlay window
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";

    setSettings(getScreenTranslatorSettings());
    setHistory(getScreenTranslatorHistory());

    const unsubMessages = subscribeScreenTranslatorMessages((msg) => {
      if (msg.type === "settings-updated") {
        setSettings(msg.settings);
      } else if (msg.type === "stream-update") {
        setStreamingPreview(msg.preview);
      } else if (msg.type === "entry-added") {
        setStreamingPreview(null);
        setHistory(getScreenTranslatorHistory());
        setHistoryIndex(0);
      } else if (msg.type === "entry-updated") {
        setStreamingPreview(null);
        setHistory(getScreenTranslatorHistory());
      } else if (msg.type === "entry-deleted") {
        const nextList = getScreenTranslatorHistory();
        setHistory(nextList);
        setHistoryIndex((i) => Math.max(0, Math.min(i, Math.max(0, nextList.length - 1))));
      } else if (msg.type === "select-entry") {
        const list = getScreenTranslatorHistory();
        setHistory(list);
        const idx = list.findIndex((item) => item.id === msg.entryId);
        if (idx >= 0) setHistoryIndex(idx);
      } else if (msg.type === "status-update") {
        setTranslating(msg.translating);
        setError(msg.error);
        setPendingText(msg.pendingText ?? null);
        if (!msg.translating) setStreamingPreview(null);
      } else if (msg.type === "history-cleared") {
        setStreamingPreview(null);
        setHistory([]);
        setHistoryIndex(0);
      }
    });

    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    void api?.getScreenOcrWatchState?.().then((ws) => {
      if (ws) setOcrWatchState(ws);
    });
    const offOcrWatchState = api?.onScreenOcrWatchStateChanged?.((ws) => {
      setOcrWatchState(ws);
    });
    const offOverlayState = api?.onScreenOverlayStateChanged?.((st) => {
      setSettings((prev) =>
        prev.clickThrough === st.clickThrough &&
        prev.clipboardAutoTranslate === st.clipboardWatch
          ? prev
          : {
              ...prev,
              clickThrough: st.clickThrough,
              clipboardAutoTranslate: st.clipboardWatch,
            }
      );
    });

    return () => {
      unsubMessages();
      offOverlayState?.();
      offOcrWatchState?.();
    };
  }, []);

  const currentEntry = history[historyIndex] ?? null;

  function handleTogglePause() {
    const nextEnabled = !settings.clipboardAutoTranslate;
    const updated = saveScreenTranslatorSettings({ clipboardAutoTranslate: nextEnabled });
    setSettings(updated);
    void window.electronAPI?.setScreenOverlayClipboardWatch?.(nextEnabled);
  }

  function handleToggleClickThrough() {
    const nextLocked = !settings.clickThrough;
    const updated = saveScreenTranslatorSettings({ clickThrough: nextLocked });
    setSettings(updated);
    void window.electronAPI?.setScreenOverlayClickThrough?.(nextLocked);
  }

  return (
    <OverlaySurface
      settings={settings}
      entry={currentEntry}
      streamingPreview={streamingPreview}
      historyIndex={historyIndex}
      historyTotal={history.length}
      translating={translating}
      pendingText={pendingText}
      error={error || ocrWatchState?.error || null}
      isStandaloneWindow
      ocrWatchRunning={Boolean(ocrWatchState?.running)}
      ocrWatchStatus={ocrWatchState?.status ?? "idle"}
      hasPinnedRegions={(ocrWatchState?.regions.length ?? 0) > 0}
      framesVisible={Boolean(ocrWatchState?.framesVisible)}
      onReloadEntry={(targetEntry) =>
        broadcastScreenTranslatorMessage({ type: "request-reload", entry: targetEntry })
      }
      onPinOcrRegion={() => void window.electronAPI?.selectScreenOcrRegion?.()}
      onToggleFramesVisible={() =>
        void window.electronAPI?.setScreenOcrFramesVisible?.(!ocrWatchState?.framesVisible)
      }
      onScanOcrNow={() => void window.electronAPI?.scanScreenOcrNow?.()}
      onToggleOcrWatch={() => void window.electronAPI?.toggleScreenOcrWatch?.()}
      onPrevHistory={() => setHistoryIndex((i) => Math.min(history.length - 1, i + 1))}
      onNextHistory={() => setHistoryIndex((i) => Math.max(0, i - 1))}
      onDeleteHistoryEntry={(entryId) => {
        const nextList = deleteScreenTranslatorHistoryEntry(entryId);
        setHistory(nextList);
        setHistoryIndex((i) => Math.max(0, Math.min(i, Math.max(0, nextList.length - 1))));
      }}
      onClearAllHistory={() => {
        clearScreenTranslatorHistory();
        setHistory([]);
        setHistoryIndex(0);
      }}
      onTogglePause={handleTogglePause}
      onToggleClickThrough={handleToggleClickThrough}
      onOpenDashboard={() => void window.electronAPI?.focusScreenTranslatorDashboard?.()}
      onClose={() => void window.electronAPI?.closeScreenOverlay?.()}
    />
  );
}
