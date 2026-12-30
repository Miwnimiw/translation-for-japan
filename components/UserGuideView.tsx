"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ExternalLink,
  Info,
  Lightbulb,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { dispatchOpenOnboarding } from "@/lib/onboarding";
import {
  SETTINGS_CATEGORY_MAP,
  type SettingsCategoryId,
} from "@/lib/settings-categories";
import {
  GUIDE_TABS,
  USER_GUIDE_CONTENT,
  isSafeGuideExternalUrl,
  openGuideExternalUrl,
  type GuideCallout,
  type GuideCategoryAction,
  type GuideErrorEntry,
  type GuideExternalLink,
  type GuideTabId,
} from "@/lib/user-guide-content";

interface UserGuideViewProps {
  mode?: "page" | "popup";
  onNavigateCategory: (categoryId: SettingsCategoryId) => void;
}

type ErrorGroupFilter = "all" | GuideErrorEntry["group"];

const ERROR_GROUP_LABELS: Record<ErrorGroupFilter, string> = {
  all: "ทั้งหมด",
  gemini: "Gemini API",
  "cloud-ai": "Cloud AI",
  "local-ai": "Local AI",
  client: "ออฟไลน์",
};

const ERROR_GROUP_BADGE_CLASSES: Record<GuideErrorEntry["group"], string> = {
  gemini: "border-ai-300/70 bg-ai-50/70 text-ai-700 dark:border-ai-600/70 dark:bg-ai-700/20 dark:text-ai-200",
  "cloud-ai":
    "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  "local-ai":
    "border-teal-500/35 bg-teal-500/10 text-teal-700 dark:text-teal-300",
  client:
    "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
};

function renderCallout(callout: GuideCallout) {
  const toneClasses =
    callout.tone === "warning"
      ? "border-amber-500/40 bg-amber-500/10 text-ink dark:text-ink-dark"
      : callout.tone === "tip"
        ? "border-ai-200 dark:border-ai-700/60 bg-ai-50/60 dark:bg-ai-700/15 text-ink dark:text-ink-dark"
        : "border-line dark:border-line-dark bg-surface dark:bg-surface-dark/70 text-ink dark:text-ink-dark";

  const Icon =
    callout.tone === "warning"
      ? AlertTriangle
      : callout.tone === "tip"
        ? Lightbulb
        : Info;

  const iconClass =
    callout.tone === "warning"
      ? "text-amber-600 dark:text-amber-400"
      : callout.tone === "tip"
        ? "text-ai-600 dark:text-ai-300"
        : "text-ink-soft dark:text-ink-dark/60";

  return (
    <div
      key={callout.key}
      className={`rounded-lg border px-3.5 py-3 text-xs leading-relaxed space-y-1.5 ${toneClasses}`}
    >
      <div className="flex items-start gap-2 font-semibold">
        <Icon size={14} className={`shrink-0 mt-0.5 ${iconClass}`} />
        <span>{callout.title}</span>
      </div>
      <p className="text-ink/90 dark:text-ink-dark/85 whitespace-pre-line pl-5">
        {callout.body}
      </p>
    </div>
  );
}

function GuideActionButton({
  action,
  onNavigateCategory,
}: {
  action: GuideCategoryAction;
  onNavigateCategory: (categoryId: SettingsCategoryId) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onNavigateCategory(action.targetCategory)}
      className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded-md px-2.5 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20"
    >
      <span>{action.label}</span>
      <ArrowRight size={13} className="shrink-0" />
    </button>
  );
}

function GuideExternalAnchor({ link }: { link: GuideExternalLink }) {
  if (!isSafeGuideExternalUrl(link.url)) return null;

  return (
    <div className="space-y-1">
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          const api = typeof window !== "undefined" ? window.electronAPI : undefined;
          if (openGuideExternalUrl(link.url, api)) {
            e.preventDefault();
          }
        }}
        className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 border border-line dark:border-line-dark bg-surface dark:bg-surface-dark/70 hover:border-ai-400 dark:hover:border-ai-500 rounded-md px-2.5 py-1.5"
      >
        <span>{link.label}</span>
        <ExternalLink size={12} className="shrink-0 opacity-80" />
      </a>
      {link.note && (
        <p className="text-[11px] text-ink-soft dark:text-ink-dark/50 leading-snug">
          {link.note}
        </p>
      )}
    </div>
  );
}

