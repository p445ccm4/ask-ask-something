"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Link2,
  Loader2,
  Paperclip,
  Plus,
  Presentation,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { resolveArtifactWebUrl } from "@/components/EvalArtifactPreview";
import { apiUrl } from "@/lib/basePath";
import type {
  EnvName,
  EvalAttachment,
  EvalCaseDetail,
  EvalFixtureMeta,
  EvalTurnAssertions,
} from "@/lib/types";

interface CaseEditorModalProps {
  open: boolean;
  mode: "create" | "edit";
  projectId: string;
  suiteId: string;
  env: EnvName;
  initialCase?: EvalCaseDetail | null;
  onClose: () => void;
  onSaved: (caseId: string) => void;
}

interface DraftTurn {
  question: string;
  expected_answer: string;
  expected_behavior: string;
  attachments: EvalAttachment[];
  required_tools: string;
  forbidden_tools: string;
  require_html_preview: boolean;
  require_pptx: boolean;
  min_slides: string;
  max_overlaps: string;
  showAssertions: boolean;
  uriInput: string;
}

function emptyDraftTurn(): DraftTurn {
  return {
    question: "",
    expected_answer: "",
    expected_behavior: "",
    attachments: [],
    required_tools: "",
    forbidden_tools: "",
    require_html_preview: false,
    require_pptx: false,
    min_slides: "",
    max_overlaps: "",
    showAssertions: false,
    uriInput: "",
  };
}

function isImageAttachment(att: EvalAttachment): boolean {
  const mt = (att.mime_type || "").toLowerCase();
  const nm = (att.name || "").toLowerCase();
  return (
    mt.startsWith("image/") ||
    /\.(png|jpg|jpeg|webp|gif|bmp|svg)$/i.test(nm)
  );
}

function getAttachmentIcon(att: EvalAttachment) {
  const nm = (att.name || "").toLowerCase();
  if (isImageAttachment(att)) {
    return <ImageIcon className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />;
  }
  if (nm.endsWith(".pptx") || nm.endsWith(".ppt")) {
    return <Presentation className="size-3.5 shrink-0 text-solar-orange" aria-hidden="true" />;
  }
  if (nm.endsWith(".xlsx") || nm.endsWith(".csv")) {
    return <FileSpreadsheet className="size-3.5 shrink-0 text-bea-emerald" aria-hidden="true" />;
  }
  return <FileText className="size-3.5 shrink-0 text-bea-blue" aria-hidden="true" />;
}

