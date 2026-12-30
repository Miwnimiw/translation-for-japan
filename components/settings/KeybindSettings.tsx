"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Keyboard, RotateCcw, X } from "lucide-react";
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  KEYBIND_ACTION_MAP,
  detectKeybindConflicts,
  formatAcceleratorForDisplay,
  formatHeldModifiers,
  getKeybinds,
  keyboardEventToAccelerator,
  mouseEventToAccelerator,
  resetAllKeybinds,
  saveKeybinds,
  setKeybindRecordingActive,
  subscribeKeybinds,
  validateKeybind,
  type GlobalKeybindActionId,
  type KeybindActionDefinition,
  type KeybindActionId,
  type KeybindGroupId,
  type KeybindMap,
} from "@/lib/keybinds";

interface KeybindSettingsProps {
  desktop: DesktopStatus | null;
  onDesktopStatusChange: (next: DesktopStatus) => void;
}

const GROUP_TITLES: Record<KeybindGroupId, { title: string; subtitle: string }> = {
  global: {
    title: "คีย์ลัดระดับระบบ (Global · Windows Desktop)",
    subtitle: "กดใช้งานได้ทันทีแม้เปิดเกมหรือโปรแกรมอื่นอยู่",
  },
  navigation: {
    title: "คีย์ลัดภายในแอป (Navigation & Settings)",
    subtitle: "สลับหน้าหรือเปิดหน้าต่าง Settings ได้เร็วขึ้น",
  },
  flashcards: {
    title: "คีย์ลัดหน้า Flashcards",
    subtitle: "ควบคุมบัตรคำด้วยคีย์บอร์ดขณะทบทวน",
  },
};

function isGlobalAction(id: KeybindActionId): id is GlobalKeybindActionId {
  return id === "captureScreen" || id === "toggleWindow";
}