export default function UserGuideView({
  mode = "page",
  onNavigateCategory,
}: UserGuideViewProps) {
  const [activeTab, setActiveTab] = useState<GuideTabId>("quick-start");
  const [errorFilter, setErrorFilter] = useState<ErrorGroupFilter>("all");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const toggleAccordion = useCallback((key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      let nextIndex: number | null = null;
      if (e.key === "ArrowRight") {
        nextIndex = (index + 1) % GUIDE_TABS.length;
      } else if (e.key === "ArrowLeft") {
        nextIndex = (index - 1 + GUIDE_TABS.length) % GUIDE_TABS.length;
      } else if (e.key === "Home") {
        nextIndex = 0;
      } else if (e.key === "End") {
        nextIndex = GUIDE_TABS.length - 1;
      }
      if (nextIndex !== null) {
        e.preventDefault();
        const nextTab = GUIDE_TABS[nextIndex];
        setActiveTab(nextTab.id);
        tabRefs.current[nextIndex]?.focus();
      }
    },
    []
  );

  const filteredErrors = useMemo(() => {
    if (errorFilter === "all") return USER_GUIDE_CONTENT.quotaErrors.errors;
    return USER_GUIDE_CONTENT.quotaErrors.errors.filter((err) => err.group === errorFilter);
  }, [errorFilter]);

  const activeTabMeta = useMemo(
    () => GUIDE_TABS.find((t) => t.id === activeTab) ?? GUIDE_TABS[0],
    [activeTab]
  );

  const cardPadding = mode === "popup" ? "p-3.5" : "p-4";

  return (
    <div className="kotoba-reveal space-y-4">
      {/* Scrollable Tab Bar */}
      <div className="space-y-1.5">
        <div
          role="tablist"
          aria-label="หมวดคู่มือการใช้งาน Kotoba"
          className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-0.5 px-0.5"
        >
          {GUIDE_TABS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.key}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`guide-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`guide-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`kotoba-btn focus-ring shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  selected
                    ? "border-ai-600 bg-ai-600 text-white"
                    : "border-line dark:border-line-dark bg-paper dark:bg-paper-dark text-ink-soft dark:text-ink-dark/70 hover:text-ink dark:hover:text-ink-dark hover:bg-surface dark:hover:bg-surface-dark"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-ink-soft dark:text-ink-dark/55">
            {activeTabMeta.description}
          </p>
          <button
            type="button"
            onClick={() => dispatchOpenOnboarding("tutorial")}
            className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md border border-ai-300 dark:border-ai-600 px-2.5 py-1 text-[11px] font-medium text-ai-700 dark:text-ai-200 hover:bg-ai-50 dark:hover:bg-ai-700/20 shrink-0"
          >
            <Sparkles size={12} />
            เปิด Tutorial แนะนำใช้งานอีกครั้ง
          </button>
        </div>
      </div>

      {/* Tab 1: Quick Start */}
      {activeTab === "quick-start" && (
        <div
          id="guide-panel-quick-start"
          role="tabpanel"
          aria-labelledby="guide-tab-quick-start"
          className="kotoba-reveal space-y-3"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
              {USER_GUIDE_CONTENT.quickStart.heading}
            </h3>
            <p className="text-xs text-ink-soft dark:text-ink-dark/65 leading-relaxed">
              {USER_GUIDE_CONTENT.quickStart.intro}
            </p>
          </div>

          <ol className="space-y-2.5">
            {USER_GUIDE_CONTENT.quickStart.steps.map((step) => (
              <li
                key={step.key}
                className={`rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark ${cardPadding} space-y-2`}
              >
                <p className="text-xs font-semibold text-ink dark:text-ink-dark">{step.title}</p>
                <p className="text-xs text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                  {step.body}
                </p>
                {step.tip && (
                  <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark rounded px-2.5 py-1.5 leading-relaxed">
                    {step.tip}
                  </p>
                )}
                {(step.action || step.externalLink) && (
                  <div className="flex flex-wrap items-start gap-2 pt-0.5">
                    {step.action && (
                      <GuideActionButton
                        action={step.action}
                        onNavigateCategory={onNavigateCategory}
                      />
                    )}
                    {step.externalLink && <GuideExternalAnchor link={step.externalLink} />}
                  </div>
                )}
              </li>
            ))}
          </ol>

          {renderCallout(USER_GUIDE_CONTENT.quickStart.callout)}
        </div>
      )}

      {/* Tab 2: Gemini API Key */}
      {activeTab === "api-key" && (
        <div
          id="guide-panel-api-key"
          role="tabpanel"
          aria-labelledby="guide-tab-api-key"
          className="kotoba-reveal space-y-3"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
              {USER_GUIDE_CONTENT.apiKey.heading}
            </h3>
            <p className="text-xs text-ink-soft dark:text-ink-dark/65 leading-relaxed">
              {USER_GUIDE_CONTENT.apiKey.intro}
            </p>
          </div>

          <ol className="space-y-2.5">
            {USER_GUIDE_CONTENT.apiKey.steps.map((step) => (
              <li
                key={step.key}
                className={`rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark ${cardPadding} space-y-2`}
              >
                <p className="text-xs font-semibold text-ink dark:text-ink-dark">{step.title}</p>
                <p className="text-xs text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                  {step.body}
                </p>
                {step.tip && (
                  <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark rounded px-2.5 py-1.5 leading-relaxed">
                    {step.tip}
                  </p>
                )}
                {(step.action || step.externalLink) && (
                  <div className="flex flex-wrap items-start gap-2 pt-0.5">
                    {step.action && (
                      <GuideActionButton
                        action={step.action}
                        onNavigateCategory={onNavigateCategory}
                      />
                    )}
                    {step.externalLink && <GuideExternalAnchor link={step.externalLink} />}
                  </div>
                )}
              </li>
            ))}
          </ol>

          <div className="space-y-2">
            {USER_GUIDE_CONTENT.apiKey.desktopVsWeb.map(renderCallout)}
            {USER_GUIDE_CONTENT.apiKey.safetyNotes.map(renderCallout)}
          </div>

          <div className="space-y-2 pt-1">
            {USER_GUIDE_CONTENT.apiKey.links.map((link) => (
              <GuideExternalAnchor key={link.key} link={link} />
            ))}
          </div>
        </div>
      )}

      {/* Tab 3: Local Cloud & Zero-Token Mode */}
      {activeTab === "zero-token" && (
        <div
          id="guide-panel-zero-token"
          role="tabpanel"
          aria-labelledby="guide-tab-zero-token"
          className="kotoba-reveal space-y-3.5"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
              {USER_GUIDE_CONTENT.zeroToken.heading}
            </h3>
            <p className="text-xs text-ink-soft dark:text-ink-dark/65 leading-relaxed">
              {USER_GUIDE_CONTENT.zeroToken.intro}
            </p>
          </div>

          {renderCallout(USER_GUIDE_CONTENT.zeroToken.analogyCallout)}

          {/* Lookup resolution order */}
          <div
            className={`rounded-lg border border-line dark:border-line-dark bg-surface dark:bg-surface-dark/70 ${cardPadding} space-y-1.5`}
          >
            <p className="text-xs font-semibold text-ink dark:text-ink-dark">
              ลำดับการค้นหาคำแปลของ Kotoba
            </p>
            <ul className="space-y-1 text-xs text-ink/85 dark:text-ink-dark/80 leading-relaxed">
              {USER_GUIDE_CONTENT.zeroToken.lookupOrder.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </div>

          {/* 3 Local Cloud Systems */}
          <div className="space-y-2.5">
            {USER_GUIDE_CONTENT.zeroToken.layers.map((layer) => (
              <div
                key={layer.key}
                className={`rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark ${cardPadding} space-y-2`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-ink dark:text-ink-dark">
                    {layer.name}
                  </h4>
                  <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60">
                    {layer.order}
                  </span>
                </div>
                <p className="text-xs text-ink-soft dark:text-ink-dark/70 leading-relaxed">
                  {layer.analogy}
                </p>
                <div className="grid grid-cols-1 gap-1.5 text-[11px] bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark rounded p-2.5">
                  <p className="text-ink dark:text-ink-dark">
                    <span className="font-semibold">เมื่อไหร่ถึงทำงาน:</span> {layer.whenUsed}
                  </p>
                  <p className="text-ink dark:text-ink-dark">
                    <span className="font-semibold">การใช้โควตา Gemini:</span>{" "}
                    {layer.usesGeminiTokens}
                  </p>
                  <p className="text-ink dark:text-ink-dark">
                    <span className="font-semibold">สเปกเครื่อง:</span> {layer.hardwareNote}
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold text-ink dark:text-ink-dark">
                    วิธีควบคุม / ตั้งค่า
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-[11px] text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                    {layer.controls.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold text-ink-soft dark:text-ink-dark/65">
                    ข้อจำกัด
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-[11px] text-ink-soft dark:text-ink-dark/65 leading-relaxed">
                    {layer.limitations.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ))}
          </div>

          {/* Token usage summary table */}
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-ink dark:text-ink-dark">
              สรุป: ฟีเจอร์ไหนใช้ Token และใช้งานออฟไลน์ได้แค่ไหน?
            </p>
            <div className="overflow-x-auto rounded-lg border border-line dark:border-line-dark">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="bg-surface dark:bg-surface-dark/80 text-ink-soft dark:text-ink-dark/70">
                  <tr>
                    <th className="px-2.5 py-2 font-semibold border-b border-line dark:border-line-dark">
                      ฟีเจอร์
                    </th>
                    <th className="px-2.5 py-2 font-semibold border-b border-line dark:border-line-dark">
                      ใช้ API Key?
                    </th>
                    <th className="px-2.5 py-2 font-semibold border-b border-line dark:border-line-dark">
                      ใช้ Token?
                    </th>
                    <th className="px-2.5 py-2 font-semibold border-b border-line dark:border-line-dark">
                      ออฟไลน์
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line dark:divide-line-dark bg-paper dark:bg-paper-dark">
                  {USER_GUIDE_CONTENT.zeroToken.matrix.map((row) => (
                    <tr key={row.key}>
                      <td className="px-2.5 py-2 font-medium text-ink dark:text-ink-dark">
                        {row.feature}
                      </td>
                      <td className="px-2.5 py-2 text-ink/80 dark:text-ink-dark/75">
                        {row.needsKey}
                      </td>
                      <td className="px-2.5 py-2 text-ink/80 dark:text-ink-dark/75">
                        {row.usesTokens}
                      </td>
                      <td className="px-2.5 py-2 text-ink/80 dark:text-ink-dark/75">
                        {row.offlineSupport}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {renderCallout(USER_GUIDE_CONTENT.zeroToken.honestLimits)}

          <div className="flex flex-wrap gap-2">
            {USER_GUIDE_CONTENT.zeroToken.actions.map((action) => (
              <GuideActionButton
                key={action.key}
                action={action}
                onNavigateCategory={onNavigateCategory}
              />
            ))}
          </div>

          <div className="space-y-2 pt-1">
            {USER_GUIDE_CONTENT.zeroToken.links.map((link) => (
              <GuideExternalAnchor key={link.key} link={link} />
            ))}
          </div>
        </div>
      )}

      {/* Tab 4: Quota & Error Messages */}
      {activeTab === "quota-errors" && (
        <div
          id="guide-panel-quota-errors"
          role="tabpanel"
          aria-labelledby="guide-tab-quota-errors"
          className="kotoba-reveal space-y-3"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
              {USER_GUIDE_CONTENT.quotaErrors.heading}
            </h3>
            <p className="text-xs text-ink-soft dark:text-ink-dark/65 leading-relaxed">
              {USER_GUIDE_CONTENT.quotaErrors.intro}
            </p>
          </div>

          <div className="space-y-2">
            {USER_GUIDE_CONTENT.quotaErrors.concepts.map(renderCallout)}
            {renderCallout(USER_GUIDE_CONTENT.quotaErrors.desktopEnvHint)}
          </div>

          {/* Error Group Filter */}
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs font-semibold text-ink dark:text-ink-dark flex items-center gap-1.5">
                <ShieldAlert size={14} className="text-ai-600 dark:text-ai-300" />
                ตารางข้อความ Error ({filteredErrors.length} รายการ)
              </p>
              <div className="flex flex-wrap gap-1">
                {(["all", "gemini", "cloud-ai", "local-ai", "client"] as const).map((group) => {
                  const active = errorFilter === group;
                  return (
                    <button
                      key={group}
                      type="button"
                      onClick={() => setErrorFilter(group)}
                      className={`kotoba-btn focus-ring rounded px-2 py-0.5 text-[11px] border transition-colors ${
                        active
                          ? "border-ai-600 bg-ai-600 text-white font-medium"
                          : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/65 hover:bg-surface dark:hover:bg-surface-dark"
                      }`}
                    >
                      {ERROR_GROUP_LABELS[group]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark divide-y divide-line dark:divide-line-dark overflow-hidden">
              {filteredErrors.map((err) => {
                const isOpen = Boolean(expandedKeys[err.key]);
                return (
                  <div key={err.key}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={`accordion-${err.key}`}
                      onClick={() => toggleAccordion(err.key)}
                      className="kotoba-btn focus-ring w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-surface/80 dark:hover:bg-surface-dark/70 transition-colors"
                    >
                      <span className="min-w-0 flex-1 flex items-center gap-2">
                        <span
                          className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded border ${ERROR_GROUP_BADGE_CLASSES[err.group]}`}
                        >
                          {ERROR_GROUP_LABELS[err.group]}
                        </span>
                        <span className="text-xs font-medium text-ink dark:text-ink-dark truncate">
                          {err.cause}
                        </span>
                      </span>
                      <ChevronDown
                        size={15}
                        className={`shrink-0 text-ink-soft dark:text-ink-dark/50 transition-transform ${
                          isOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <div
                        id={`accordion-${err.key}`}
                        className="px-3.5 pb-3 pt-1 text-xs space-y-2 bg-surface/50 dark:bg-surface-dark/40"
                      >
                        <div className="rounded border border-line/80 dark:border-line-dark bg-paper dark:bg-paper-dark px-2.5 py-2">
                          <p className="text-[10px] uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-0.5">
                            ข้อความที่แอปแสดง
                          </p>
                          <p className="text-[11px] font-mono text-vermilion break-words leading-relaxed">
                            {err.exactMessage}
                          </p>
                        </div>
                        <p className="text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                          <span className="font-semibold text-ink dark:text-ink-dark">ความหมาย:</span>{" "}
                          {err.meaning}
                        </p>
                        <p className="text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                          <span className="font-semibold text-ink dark:text-ink-dark">วิธีแก้:</span>{" "}
                          {err.action}
                        </p>
                        {err.targetCategory && (
                          <div className="pt-0.5">
                            <GuideActionButton
                              action={{
                                key: `${err.key}.jump`,
                                label: `ไปที่ ${SETTINGS_CATEGORY_MAP[err.targetCategory].label}`,
                                targetCategory: err.targetCategory,
                              }}
                              onNavigateCategory={onNavigateCategory}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 pt-1">
            {USER_GUIDE_CONTENT.quotaErrors.links.map((link) => (
              <GuideExternalAnchor key={link.key} link={link} />
            ))}
          </div>
        </div>
      )}

      {/* Tab 5: Per-Feature Guides */}
      {activeTab === "features" && (
        <div
          id="guide-panel-features"
          role="tabpanel"
          aria-labelledby="guide-tab-features"
          className="kotoba-reveal space-y-3"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
              {USER_GUIDE_CONTENT.features.heading}
            </h3>
            <p className="text-xs text-ink-soft dark:text-ink-dark/65 leading-relaxed">
              {USER_GUIDE_CONTENT.features.intro}
            </p>
          </div>

          <div className="space-y-2.5">
            {USER_GUIDE_CONTENT.features.items.map((item) => (
              <div
                key={item.key}
                className={`rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark ${cardPadding} space-y-2`}
              >
                <div>
                  <h4 className="text-xs font-semibold text-ink dark:text-ink-dark">
                    {item.title}
                  </h4>
                  <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 mt-0.5">
                    {item.subtitle}
                  </p>
                </div>
                <ul className="list-disc pl-4 space-y-1 text-xs text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                  {item.bullets.map((bullet, idx) => (
                    <li key={idx}>{bullet}</li>
                  ))}
                </ul>
                <p className="text-[11px] text-ai-700 dark:text-ai-200 bg-ai-50/60 dark:bg-ai-700/15 border border-ai-200/80 dark:border-ai-700/50 rounded px-2.5 py-1.5">
                  {item.offlineNote}
                </p>
                {item.action && (
                  <div className="pt-0.5">
                    <GuideActionButton
                      action={item.action}
                      onNavigateCategory={onNavigateCategory}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 6: Troubleshooting & FAQ */}
      {activeTab === "troubleshoot-faq" && (
        <div
          id="guide-panel-troubleshoot-faq"
          role="tabpanel"
          aria-labelledby="guide-tab-troubleshoot-faq"
          className="kotoba-reveal space-y-4"
        >
          {/* Troubleshooting Accordions */}
          <div className="space-y-2">
            <div>
              <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
                {USER_GUIDE_CONTENT.troubleshootFaq.troubleshootHeading}
              </h3>
              <p className="text-xs text-ink-soft dark:text-ink-dark/65 mt-0.5">
                {USER_GUIDE_CONTENT.troubleshootFaq.troubleshootIntro}
              </p>
            </div>
            <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark divide-y divide-line dark:divide-line-dark overflow-hidden">
              {USER_GUIDE_CONTENT.troubleshootFaq.troubleshootItems.map((item) => {
                const isOpen = Boolean(expandedKeys[item.key]);
                return (
                  <div key={item.key}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={`accordion-${item.key}`}
                      onClick={() => toggleAccordion(item.key)}
                      className="kotoba-btn focus-ring w-full flex items-center justify-between gap-2 px-3.5 py-3 text-left hover:bg-surface/80 dark:hover:bg-surface-dark/70 transition-colors"
                    >
                      <span className="text-xs font-medium text-ink dark:text-ink-dark leading-snug">
                        {item.symptom}
                      </span>
                      <ChevronDown
                        size={15}
                        className={`shrink-0 text-ink-soft dark:text-ink-dark/50 transition-transform ${
                          isOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <div
                        id={`accordion-${item.key}`}
                        className="px-3.5 pb-3 pt-1 text-xs space-y-2 bg-surface/50 dark:bg-surface-dark/40"
                      >
                        <div className="space-y-1">
                          <p className="text-[11px] font-semibold text-ink-soft dark:text-ink-dark/70">
                            สาเหตุที่พบบ่อย
                          </p>
                          <ul className="list-disc pl-4 space-y-0.5 text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                            {item.causes.map((cause, idx) => (
                              <li key={idx}>{cause}</li>
                            ))}
                          </ul>
                        </div>
                        <div className="space-y-1">
                          <p className="text-[11px] font-semibold text-ink dark:text-ink-dark">
                            วิธีแก้ไข
                          </p>
                          <ul className="list-disc pl-4 space-y-0.5 text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                            {item.fixes.map((fix, idx) => (
                              <li key={idx}>{fix}</li>
                            ))}
                          </ul>
                        </div>
                        {item.action && (
                          <div className="pt-0.5">
                            <GuideActionButton
                              action={item.action}
                              onNavigateCategory={onNavigateCategory}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* FAQ Accordions */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-ink dark:text-ink-dark">
              {USER_GUIDE_CONTENT.troubleshootFaq.faqHeading}
            </h3>
            <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark divide-y divide-line dark:divide-line-dark overflow-hidden">
              {USER_GUIDE_CONTENT.troubleshootFaq.faqItems.map((faq) => {
                const isOpen = Boolean(expandedKeys[faq.key]);
                return (
                  <div key={faq.key}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={`accordion-${faq.key}`}
                      onClick={() => toggleAccordion(faq.key)}
                      className="kotoba-btn focus-ring w-full flex items-center justify-between gap-2 px-3.5 py-3 text-left hover:bg-surface/80 dark:hover:bg-surface-dark/70 transition-colors"
                    >
                      <span className="text-xs font-medium text-ink dark:text-ink-dark leading-snug">
                        {faq.question}
                      </span>
                      <ChevronDown
                        size={15}
                        className={`shrink-0 text-ink-soft dark:text-ink-dark/50 transition-transform ${
                          isOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <div
                        id={`accordion-${faq.key}`}
                        className="px-3.5 pb-3 pt-1 text-xs space-y-2 bg-surface/50 dark:bg-surface-dark/40"
                      >
                        <p className="text-ink/85 dark:text-ink-dark/80 leading-relaxed">
                          {faq.answer}
                        </p>
                        {faq.action && (
                          <div className="pt-0.5">
                            <GuideActionButton
                              action={faq.action}
                              onNavigateCategory={onNavigateCategory}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