export function CaseEditorModal({
  open,
  mode,
  projectId,
  suiteId,
  env,
  initialCase,
  onClose,
  onSaved,
}: CaseEditorModalProps) {
  const [caseId, setCaseId] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [turns, setTurns] = useState<DraftTurn[]>([emptyDraftTurn()]);
  const [saving, setSaving] = useState(false);
  const [uploadingTurnIdx, setUploadingTurnIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fixtures, setFixtures] = useState<EvalFixtureMeta[]>([]);
  const [fixturePickerTurnIdx, setFixturePickerTurnIdx] = useState<number | null>(
    null
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    setFixturePickerTurnIdx(null);
    if (mode === "edit" && initialCase) {
      setCaseId(initialCase.id || "");
      setTagsInput((initialCase.tags || []).join(", "));
      const mapped: DraftTurn[] = (initialCase.turns || []).map((t) => {
        const a = (t.assertions || {}) as EvalTurnAssertions;
        const reqTools = Array.isArray(a.required_tools)
          ? a.required_tools.join(", ")
          : "";
        const forbTools = Array.isArray(a.forbidden_tools)
          ? a.forbidden_tools.join(", ")
          : "";
        const hasAssertions = Boolean(
          reqTools ||
            forbTools ||
            a.require_html_preview ||
            a.require_pptx ||
            a.min_slides !== undefined ||
            a.max_overlaps !== undefined
        );
        return {
          question: t.question || "",
          expected_answer:
            t.expected_answer || (!t.expected_behavior ? t.expected || "" : ""),
          expected_behavior: t.expected_behavior || "",
          attachments: Array.isArray(t.attachments) ? t.attachments : [],
          required_tools: reqTools,
          forbidden_tools: forbTools,
          require_html_preview: Boolean(a.require_html_preview),
          require_pptx: Boolean(a.require_pptx),
          min_slides:
            typeof a.min_slides === "number" ? String(a.min_slides) : "",
          max_overlaps:
            typeof a.max_overlaps === "number" ? String(a.max_overlaps) : "",
          showAssertions: hasAssertions,
          uriInput: "",
        };
      });
      setTurns(mapped.length > 0 ? mapped : [emptyDraftTurn()]);
    } else {
      setCaseId("");
      setTagsInput("");
      setTurns([emptyDraftTurn()]);
    }
  }, [open, mode, initialCase]);

  useEffect(() => {
    if (!open || !projectId) return;
    let active = true;
    fetch(
      apiUrl(`/api/eval/fixtures?project_id=${encodeURIComponent(projectId)}`)
    )
      .then((res) => (res.ok ? res.json() : { fixtures: [] }))
      .then((data) => {
        if (active && Array.isArray(data.fixtures)) {
          setFixtures(data.fixtures as EvalFixtureMeta[]);
        }
      })
      .catch(() => {
        // Non-blocking fixture list fetch
      });
    return () => {
      active = false;
    };
  }, [open, projectId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const updateTurn = (idx: number, patch: Partial<DraftTurn>) => {
    setTurns((prev) => prev.map((t, i) => (i === idx ? { ...t, ...patch } : t)));
  };

  const handleUploadFiles = async (turnIdx: number, files: FileList | null) => {
    if (!files || files.length === 0 || !projectId) return;
    setUploadingTurnIdx(turnIdx);
    setError(null);
    try {
      const uploaded: EvalAttachment[] = [];
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append("file", file);
        if (suiteId) fd.append("suite_id", suiteId);
        const res = await fetch(
          apiUrl(`/api/projects/${encodeURIComponent(projectId)}/eval/fixtures`),
          { method: "POST", body: fd }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || `Failed to upload ${file.name}`);
        }
        const fx = data.fixture as EvalFixtureMeta;
        uploaded.push({
          name: fx.name,
          mime_type: fx.mime_type,
          fixture_id: fx.fixture_id,
          url: fx.url,
          size_bytes: fx.size_bytes,
        });
        setFixtures((prev) => [
          fx,
          ...prev.filter((p) => p.fixture_id !== fx.fixture_id),
        ]);
      }
      setTurns((prev) =>
        prev.map((t, i) =>
          i === turnIdx
            ? { ...t, attachments: [...t.attachments, ...uploaded] }
            : t
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingTurnIdx(null);
    }
  };

  const handleAttachExistingFixture = (turnIdx: number, fx: EvalFixtureMeta) => {
    const att: EvalAttachment = {
      name: fx.name,
      mime_type: fx.mime_type,
      fixture_id: fx.fixture_id,
      url: fx.url,
      size_bytes: fx.size_bytes,
    };
    setTurns((prev) =>
      prev.map((t, i) => {
        if (i !== turnIdx) return t;
        const already = t.attachments.some(
          (a) => a.fixture_id && a.fixture_id === fx.fixture_id
        );
        return already ? t : { ...t, attachments: [...t.attachments, att] };
      })
    );
    setFixturePickerTurnIdx(null);
  };

  const handleAddUriAttachment = (turnIdx: number) => {
    const raw = (turns[turnIdx]?.uriInput || "").trim();
    if (!raw) return;
    if (!/^(gs|https?):\/\/.+/i.test(raw)) {
      setError("URI attachment must start with gs://, http://, or https://.");
      return;
    }
    const cleanPath = raw.split("?", 1)[0];
    const fname = cleanPath.split("/").filter(Boolean).pop() || "attachment";
    setTurns((prev) =>
      prev.map((t, i) =>
        i === turnIdx
          ? {
              ...t,
              uriInput: "",
              attachments: [
                ...t.attachments,
                { name: fname, gcs_uri: raw },
              ],
            }
          : t
      )
    );
  };

  const handleRemoveAttachment = (turnIdx: number, attIdx: number) => {
    setTurns((prev) =>
      prev.map((t, i) =>
        i === turnIdx
          ? {
              ...t,
              attachments: t.attachments.filter((_, ai) => ai !== attIdx),
            }
          : t
      )
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = caseId.trim();
    if (!cleanId) {
      setError("Case ID is required.");
      return;
    }
    if (!suiteId) {
      setError("Please create or select an eval suite first.");
      return;
    }

    const builtTurns = turns
      .map((t) => {
        const q = t.question.trim();
        if (!q && t.attachments.length === 0) return null;
        const assertions: EvalTurnAssertions = {};
        const reqTools = t.required_tools
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const forbTools = t.forbidden_tools
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (reqTools.length > 0) assertions.required_tools = reqTools;
        if (forbTools.length > 0) assertions.forbidden_tools = forbTools;
        if (t.require_html_preview) assertions.require_html_preview = true;
        if (t.require_pptx) assertions.require_pptx = true;
        if (t.min_slides.trim() !== "") {
          const n = parseInt(t.min_slides.trim(), 10);
          if (!Number.isNaN(n) && n >= 0) assertions.min_slides = n;
        }
        if (t.max_overlaps.trim() !== "") {
          const n = parseInt(t.max_overlaps.trim(), 10);
          if (!Number.isNaN(n) && n >= 0) assertions.max_overlaps = n;
        }

        return {
          question:
            q || `[Attached ${t.attachments.map((a) => a.name).join(", ")}]`,
          expected_answer: t.expected_answer.trim(),
          expected_behavior: t.expected_behavior.trim(),
          ...(t.attachments.length > 0 ? { attachments: t.attachments } : {}),
          ...(Object.keys(assertions).length > 0 ? { assertions } : {}),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (builtTurns.length === 0) {
      setError("At least one turn must have a question or an attachment.");
      return;
    }

    const tags = tagsInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    setSaving(true);
    setError(null);
    try {
      const payloadCase: Record<string, unknown> = {
        id: cleanId,
        tags,
        turns: builtTurns,
      };
      if (mode === "edit" && typeof initialCase?.sort_order === "number") {
        payloadCase.sort_order = initialCase.sort_order;
      }

      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            projectId
          )}/eval/suites/${encodeURIComponent(suiteId)}/cases`
        ),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            env,
            replace_all: false,
            cases: [payloadCase],
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to save eval case");
      }
      onSaved(cleanId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={() => {
        if (!saving) onClose();
      }}
      className="modal-backdrop"
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={mode === "edit" ? `Edit Case ${caseId}` : "Add Eval Case"}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="modal-panel flex max-h-[92vh] max-w-3xl flex-col gap-3.5 overflow-y-auto p-6"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Paperclip className="size-5 shrink-0 text-solar-red" aria-hidden="true" />
            <div>
              <h3 className="text-section-title leading-tight">
                {mode === "edit" ? `Edit Eval Case: ${caseId}` : "Add Eval Case"} (
                {env.toUpperCase()})
              </h3>
              <p className="hint-text">
                Configure multi-turn prompts, file/image/PDF/PPTX fixtures, and optional deterministic assertions.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close modal"
            title="Close modal"
            className="btn btn-sm btn-icon btn-ghost"
          >
            <X className="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div className="alert alert-danger items-start gap-3 text-xs">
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
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Case ID *
            </label>
            <input
              type="text"
              required
              readOnly={mode === "edit"}
              value={caseId}
              onChange={(e) => setCaseId(e.target.value)}
              placeholder="e.g. PPT-BRIEF-01"
              className={`input input-sm font-mono ${
                mode === "edit" ? "bg-bea-surface-subtle opacity-80" : ""
              }`}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Tags (comma-separated)
            </label>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="e.g. multimodal, pptx, multi-turn"
              className="input input-sm"
            />
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold tracking-wide text-bea-text-secondary uppercase">
              Conversation Turns ({turns.length})
            </span>
            <button
              type="button"
              onClick={() => setTurns((prev) => [...prev, emptyDraftTurn()])}
              className="btn btn-sm btn-secondary"
            >
              <Plus className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
              <span>Add Turn</span>
            </button>
          </div>

          {turns.map((turn, idx) => (
            <div
              key={idx}
              className="space-y-3 rounded-xl border border-bea-border bg-bea-surface-subtle p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-bold text-bea-text-strong">
                  Turn {idx + 1}
                </span>
                {turns.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setTurns((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="btn btn-sm btn-ghost text-bea-burgundy"
                  >
                    <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Remove Turn</span>
                  </button>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                  User Prompt
                </label>
                <textarea
                  rows={2}
                  value={turn.question}
                  onChange={(e) => updateTurn(idx, { question: e.target.value })}
                  placeholder="Question or instruction sent to the agent..."
                  className="textarea text-xs"
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                    Expected Answer (optional)
                  </label>
                  <textarea
                    rows={2}
                    value={turn.expected_answer}
                    onChange={(e) =>
                      updateTurn(idx, { expected_answer: e.target.value })
                    }
                    placeholder="Key facts, slide outline, or content expected..."
                    className="textarea text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                    Expected Behavior (optional)
                  </label>
                  <textarea
                    rows={2}
                    value={turn.expected_behavior}
                    onChange={(e) =>
                      updateTurn(idx, { expected_behavior: e.target.value })
                    }
                    placeholder="e.g. Read uploaded brief, generate HTML preview, export .pptx..."
                    className="textarea text-xs"
                  />
                </div>
              </div>

              {/* Multimodal Attachments */}
              <div className="space-y-2 rounded-lg border border-bea-border bg-bea-card p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-bea-text-strong">
                    <Paperclip className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
                    <span>Input Attachments ({turn.attachments.length})</span>
                  </span>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <label className="btn btn-sm btn-secondary cursor-pointer">
                      {uploadingTurnIdx === idx ? (
                        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                      ) : (
                        <Upload className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
                      )}
                      <span>Upload File / Image</span>
                      <input
                        type="file"
                        multiple
                        className="sr-only"
                        disabled={uploadingTurnIdx === idx}
                        onChange={(e) => {
                          void handleUploadFiles(idx, e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>

                    {fixtures.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setFixturePickerTurnIdx(
                            fixturePickerTurnIdx === idx ? null : idx
                          )
                        }
                        className="btn btn-sm btn-secondary"
                      >
                        <FolderOpen className="size-3.5 shrink-0 text-bea-blue" aria-hidden="true" />
                        <span>Pick Fixture ({fixtures.length})</span>
                      </button>
                    )}
                  </div>
                </div>

                {fixturePickerTurnIdx === idx && fixtures.length > 0 && (
                  <div className="max-h-36 space-y-1 overflow-y-auto rounded border border-bea-border bg-bea-surface-subtle p-2">
                    <div className="text-[11px] font-semibold text-bea-text-secondary">
                      Existing Fixtures for Project
                    </div>
                    {fixtures.map((fx) => (
                      <button
                        key={fx.fixture_id}
                        type="button"
                        onClick={() => handleAttachExistingFixture(idx, fx)}
                        className="dropdown-item justify-between text-xs"
                      >
                        <span className="truncate font-mono">{fx.name}</span>
                        <span className="shrink-0 font-mono text-[11px] text-bea-text-secondary">
                          {Math.max(1, Math.round(fx.size_bytes / 1024))} KB
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-1.5">
                  <Link2 className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
                  <input
                    type="text"
                    value={turn.uriInput}
                    onChange={(e) =>
                      updateTurn(idx, { uriInput: e.target.value })
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddUriAttachment(idx);
                      }
                    }}
                    placeholder="Or paste gs://bucket/file.pdf or https://... URI"
                    className="input input-sm flex-1 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleAddUriAttachment(idx)}
                    disabled={!turn.uriInput.trim()}
                    className="btn btn-sm btn-secondary disabled:opacity-45"
                  >
                    <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Add URI</span>
                  </button>
                </div>

                {turn.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {turn.attachments.map((att, ai) => {
                      const imgUrl = isImageAttachment(att)
                        ? resolveArtifactWebUrl(
                            att.url ||
                              (att.fixture_id
                                ? `/api/eval/fixtures/${att.fixture_id}`
                                : "")
                          )
                        : "";
                      return (
                        <div
                          key={`${att.name}-${ai}`}
                          className="flex items-center gap-2 rounded border border-bea-border bg-bea-surface-subtle px-2 py-1 text-xs"
                        >
                          {imgUrl ? (
                            <img
                              src={imgUrl}
                              alt={att.name}
                              className="size-6 rounded object-cover"
                            />
                          ) : (
                            getAttachmentIcon(att)
                          )}
                          <span className="max-w-[200px] truncate font-mono text-bea-text-strong">
                            {att.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveAttachment(idx, ai)}
                            aria-label={`Remove ${att.name}`}
                            title={`Remove ${att.name}`}
                            className="btn btn-sm btn-icon btn-ghost h-5 min-h-0 w-5"
                          >
                            <X className="size-3 shrink-0" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Optional Deterministic Assertions */}
              <div className="rounded-lg border border-bea-border bg-bea-card">
                <button
                  type="button"
                  onClick={() =>
                    updateTurn(idx, { showAssertions: !turn.showAssertions })
                  }
                  className="flex w-full items-center justify-between px-2.5 py-2 text-left text-xs font-semibold text-bea-text-strong"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
                    <span>Deterministic Assertions (Optional)</span>
                  </span>
                  <span className="text-[11px] text-bea-text-secondary">
                    {turn.showAssertions ? "Hide" : "Configure"}
                  </span>
                </button>

                {turn.showAssertions && (
                  <div className="grid grid-cols-1 gap-2.5 border-t border-bea-border p-2.5 text-xs sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-bea-text-secondary">
                        Required Tools (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={turn.required_tools}
                        onChange={(e) =>
                          updateTurn(idx, { required_tools: e.target.value })
                        }
                        placeholder="e.g. render_html_preview, export_pptx"
                        className="input input-sm font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-bea-text-secondary">
                        Forbidden Tools (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={turn.forbidden_tools}
                        onChange={(e) =>
                          updateTurn(idx, { forbidden_tools: e.target.value })
                        }
                        placeholder="e.g. delete_all"
                        className="input input-sm font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-bea-text-secondary">
                        Min Slides (.pptx)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={turn.min_slides}
                        onChange={(e) =>
                          updateTurn(idx, { min_slides: e.target.value })
                        }
                        placeholder="Optional"
                        className="input input-sm font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-bea-text-secondary">
                        Max Overlaps (.pptx)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={turn.max_overlaps}
                        onChange={(e) =>
                          updateTurn(idx, { max_overlaps: e.target.value })
                        }
                        placeholder="Optional (e.g. 0)"
                        className="input input-sm font-mono text-xs"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-bea-text-strong">
                        <input
                          type="checkbox"
                          checked={turn.require_html_preview}
                          onChange={(e) =>
                            updateTurn(idx, {
                              require_html_preview: e.target.checked,
                            })
                          }
                          className="checkbox"
                        />
                        <span>Require HTML Preview</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-bea-text-strong">
                        <input
                          type="checkbox"
                          checked={turn.require_pptx}
                          onChange={(e) =>
                            updateTurn(idx, { require_pptx: e.target.checked })
                          }
                          className="checkbox"
                        />
                        <span>Require .pptx Output</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-bea-border pt-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="btn btn-secondary"
          >
            <X className="size-4 shrink-0 text-bea-text-secondary" aria-hidden="true" />
            <span>Cancel</span>
          </button>
          <button
            type="submit"
            disabled={saving || uploadingTurnIdx !== null}
            className="btn btn-solar"
          >
            {saving ? (
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {saving
                ? "Saving..."
                : mode === "edit"
                ? "Save Case"
                : "Create Case"}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