export default function KeybindSettings({
  desktop,
  onDesktopStatusChange,
}: KeybindSettingsProps) {
  const [keybinds, setKeybinds] = useState<KeybindMap>({ ...DEFAULT_KEYBINDS });
  const [recordingId, setRecordingId] = useState<KeybindActionId | null>(null);
  const [livePreview, setLivePreview] = useState<string>("กดปุ่มคีย์บอร์ด หรือปุ่มเมาส์...");
  const [feedback, setFeedback] = useState<{
    kind: "success" | "warning" | "error";
    text: string;
  } | null>(null);
  const [busyActionId, setBusyActionId] = useState<KeybindActionId | "all" | null>(null);

  const recordingIdRef = useRef<KeybindActionId | null>(null);
  const suppressAuxUntilRef = useRef<number>(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const loaded = getKeybinds();
    setKeybinds(loaded);
    const unsub = subscribeKeybinds((next) => {
      if (isMountedRef.current) setKeybinds(next);
    });
    return () => {
      isMountedRef.current = false;
      unsub();
      if (recordingIdRef.current !== null) {
        recordingIdRef.current = null;
        setKeybindRecordingActive(false);
        void window.electronAPI?.setShortcutRecording?.(false);
      }
    };
  }, []);

  // Sync authoritative Desktop global shortcut values from Electron main settings.json
  useEffect(() => {
    if (!desktop) return;
    const desktopCapture = desktop.shortcutStatuses?.captureScreen?.shortcut ?? desktop.shortcut;
    const desktopToggle = desktop.shortcutStatuses?.toggleWindow?.shortcut ?? "";
    const current = getKeybinds();
    const patch: Partial<KeybindMap> = {};
    if (typeof desktopCapture === "string" && desktopCapture !== current.captureScreen) {
      patch.captureScreen = desktopCapture;
    }
    if (typeof desktopToggle === "string" && desktopToggle !== current.toggleWindow) {
      patch.toggleWindow = desktopToggle;
    }
    if (Object.keys(patch).length > 0) {
      setKeybinds(saveKeybinds(patch));
    }
  }, [desktop]);

  const stopRecording = useCallback(() => {
    recordingIdRef.current = null;
    setRecordingId(null);
    setLivePreview("กดปุ่มคีย์บอร์ด หรือปุ่มเมาส์...");
    setKeybindRecordingActive(false);
    void window.electronAPI?.setShortcutRecording?.(false);
  }, []);

  const startRecording = useCallback((actionId: KeybindActionId) => {
    setFeedback(null);
    recordingIdRef.current = actionId;
    setRecordingId(actionId);
    setLivePreview("กดปุ่มคีย์บอร์ด หรือปุ่มเมาส์...");
    setKeybindRecordingActive(true);
    void window.electronAPI?.setShortcutRecording?.(true);
  }, []);

  const commitKeybind = useCallback(
    async (actionId: KeybindActionId, rawAccelerator: string) => {
      const checked = validateKeybind(actionId, rawAccelerator);
      if (!checked.ok) {
        setFeedback({ kind: "error", text: checked.error || "คีย์ลัดนี้ไม่รองรับ" });
        stopRecording();
        return;
      }

      const nextAcc = checked.normalized;
      stopRecording();

      if (desktop && isGlobalAction(actionId) && window.electronAPI?.updateGlobalKeybind) {
        setBusyActionId(actionId);
        try {
          const res = await window.electronAPI.updateGlobalKeybind(actionId, nextAcc);
          if (!isMountedRef.current) return;
          if (res.status) onDesktopStatusChange(res.status);
          if (res.ok) {
            const updated = saveKeybinds({ [actionId]: nextAcc });
            setKeybinds(updated);
            if (res.error) {
              setFeedback({ kind: "error", text: res.error });
            } else {
              const label = KEYBIND_ACTION_MAP[actionId].label;
              const baseText = nextAcc
                ? `ตั้งคีย์ลัด “${label}” เป็น ${formatAcceleratorForDisplay(nextAcc)} แล้ว`
                : `ปิดคีย์ลัด “${label}” แล้ว`;
              setFeedback(
                checked.warning
                  ? { kind: "warning", text: `${baseText} — ${checked.warning}` }
                  : { kind: "success", text: baseText }
              );
            }
          } else {
            setFeedback({ kind: "error", text: res.error || "บันทึกคีย์ลัดไม่สำเร็จ" });
          }
        } catch (err) {
          if (!isMountedRef.current) return;
          setFeedback({
            kind: "error",
            text: err instanceof Error ? err.message : "บันทึกคีย์ลัดไม่สำเร็จ",
          });
        } finally {
          if (isMountedRef.current) setBusyActionId(null);
        }
        return;
      }

      const updated = saveKeybinds({ [actionId]: nextAcc });
      setKeybinds(updated);
      const label = KEYBIND_ACTION_MAP[actionId].label;
      const baseText = nextAcc
        ? `ตั้งคีย์ลัด “${label}” เป็น ${formatAcceleratorForDisplay(nextAcc)} แล้ว`
        : `ปิดคีย์ลัด “${label}” แล้ว`;
      setFeedback(
        checked.warning
          ? { kind: "warning", text: `${baseText} — ${checked.warning}` }
          : { kind: "success", text: baseText }
      );
    },
    [desktop, onDesktopStatusChange, stopRecording]
  );

  // Capture-phase keyboard + gaming mouse listener while recording (Minecraft Controls style)
  useEffect(() => {
    if (!recordingId) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === "function") {
        e.stopImmediatePropagation();
      }

      if (e.code === "Escape" || e.key === "Escape") {
        stopRecording();
        return;
      }

      const acc = keyboardEventToAccelerator(e);
      if (!acc) {
        setLivePreview(formatHeldModifiers(e));
        return;
      }

      void commitKeybind(recordingId, acc);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!recordingIdRef.current) return;
      setLivePreview(formatHeldModifiers(e));
    };

    const onMouseDown = (e: MouseEvent) => {
      // Extra gaming mouse buttons (Middle = 1, Back/X1 = 3, Forward/X2 = 4) bind immediately!
      const mouseAcc = mouseEventToAccelerator(e);
      if (mouseAcc) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === "function") {
          e.stopImmediatePropagation();
        }
        suppressAuxUntilRef.current = Date.now() + 250;
        void commitKeybind(recordingId, mouseAcc);
        return;
      }
      // Right click cancels recording safely without opening context menu
      if (e.button === 2) {
        e.preventDefault();
        stopRecording();
      }
    };

    const onSuppressExtraMouse = (e: MouseEvent) => {
      if (e.button === 1 || e.button === 3 || e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onWindowBlur = () => {
      stopRecording();
    };

    const offNativeMouse = window.electronAPI?.onMouseButtonRecorded?.((mouseToken) => {
      if (!recordingIdRef.current) return;
      suppressAuxUntilRef.current = Date.now() + 250;
      void commitKeybind(recordingIdRef.current, mouseToken);
    });

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", onMouseDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onSuppressExtraMouse, true);
    window.addEventListener("auxclick", onSuppressExtraMouse, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      offNativeMouse?.();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", onMouseDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onSuppressExtraMouse, true);
      window.removeEventListener("auxclick", onSuppressExtraMouse, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [recordingId, commitKeybind, stopRecording]);

  // Brief post-capture guard so releasing Mouse4/Mouse5 after binding doesn't trigger browser Back/Forward
  useEffect(() => {
    const guardPostCapture = (e: MouseEvent) => {
      if (Date.now() < suppressAuxUntilRef.current && (e.button === 1 || e.button === 3 || e.button === 4)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("mouseup", guardPostCapture, true);
    window.addEventListener("auxclick", guardPostCapture, true);
    return () => {
      window.removeEventListener("mouseup", guardPostCapture, true);
      window.removeEventListener("auxclick", guardPostCapture, true);
    };
  }, []);

  async function handleResetAll() {
    stopRecording();
    setFeedback(null);
    setBusyActionId("all");
    try {
      if (desktop && window.electronAPI?.updateGlobalKeybind) {
        const r1 = await window.electronAPI.updateGlobalKeybind(
          "captureScreen",
          DEFAULT_KEYBINDS.captureScreen
        );
        if (r1.status && isMountedRef.current) onDesktopStatusChange(r1.status);
        const r2 = await window.electronAPI.updateGlobalKeybind(
          "toggleWindow",
          DEFAULT_KEYBINDS.toggleWindow
        );
        if (r2.status && isMountedRef.current) onDesktopStatusChange(r2.status);
      }
      if (!isMountedRef.current) return;
      const reset = resetAllKeybinds();
      setKeybinds(reset);
      setFeedback({ kind: "success", text: "รีเซ็ตคีย์ลัดทั้งหมดกลับเป็นค่าเริ่มต้นแล้ว" });
    } catch {
      if (isMountedRef.current) {
        setFeedback({ kind: "error", text: "ไม่สามารถรีเซ็ตคีย์ลัดทั้งหมดได้" });
      }
    } finally {
      if (isMountedRef.current) setBusyActionId(null);
    }
  }

  const conflicts = useMemo(() => detectKeybindConflicts(keybinds), [keybinds]);

  const hasAnyCustom = useMemo(
    () => KEYBIND_ACTIONS.some((def) => keybinds[def.id] !== def.defaultAccelerator),
    [keybinds]
  );

  const groupedActions = useMemo(() => {
    const groups: Array<{ id: KeybindGroupId; items: KeybindActionDefinition[] }> = [
      {
        id: "global",
        items: KEYBIND_ACTIONS.filter((a) =>
          a.group === "global" && (desktop ? true : a.id === "captureScreen")
        ),
      },
      {
        id: "navigation",
        items: KEYBIND_ACTIONS.filter((a) => a.group === "navigation"),
      },
      {
        id: "flashcards",
        items: KEYBIND_ACTIONS.filter((a) => a.group === "flashcards"),
      },
    ];
    return groups.filter((g) => g.items.length > 0);
  }, [desktop]);

  function getGlobalRegistrationBadge(actionId: KeybindActionId) {
    if (!desktop || !isGlobalAction(actionId)) return null;
    const acc = keybinds[actionId];
    if (!acc) {
      return (
        <span className="text-[10px] text-ink-soft/70 dark:text-ink-dark/45">ปิดอยู่</span>
      );
    }
    const registered =
      actionId === "captureScreen"
        ? (desktop.shortcutStatuses?.captureScreen?.registered ?? desktop.shortcutRegistered)
        : (desktop.shortcutStatuses?.toggleWindow?.registered ?? false);

    return registered ? (
      <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
        พร้อมใช้งาน ✓
      </span>
    ) : (
      <span className="text-[10px] text-vermilion font-medium">
        ถูกโปรแกรมอื่นใช้งานอยู่
      </span>
    );
  }

  return (
    <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-ink dark:text-ink-dark flex items-center gap-1.5">
            <Keyboard size={15} className="text-ai-600 dark:text-ai-300 shrink-0" />
            ตั้งค่าคีย์ลัด (Keybinds)
          </p>
          <p className="text-xs text-ink-soft dark:text-ink-dark/55 mt-0.5 leading-relaxed">
            คลิกที่ปุ่มคีย์ลัดแล้วกดปุ่มคีย์บอร์ดหรือ<strong>ปุ่มเมาส์เกมมิ่ง (Mouse 3 / 4 / 5)</strong> ได้อิสระ (รองรับแป้นไทย/ญี่ปุ่น · กด{" "}
            <kbd className="px-1 py-0.5 rounded border border-line dark:border-line-dark font-mono text-[10px]">
              Esc
            </kbd>{" "}
            เพื่อยกเลิก)
          </p>
        </div>

        <button
          type="button"
          disabled={!hasAnyCustom || busyActionId !== null}
          onClick={() => void handleResetAll()}
          className="kotoba-btn focus-ring shrink-0 inline-flex items-center gap-1 text-xs text-ink-soft dark:text-ink-dark/70 hover:text-ai-700 dark:hover:text-ai-200 border border-line dark:border-line-dark rounded px-2.5 py-1.5 disabled:opacity-40"
        >
          <RotateCcw size={12} />
          รีเซ็ตทั้งหมด
        </button>
      </div>

      {/* Recording Quick-Pick Bar for Gaming Mouse Buttons */}
      {recordingId && (
        <div className="kotoba-reveal flex flex-wrap items-center justify-between gap-2 rounded-md border border-ai-300 dark:border-ai-500 bg-ai-50/60 dark:bg-ai-700/20 px-3 py-2 text-xs">
          <span className="text-ai-800 dark:text-ai-100 font-medium">
            กำลังรอรับปุ่มสำหรับ “{KEYBIND_ACTION_MAP[recordingId].label}” — กดปุ่มคีย์บอร์ด/เมาส์ หรือเลือกด่วน:
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {(["Mouse4", "Mouse5", "Mouse3"] as const).map((btn) => (
              <button
                key={btn}
                type="button"
                onClick={() => void commitKeybind(recordingId, btn)}
                className="kotoba-btn focus-ring rounded border border-ai-400 dark:border-ai-500 bg-paper dark:bg-paper-dark px-2 py-0.5 text-[11px] font-mono text-ai-700 dark:text-ai-200 hover:bg-ai-600 hover:text-white"
              >
                {formatAcceleratorForDisplay(btn)}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`kotoba-reveal flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
            feedback.kind === "success"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : feedback.kind === "warning"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                : "border-vermilion/35 bg-vermilion/10 text-vermilion"
          }`}
        >
          {feedback.kind !== "success" && <AlertTriangle size={14} className="shrink-0 mt-0.5" />}
          <span className="flex-1 leading-relaxed">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="ปิดข้อความแจ้งเตือน"
            className="opacity-70 hover:opacity-100 p-0.5"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* Keybind Groups */}
      <div className="space-y-4">
        {groupedActions.map((group) => {
          const meta = GROUP_TITLES[group.id];
          return (
            <div key={group.id} className="space-y-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft dark:text-ink-dark/60">
                  {group.id === "global" && !desktop
                    ? "คีย์ลัดจับภาพหน้าจอ (บนหน้า OCR)"
                    : meta.title}
                </p>
                <p className="text-[11px] text-ink-soft/80 dark:text-ink-dark/45">
                  {group.id === "global" && !desktop
                    ? "ใช้งานได้เมื่อเปิดหน้า Text Extractor (สำหรับคีย์ลัดข้ามแอปให้ใช้เวอร์ชัน Windows Desktop)"
                    : meta.subtitle}
                </p>
              </div>

              <div className="rounded-lg border border-line dark:border-line-dark divide-y divide-line dark:divide-line-dark overflow-hidden bg-surface/40 dark:bg-surface-dark/40">
                {group.items.map((action) => {
                  const acc = keybinds[action.id];
                  const isRec = recordingId === action.id;
                  const isBusy = busyActionId === action.id || busyActionId === "all";
                  const isDefault = acc === action.defaultAccelerator;
                  const actionConflicts = conflicts[action.id] ?? [];
                  const hasConflict = actionConflicts.length > 0;
                  const conflictLabels = actionConflicts
                    .map((cid) => KEYBIND_ACTION_MAP[cid]?.label)
                    .filter(Boolean)
                    .join(", ");

                  return (
                    <div
                      key={action.id}
                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-3 py-2.5 bg-paper dark:bg-paper-dark"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-medium text-ink dark:text-ink-dark">
                            {action.label}
                          </span>
                          {getGlobalRegistrationBadge(action.id)}
                        </div>
                        <p className="text-[11px] text-ink-soft dark:text-ink-dark/55 leading-snug mt-0.5">
                          {hasConflict ? (
                            <span className="text-vermilion font-medium">
                              คีย์ซ้ำกับ: {conflictLabels}
                            </span>
                          ) : (
                            action.description
                          )}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {/* Primary Minecraft-style keybind button */}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => (isRec ? stopRecording() : startRecording(action.id))}
                          aria-pressed={isRec}
                          title={
                            isRec
                              ? "กดปุ่มที่ต้องการบนคีย์บอร์ด หรือกด Esc เพื่อยกเลิก"
                              : "คลิกเพื่อเปลี่ยนคีย์ลัด"
                          }
                          className={`kotoba-btn focus-ring min-w-[126px] rounded-md border px-2.5 py-1.5 text-xs font-mono text-center transition-colors disabled:opacity-50 ${
                            isRec
                              ? "border-ai-600 bg-ai-600 text-white shadow-sm"
                              : hasConflict
                                ? "border-vermilion/60 bg-vermilion/10 text-vermilion font-medium"
                                : acc
                                  ? "border-line dark:border-line-dark bg-surface dark:bg-surface-dark/80 text-ink dark:text-ink-dark hover:border-ai-400"
                                  : "border-dashed border-line dark:border-line-dark text-ink-soft/70 dark:text-ink-dark/45 hover:border-ai-400"
                          }`}
                        >
                          {isRec
                            ? `> ${livePreview} <`
                            : formatAcceleratorForDisplay(acc)}
                        </button>

                        {/* Unbind button */}
                        <button
                          type="button"
                          disabled={!acc || isBusy}
                          onClick={() => void commitKeybind(action.id, "")}
                          aria-label={`ปิดคีย์ลัด ${action.label}`}
                          title="ปิดคีย์ลัด (Unbind)"
                          className="kotoba-btn focus-ring p-1.5 rounded border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:text-vermilion hover:border-vermilion/40 disabled:opacity-30"
                        >
                          <X size={13} />
                        </button>

                        {/* Reset single action button */}
                        <button
                          type="button"
                          disabled={isDefault || isBusy}
                          onClick={() => void commitKeybind(action.id, action.defaultAccelerator)}
                          aria-label={`รีเซ็ตคีย์ลัด ${action.label}`}
                          title={`คืนค่าเริ่มต้น (${formatAcceleratorForDisplay(action.defaultAccelerator)})`}
                          className="kotoba-btn focus-ring p-1.5 rounded border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:text-ai-600 dark:hover:text-ai-300 hover:border-ai-400 disabled:opacity-30"
                        >
                          <RotateCcw size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
