"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Loader2,
  Scale,
  Settings2,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { DEFAULT_MODEL_OPTIONS } from "@ag-workbench/constants";
import type { ModelOption } from "@ag-workbench/types";
import { apiUrl } from "@/lib/basePath";
import {
  DEFAULT_JUDGE_MODEL_ID,
  resolveJudgeModelOptions,
} from "@/lib/judgeModels";
import type { EnvName, EvalSuiteFull } from "@/lib/types";

export type SuiteModalTab = "general" | "judge";

const LEGACY_REMOVED_CONFIG_KEYS = [
  "endpoint",
  "source_target",
  "display_name",
  "auth",
  "request",
  "response",
  "capture_session_state",
  "download_artifacts",
  "concurrency",
] as const;

interface SuiteModalProps {
  open: boolean;
  mode: "create" | "edit";
  projectId: string;
  env: EnvName;
  suiteId?: string | null;
  availableModels?: ModelOption[];
  onClose: () => void;
  onSaved: (suiteId: string) => void;
  onDeleted?: (suiteId: string) => void;
}

export function SuiteModal({
  open,
  mode,
  projectId,
  env,
  suiteId,
  availableModels = DEFAULT_MODEL_OPTIONS,
  onClose,
  onSaved,
  onDeleted,
}: SuiteModalProps) {
  const [activeTab, setActiveTab] = useState<SuiteModalTab>("general");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [judgeModel, setJudgeModel] = useState(DEFAULT_JUDGE_MODEL_ID);
  const [judgeProjectId, setJudgeProjectId] = useState("");
  const [judgeLocation, setJudgeLocation] = useState("global");
  const [rubricMd, setRubricMd] = useState("");
  const [extraConfig, setExtraConfig] = useState<Record<string, unknown>>({});

  const judgeModelOptions = useMemo(
    () => resolveJudgeModelOptions(availableModels, judgeModel),
    [availableModels, judgeModel]
  );

  useEffect(() => {
    if (!open) return;
    setActiveTab("general");
    setError(null);
    setConfirmDelete(false);

    const applyJudgeConfig = (cfg: Record<string, unknown>) => {
      const judgeCfg = (cfg.judge || {}) as Record<string, unknown>;
      setJudgeModel(String(judgeCfg.model || DEFAULT_JUDGE_MODEL_ID));
      setJudgeProjectId(String(judgeCfg.project_id || ""));
      setJudgeLocation(String(judgeCfg.location || "global"));
      setExtraConfig(cfg);
    };

    if (mode === "edit" && suiteId && projectId) {
      let active = true;
      setLoading(true);
      fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(projectId)}/eval/suites/${encodeURIComponent(
            suiteId
          )}`
        )
      )
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Failed to load eval suite");
          return data.suite as EvalSuiteFull;
        })
        .then((s) => {
          if (!active) return;
          const cfg = (s.config || {}) as Record<string, unknown>;
          setName(s.name || "");
          setDescription(s.description || "");
          applyJudgeConfig(cfg);
          setRubricMd(s.rubric_md || "");
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
      };
    }

    setName("");
    setDescription("");
    setRubricMd("");
    applyJudgeConfig({});
    setLoading(false);
  }, [open, mode, suiteId, projectId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setActiveTab("general");
      setError("Test set name is required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const nextJudge: Record<string, unknown> = {
        ...((extraConfig.judge as Record<string, unknown>) || {}),
        model: judgeModel.trim() || DEFAULT_JUDGE_MODEL_ID,
        location: judgeLocation.trim() || "global",
      };
      if (judgeProjectId.trim()) {
        nextJudge.project_id = judgeProjectId.trim();
      } else {
        delete nextJudge.project_id;
      }

      const cleanedExtra: Record<string, unknown> = { ...extraConfig };
      for (const k of LEGACY_REMOVED_CONFIG_KEYS) {
        delete cleanedExtra[k];
      }

      const nextConfig: Record<string, unknown> = {
        ...cleanedExtra,
        judge: nextJudge,
      };

      const isEdit = mode === "edit" && Boolean(suiteId);
      const url = isEdit
        ? apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(suiteId!)}`
          )
        : apiUrl(`/api/projects/${encodeURIComponent(projectId)}/eval/suites`);
      const res = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? {} : { env }),
          name: name.trim(),
          description: description.trim(),
          config: nextConfig,
          rubric_md: rubricMd,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Failed to save eval suite");
      onSaved(data.suite?.id || suiteId || "");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!suiteId) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            projectId
          )}/eval/suites/${encodeURIComponent(suiteId)}`
        ),
        { method: "DELETE" }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Failed to delete eval suite");
      onDeleted?.(suiteId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const tabs: Array<{
    id: SuiteModalTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "general",
      label: "General",
      icon: <SlidersHorizontal className="size-4 shrink-0" aria-hidden="true" />,
    },
    {
      id: "judge",
      label: "Judge & Grading",
      icon: <Scale className="size-4 shrink-0" aria-hidden="true" />,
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
        aria-labelledby="suite-modal-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="modal-panel flex h-[min(86vh,620px)] max-h-[88vh] max-w-3xl flex-col overflow-hidden p-0 text-bea-text-primary"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-bea-border px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Settings2 className="size-4 shrink-0 text-solar-red" aria-hidden="true" />
            <div className="min-w-0">
              <h3
                id="suite-modal-title"
                className="text-section-title truncate"
              >
                {mode === "edit" ? "Test Set Settings" : "Create Test Set"}
              </h3>
              <p className="hint-text">
                Shared across all environments in this project — configure AI Judge model and grading rules.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close settings"
            title="Close settings"
            className="btn btn-sm btn-icon btn-ghost shrink-0"
          >
            <X className="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div className="border-b border-bea-border px-5 py-3">
            <div className="alert alert-danger items-start gap-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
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
        <div
          role="tablist"
          aria-label="Test set settings sections"
          className="tabs-list bg-bea-surface-subtle/60 px-4 sm:hidden"
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className="tab-item flex-1 px-2.5 py-2 text-xs"
            >
              {tab.icon}
              <span className="truncate">{tab.label}</span>
            </button>
          ))}
        </div>

        {loading ? (
          <div
            aria-busy="true"
            className="flex min-h-0 flex-1 overflow-hidden"
          >
            <span className="sr-only" role="status">
              Loading test set configuration...
            </span>
            <div
              aria-hidden="true"
              className="hidden w-52 shrink-0 flex-col gap-2 border-r border-bea-border bg-bea-surface-subtle/50 p-3 sm:flex"
            >
              <div className="skeleton skeleton-control rounded-lg" />
              <div className="skeleton skeleton-control rounded-lg" />
            </div>
            <div aria-hidden="true" className="flex-1 space-y-4 p-5">
              <div className="skeleton skeleton-title w-48" />
              <div className="skeleton skeleton-text w-3/4" />
              <div className="skeleton skeleton-control rounded-lg" />
              <div className="skeleton skeleton-control rounded-lg" />
            </div>
          </div>
        ) : (
          <>
            {/* Body: Left Sidebar + Right Content */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Desktop Left Nav */}
              <div
                role="tablist"
                aria-orientation="vertical"
                aria-label="Test set settings sections"
                className="hidden w-52 shrink-0 flex-col gap-1 border-r border-bea-border bg-bea-surface-subtle/50 p-3 sm:flex"
              >
                {tabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`tab-item w-full justify-start rounded-lg border-b-0 border-l-2 px-3 py-2 text-left text-sm ${
                      activeTab === tab.id
                        ? "border-l-solar-red bg-bea-card shadow-2xs ring-1 ring-bea-border"
                        : "border-l-transparent hover:bg-bea-card/60"
                    }`}
                  >
                    {tab.icon}
                    <span className="flex-1 truncate">{tab.label}</span>
                  </button>
                ))}
              </div>

              {/* Right Content Panel */}
              <div className="min-h-0 flex-1 overflow-y-auto p-5">
                {activeTab === "general" && (
                  <div className="space-y-5">
                    <section>
                      <h4 className="text-sm font-semibold text-bea-text-strong">
                        Test Set Details
                      </h4>
                      <p className="mt-0.5 text-xs text-bea-text-secondary">
                        Identify this test set across all environments in your project.
                      </p>

                      <div className="mt-3 space-y-3.5">
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                            Test Set Name *
                          </label>
                          <input
                            type="text"
                            required
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Core Policy Regression"
                            className="input input-sm"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                            Description
                          </label>
                          <input
                            type="text"
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Short description of what this test set covers"
                            className="input input-sm"
                          />
                        </div>
                      </div>
                    </section>
                  </div>
                )}

                {activeTab === "judge" && (
                  <div className="space-y-5">
                    <section>
                      <h4 className="text-sm font-semibold text-bea-text-strong">
                        AI Judge Configuration
                      </h4>
                      <p className="mt-0.5 text-xs text-bea-text-secondary">
                        Configure the model and Vertex AI project used to evaluate responses.
                      </p>

                      <div className="mt-3 space-y-3.5">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                              Judge Model
                            </label>
                            <select
                              value={judgeModel}
                              onChange={(e) => setJudgeModel(e.target.value)}
                              className="select select-sm font-mono"
                            >
                              {judgeModelOptions.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                              Judge Location
                            </label>
                            <input
                              type="text"
                              value={judgeLocation}
                              onChange={(e) => setJudgeLocation(e.target.value)}
                              className="input input-sm font-mono"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                            Vertex Judge Project ID (optional)
                          </label>
                          <input
                            type="text"
                            value={judgeProjectId}
                            onChange={(e) => setJudgeProjectId(e.target.value)}
                            placeholder="Active gcloud project"
                            className="input input-sm font-mono"
                          />
                        </div>
                      </div>
                    </section>

                    <section className="border-t border-bea-border pt-4">
                      <h4 className="text-sm font-semibold text-bea-text-strong">
                        Grading Rules (Markdown)
                      </h4>
                      <p className="mt-0.5 text-xs text-bea-text-secondary">
                        Shared grading criteria included in every AI review for this test set.
                      </p>
                      <textarea
                        rows={6}
                        value={rubricMd}
                        onChange={(e) => setRubricMd(e.target.value)}
                        placeholder="Shared grading criteria for AI review..."
                        className="textarea mt-2.5 font-mono text-xs"
                      />
                    </section>
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bea-border px-5 py-3.5">
              <div>
                {mode === "edit" &&
                  suiteId &&
                  onDeleted &&
                  (confirmDelete ? (
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-bea-burgundy">
                        Delete test set &amp; results?
                      </span>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleDelete}
                        className="btn btn-sm btn-danger"
                      >
                        {saving ? (
                          <Loader2
                            className="size-3.5 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                        )}
                        <span>Confirm</span>
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setConfirmDelete(false)}
                        className="btn btn-sm btn-secondary"
                      >
                        <X className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>Keep</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setConfirmDelete(true)}
                      className="btn btn-sm btn-ghost text-bea-burgundy hover:bg-bea-coral/20"
                    >
                      <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>Delete Test Set</span>
                    </button>
                  ))}
              </div>

              <div className="flex items-center gap-2">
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
                  disabled={saving}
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
                  <span>
                    {saving
                      ? "Saving..."
                      : mode === "edit"
                      ? "Save Test Set Settings"
                      : "Create Test Set"}
                  </span>
                </button>
              </div>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
