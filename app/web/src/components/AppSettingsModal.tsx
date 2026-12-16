"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Gauge,
  Info,
  Loader2,
  Moon,
  Palette,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { useOptionalProjects } from "@/components/ProjectsProvider";
import {
  CONCURRENCY_PRESETS,
  DEFAULT_EVAL_CONCURRENCY,
  MAX_EVAL_CONCURRENCY,
  MIN_EVAL_CONCURRENCY,
  normalizeAppSettings,
  parseConcurrencyInput,
} from "@/lib/appSettings";
import { apiUrl } from "@/lib/basePath";
import {
  applyThemeToDocument,
  readStoredThemePreference,
  resolveThemePreference,
  writeStoredThemePreference,
  type ThemePreference,
} from "@/lib/theme";

export type AppSettingsTab = "appearance" | "eval";

interface AppSettingsModalProps {
  open: boolean;
  initialTab?: AppSettingsTab;
  onClose: () => void;
}

export function AppSettingsModal({
  open,
  initialTab = "appearance",
  onClose,
}: AppSettingsModalProps) {
  const projectsCtx = useOptionalProjects();
  const [activeTab, setActiveTab] = useState<AppSettingsTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [draftTheme, setDraftTheme] = useState<ThemePreference>("light");
  const [draftConcurrencyInput, setDraftConcurrencyInput] = useState<string>(
    String(DEFAULT_EVAL_CONCURRENCY)
  );

  const ctxLoading = projectsCtx?.appSettingsLoading ?? false;
  const ctxTheme = projectsCtx?.themePreference;
  const ctxConcurrency = projectsCtx?.evalConcurrency;

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setError(null);

    if (projectsCtx) {
      if (ctxLoading) {
        setLoading(true);
        return;
      }
      setLoading(false);
      setDraftTheme(ctxTheme ?? "light");
      setDraftConcurrencyInput(
        String(ctxConcurrency ?? DEFAULT_EVAL_CONCURRENCY)
      );
      return;
    }

    let active = true;
    setLoading(true);
    setDraftTheme(readStoredThemePreference());
    fetch(apiUrl("/api/settings"))
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load settings (${res.status})`);
        }
        return normalizeAppSettings(await res.json());
      })
      .then((s) => {
        if (!active) return;
        setDraftTheme(s.theme);
        setDraftConcurrencyInput(String(s.eval_concurrency));
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, initialTab, projectsCtx, ctxLoading, ctxTheme, ctxConcurrency]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const parsedConcurrency = parseConcurrencyInput(draftConcurrencyInput);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedConcurrency.valid || parsedConcurrency.value === null) {
      setActiveTab("eval");
      setError(
        parsedConcurrency.error ||
          `Concurrency must be between ${MIN_EVAL_CONCURRENCY} and ${MAX_EVAL_CONCURRENCY}.`
      );
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const payload = {
        eval_concurrency: parsedConcurrency.value,
        theme: draftTheme,
      };
      if (projectsCtx) {
        await projectsCtx.saveAppSettings(payload);
      } else {
        const res = await fetch(apiUrl("/api/settings"), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            typeof data?.detail === "string"
              ? data.detail
              : `Failed to save settings (${res.status})`
          );
        }
        const saved = normalizeAppSettings(data);
        writeStoredThemePreference(saved.theme);
        applyThemeToDocument(resolveThemePreference(saved.theme));
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const tabs: Array<{
    id: AppSettingsTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "appearance",
      label: "Appearance",
      icon: <Palette className="size-4 shrink-0" aria-hidden="true" />,
    },
    {
      id: "eval",
      label: "Eval Runner",
      icon: <Gauge className="size-4 shrink-0" aria-hidden="true" />,
    },
  ];

  return (
    <div
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) {
          onClose();
        }
      }}
      className="modal-backdrop"
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-settings-modal-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="flex h-[min(86vh,580px)] max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-bea-border bg-bea-card text-bea-text-primary shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-bea-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-bea-border bg-bea-surface-subtle text-solar-red">
              <Settings className="size-4 shrink-0" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3
                id="app-settings-modal-title"
                className="truncate text-base font-bold text-bea-text-strong"
              >
                App Settings
              </h3>
              <p className="text-xs text-bea-text-secondary">
                Global preferences shared across all projects, test sets, and environments.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close app settings"
            title="Close app settings"
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-bea-border bg-bea-card text-bea-text-secondary transition hover:bg-bea-surface-subtle hover:text-bea-text-strong disabled:opacity-50"
          >
            <X className="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div className="border-b border-bea-border px-5 py-3">
            <div className="alert alert-danger items-start gap-3 py-2 text-xs">
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label="Dismiss error"
                title="Dismiss error"
                className="btn btn-sm btn-icon btn-ghost shrink-0"
              >
                <X className="size-3.5 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Mobile Tabs */}
        <div className="flex gap-1 border-b border-bea-border bg-bea-surface-subtle/60 px-4 py-2 sm:hidden">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                activeTab === tab.id
                  ? "bg-bea-card text-bea-text-strong shadow-2xs ring-1 ring-bea-border"
                  : "text-bea-text-secondary hover:text-bea-text-strong"
              }`}
            >
              {tab.icon}
              <span className="truncate">{tab.label}</span>
            </button>
          ))}
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center p-10 text-xs text-bea-text-secondary">
            <Loader2
              className="mr-2 size-4 shrink-0 animate-spin text-solar-red"
              aria-hidden="true"
            />
            <span>Loading settings...</span>
          </div>
        ) : (
          <>
            {/* Body: Left Sidebar + Right Content */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Desktop Left Nav */}
              <nav
                aria-label="App settings sections"
                className="hidden w-52 shrink-0 flex-col gap-1 border-r border-bea-border bg-bea-surface-subtle/50 p-3 sm:flex"
              >
                {tabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition ${
                      activeTab === tab.id
                        ? "bg-bea-card font-semibold text-bea-text-strong shadow-2xs ring-1 ring-bea-border"
                        : "text-bea-text-secondary hover:bg-bea-card/60 hover:text-bea-text-strong"
                    }`}
                  >
                    {tab.icon}
                    <span className="flex-1 truncate">{tab.label}</span>
                  </button>
                ))}
              </nav>

              {/* Right Content Panel */}
              <div className="min-h-0 flex-1 overflow-y-auto p-5">
                {activeTab === "appearance" && (
                  <div className="space-y-6">
                    <section aria-labelledby="app-setting-theme-heading">
                      <div className="mb-2">
                        <h4
                          id="app-setting-theme-heading"
                          className="text-sm font-semibold text-bea-text-strong"
                        >
                          Theme
                        </h4>
                        <p className="text-xs text-bea-text-secondary">
                          Choose light or dark color scheme for the workbench.
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        {(["light", "dark"] as ThemePreference[]).map((t) => {
                          const active = draftTheme === t;
                          return (
                            <button
                              key={t}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setDraftTheme(t)}
                              className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition ${
                                active
                                  ? "border-solar-red bg-solar-red/10 text-solar-red"
                                  : "border-bea-border bg-bea-surface-subtle/40 text-bea-text-strong hover:bg-bea-surface-subtle"
                              }`}
                            >
                              {t === "light" ? (
                                <Sun
                                  className="size-4 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Moon
                                  className="size-4 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="capitalize">{t}</span>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  </div>
                )}

                {activeTab === "eval" && (
                  <div className="space-y-5">
                    <section>
                      <h4 className="text-sm font-semibold text-bea-text-strong">
                        Default Eval Concurrency
                      </h4>
                      <p className="mt-0.5 text-xs text-bea-text-secondary">
                        Maximum number of parallel case/iteration workers per Eval run across all projects and test sets.
                      </p>

                      <div className="mt-4 space-y-4">
                        <div className="flex flex-wrap items-end gap-3">
                          <div>
                            <label
                              htmlFor="app-settings-concurrency"
                              className="mb-1 block text-xs font-semibold text-bea-text-strong"
                            >
                              Parallel Workers ({MIN_EVAL_CONCURRENCY}–
                              {MAX_EVAL_CONCURRENCY})
                            </label>
                            <input
                              id="app-settings-concurrency"
                              type="number"
                              inputMode="numeric"
                              min={MIN_EVAL_CONCURRENCY}
                              max={MAX_EVAL_CONCURRENCY}
                              step={1}
                              value={draftConcurrencyInput}
                              onChange={(e) => {
                                setDraftConcurrencyInput(e.target.value);
                                if (error) setError(null);
                              }}
                              className="input input-sm w-36 font-mono tabular-nums"
                            />
                          </div>

                          <div>
                            <span className="mb-1 block text-xs font-semibold text-bea-text-secondary">
                              Quick Presets
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {CONCURRENCY_PRESETS.map((preset) => {
                                const isActive =
                                  parsedConcurrency.valid &&
                                  parsedConcurrency.value === preset;
                                return (
                                  <button
                                    key={preset}
                                    type="button"
                                    onClick={() => {
                                      setDraftConcurrencyInput(String(preset));
                                      if (error) setError(null);
                                    }}
                                    className={`btn btn-sm font-mono tabular-nums ${
                                      isActive
                                        ? "border-solar-red bg-bea-surface-subtle text-bea-text-strong ring-1 ring-solar-red/30"
                                        : "btn-secondary"
                                    }`}
                                  >
                                    <span>{preset}</span>
                                    {preset === DEFAULT_EVAL_CONCURRENCY && (
                                      <span className="font-sans text-[10px] text-bea-text-secondary">
                                        Default
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        {!parsedConcurrency.valid && parsedConcurrency.error && (
                          <p className="text-xs font-medium text-bea-burgundy">
                            {parsedConcurrency.error}
                          </p>
                        )}

                        <div className="flex items-start gap-2.5 rounded-xl border border-bea-border bg-bea-surface-subtle/60 p-3 text-xs text-bea-text-secondary">
                          <Info
                            className="mt-0.5 size-4 shrink-0 text-solar-red"
                            aria-hidden="true"
                          />
                          <div className="space-y-1">
                            <p>
                              Applies to all newly started Eval runs (including{" "}
                              <span className="font-semibold text-bea-text-strong">
                                Rerun All
                              </span>
                              , multi-run stability batches, and AI Assistant checks). Running batches keep their existing concurrency.
                            </p>
                            <p>
                              Runs triggered simultaneously across separate environments (such as DEV and UAT) execute in separate worker pools and share your target endpoint and Vertex AI quota.
                            </p>
                          </div>
                        </div>
                      </div>
                    </section>
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-bea-border px-5 py-3.5">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="btn btn-secondary"
              >
                <X
                  className="size-4 shrink-0 text-bea-text-secondary"
                  aria-hidden="true"
                />
                <span>Cancel</span>
              </button>
              <button
                type="submit"
                disabled={saving || !parsedConcurrency.valid}
                className="btn btn-solar"
              >
                {saving ? (
                  <Loader2
                    className="size-4 shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Check className="size-4 shrink-0" aria-hidden="true" />
                )}
                <span>{saving ? "Saving..." : "Save Settings"}</span>
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
