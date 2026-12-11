"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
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
import { AgentEndpointField } from "@/components/AgentEndpointField";
import { apiUrl } from "@/lib/basePath";
import { extractOverrideModesFromConfig } from "@/lib/endpointTarget";
import {
  DEFAULT_JUDGE_MODEL_ID,
  resolveJudgeModelOptions,
} from "@/lib/judgeModels";
import { resolveEndpointTargetIfNeeded } from "@/lib/projectConfigClient";
import type { EnvName, EvalSuiteFull } from "@/lib/types";

export type SuiteModalTab = "general" | "agent" | "judge";

interface SuiteModalProps {
  open: boolean;
  mode: "create" | "edit";
  projectId: string;
  env: EnvName;
  suiteId?: string | null;
  defaultSuiteId?: string | null;
  defaultConfig?: Record<string, unknown> | null;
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
  defaultSuiteId,
  defaultConfig,
  availableModels = DEFAULT_MODEL_OPTIONS,
  onClose,
  onSaved,
  onDeleted,
}: SuiteModalProps) {
  const [activeTab, setActiveTab] = useState<SuiteModalTab>("general");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [inheritedFromDefaults, setInheritedFromDefaults] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [resolvedEndpoint, setResolvedEndpoint] = useState("");
  const [authOverride, setAuthOverride] = useState("auto");
  const [requestOverride, setRequestOverride] = useState("auto");
  const [responseOverride, setResponseOverride] = useState("auto");
  const [sourceTarget, setSourceTarget] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [judgeModel, setJudgeModel] = useState(DEFAULT_JUDGE_MODEL_ID);
  const [judgeProjectId, setJudgeProjectId] = useState("");
  const [judgeLocation, setJudgeLocation] = useState("global");
  const [captureSessionState, setCaptureSessionState] = useState<
    "auto" | "true" | "false"
  >("auto");
  const [downloadArtifacts, setDownloadArtifacts] = useState(true);
  const [rubricMd, setRubricMd] = useState("");
  const [isDefault, setIsDefault] = useState(false);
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
    setInheritedFromDefaults(false);

    const applyConfigFields = (cfg: Record<string, unknown>) => {
      const overrides = extractOverrideModesFromConfig(cfg);
      const judgeCfg = (cfg.judge || {}) as Record<string, unknown>;
      setEndpoint(String(cfg.endpoint || ""));
      setResolvedEndpoint("");
      setAuthOverride(overrides.authOverride);
      setRequestOverride(overrides.requestOverride);
      setResponseOverride(overrides.responseOverride);
      setSourceTarget(String(cfg.source_target || ""));
      setDisplayName(String(cfg.display_name || ""));
      setJudgeModel(String(judgeCfg.model || DEFAULT_JUDGE_MODEL_ID));
      setJudgeProjectId(String(judgeCfg.project_id || ""));
      setJudgeLocation(String(judgeCfg.location || "global"));
      setCaptureSessionState(
        cfg.capture_session_state === true
          ? "true"
          : cfg.capture_session_state === false
          ? "false"
          : "auto"
      );
      setDownloadArtifacts(cfg.download_artifacts !== false);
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
          applyConfigFields(cfg);
          setRubricMd(s.rubric_md || "");
          setIsDefault(Boolean(s.is_default));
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
    setIsDefault(false);
    setRubricMd("");
    if (defaultConfig && Object.keys(defaultConfig).length > 0) {
      applyConfigFields(defaultConfig);
      setInheritedFromDefaults(true);
    } else {
      applyConfigFields({});
    }

    if (defaultSuiteId && projectId) {
      let active = true;
      setLoading(true);
      fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(projectId)}/eval/suites/${encodeURIComponent(
            defaultSuiteId
          )}`
        )
      )
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok) return null;
          return data.suite as EvalSuiteFull;
        })
        .then((s) => {
          if (!active || !s) return;
          const cfg = (s.config || {}) as Record<string, unknown>;
          if (Object.keys(cfg).length > 0 || s.rubric_md) {
            applyConfigFields(cfg);
            setRubricMd(s.rubric_md || "");
            setInheritedFromDefaults(true);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
      };
    }

    setLoading(false);
  }, [open, mode, suiteId, defaultSuiteId, defaultConfig, projectId]);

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
      const resolved = await resolveEndpointTargetIfNeeded(
        endpoint,
        sourceTarget,
        displayName,
        resolvedEndpoint || undefined
      );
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

      const nextConfig: Record<string, unknown> = {
        ...extraConfig,
        endpoint: resolved.endpoint,
        auth: {
          ...((extraConfig.auth as Record<string, unknown>) || {}),
          mode: authOverride || "auto",
        },
        request: {
          ...((extraConfig.request as Record<string, unknown>) || {}),
          format: requestOverride || "auto",
        },
        response: {
          ...((extraConfig.response as Record<string, unknown>) || {}),
          mode: responseOverride || "auto",
        },
        judge: nextJudge,
        capture_session_state:
          captureSessionState === "true"
            ? true
            : captureSessionState === "false"
            ? false
            : "auto",
        download_artifacts: downloadArtifacts,
      };
      if (resolved.sourceTarget) {
        nextConfig.source_target = resolved.sourceTarget;
      } else {
        delete nextConfig.source_target;
      }
      if (resolved.displayName) {
        nextConfig.display_name = resolved.displayName;
      } else {
        delete nextConfig.display_name;
      }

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
          is_default: isDefault,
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
      id: "agent",
      label: "Agent & Execution",
      icon: <Bot className="size-4 shrink-0" aria-hidden="true" />,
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
        className="flex h-[min(86vh,620px)] max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-bea-border bg-bea-card text-bea-text-primary shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-bea-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-bea-border bg-bea-surface-subtle text-solar-red">
              <Settings2 className="size-4 shrink-0" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3
                id="suite-modal-title"
                className="truncate text-base font-bold text-bea-text-strong"
              >
                {mode === "edit" ? "Test Set Settings" : "Create Test Set"} (
                {env.toUpperCase()})
              </h3>
              <p className="text-xs text-bea-text-secondary">
                Stored centrally in SQLite DB — zero files written to target repo.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close settings"
            title="Close settings"
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-bea-border bg-bea-card text-bea-text-secondary transition hover:bg-bea-surface-subtle hover:text-bea-text-strong disabled:opacity-50"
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
            <span>Loading test set configuration...</span>
          </div>
        ) : (
          <>
            {/* Body: Left Sidebar + Right Content */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Desktop Left Nav */}
              <nav
                aria-label="Test set settings sections"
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
                {activeTab === "general" && (
                  <div className="space-y-5">
                    {mode === "create" && inheritedFromDefaults && (
                      <div className="rounded-lg border border-bea-border bg-bea-surface-subtle px-3 py-2 text-[11px] text-bea-text-secondary">
                        Pre-filled with {env.toUpperCase()} environment defaults (agent endpoint, AI judge model, and grading rules). Customize across tabs if this test set targets a different setup.
                      </div>
                    )}

                    <section>
                      <h4 className="text-sm font-semibold text-bea-text-strong">
                        Test Set Details
                      </h4>
                      <p className="mt-0.5 text-xs text-bea-text-secondary">
                        Identify this test set and choose whether it is the default for {env.toUpperCase()}.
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

                        <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs font-semibold text-bea-text-strong">
                          <input
                            type="checkbox"
                            checked={isDefault}
                            onChange={(e) => setIsDefault(e.target.checked)}
                            className="checkbox"
                          />
                          <span>
                            Set as default test set for {env.toUpperCase()}
                          </span>
                        </label>
                      </div>
                    </section>
                  </div>
                )}

                {activeTab === "agent" && (
                  <div className="space-y-5">
                    <section>
                      <AgentEndpointField
                        label="Agent Endpoint"
                        value={endpoint}
                        authOverride={authOverride}
                        requestOverride={requestOverride}
                        responseOverride={responseOverride}
                        sourceTarget={sourceTarget}
                        displayName={displayName}
                        onChangeValue={(nextValue) => {
                          const changed =
                            nextValue.trim() !== endpoint.trim();
                          setEndpoint(nextValue);
                          if (changed) {
                            setResolvedEndpoint("");
                            setSourceTarget("");
                            setDisplayName("");
                          }
                        }}
                        onChangeOverrides={(next) => {
                          setAuthOverride(next.authOverride);
                          setRequestOverride(next.requestOverride);
                          setResponseOverride(next.responseOverride);
                        }}
                        onResolvedRemote={(resolved) => {
                          setResolvedEndpoint(resolved.normalized_endpoint);
                          setSourceTarget(
                            resolved.raw_target &&
                              resolved.raw_target.trim() !==
                                resolved.normalized_endpoint.trim()
                              ? resolved.raw_target
                              : ""
                          );
                          setDisplayName(resolved.display_name || "");
                        }}
                      />
                    </section>

                    <section className="border-t border-bea-border pt-4">
                      <h4 className="text-sm font-semibold text-bea-text-strong">
                        Session &amp; Artifact Capture
                      </h4>
                      <p className="mt-0.5 text-xs text-bea-text-secondary">
                        Control ADK state snapshots and output artifact inspection during runs.
                      </p>

                      <div className="mt-3 space-y-3 rounded-xl border border-bea-border bg-bea-surface-subtle p-3.5">
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                            ADK Session State Capture
                          </label>
                          <select
                            value={captureSessionState}
                            onChange={(e) =>
                              setCaptureSessionState(
                                e.target.value as "auto" | "true" | "false"
                              )
                            }
                            className="select select-sm"
                          >
                            <option value="auto">
                              Auto (capture when tools or artifacts occur)
                            </option>
                            <option value="true">
                              Always capture session state
                            </option>
                            <option value="false">Disabled</option>
                          </select>
                        </div>

                        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-bea-text-strong">
                          <input
                            type="checkbox"
                            checked={downloadArtifacts}
                            onChange={(e) =>
                              setDownloadArtifacts(e.target.checked)
                            }
                            className="checkbox"
                          />
                          <span>
                            Download &amp; inspect output artifacts (.pptx / .html / images)
                          </span>
                        </label>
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
