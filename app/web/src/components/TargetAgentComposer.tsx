"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Presentation,
  RotateCcw,
  Send,
  Square,
  X,
} from "lucide-react";
import { resolveArtifactWebUrl } from "@/components/EvalArtifactPreview";
import { apiUrl } from "@/lib/basePath";
import type { EvalAttachment, EvalFixtureMeta } from "@/lib/types";

export interface TargetAgentComposerProps {
  projectId?: string;
  suiteId?: string;
  streaming: boolean;
  hasEndpoint: boolean;
  endpointLabel?: string;
  activeEnvLabel: string;
  suiteName?: string;
  turnsCount: number;
  disabled?: boolean;
  attachments?: EvalAttachment[];
  onAttachmentsChange?: (attachments: EvalAttachment[]) => void;
  onSend: (question: string, attachments?: EvalAttachment[]) => void;
  onStop: () => void;
  onResetSession: () => void;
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
    return (
      <ImageIcon className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
    );
  }
  if (nm.endsWith(".pptx") || nm.endsWith(".ppt")) {
    return (
      <Presentation
        className="size-3.5 shrink-0 text-solar-orange"
        aria-hidden="true"
      />
    );
  }
  if (nm.endsWith(".xlsx") || nm.endsWith(".csv")) {
    return (
      <FileSpreadsheet
        className="size-3.5 shrink-0 text-bea-emerald"
        aria-hidden="true"
      />
    );
  }
  return <FileText className="size-3.5 shrink-0 text-bea-blue" aria-hidden="true" />;
}

export function TargetAgentComposer({
  projectId,
  suiteId,
  streaming,
  hasEndpoint,
  endpointLabel,
  activeEnvLabel,
  suiteName,
  turnsCount,
  disabled = false,
  attachments: controlledAttachments,
  onAttachmentsChange,
  onSend,
  onStop,
  onResetSession,
}: TargetAgentComposerProps) {
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [internalAttachments, setInternalAttachments] = useState<EvalAttachment[]>(
    []
  );
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const pendingAttachments = controlledAttachments ?? internalAttachments;
  const setPendingAttachments = useCallback(
    (next: EvalAttachment[]) => {
      if (onAttachmentsChange) {
        onAttachmentsChange(next);
      } else {
        setInternalAttachments(next);
      }
    },
    [onAttachmentsChange]
  );

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(40, el.scrollHeight))}px`;
  }, [input]);

  const handleUploadFiles = useCallback(
    async (files: FileList | File[] | null) => {
      const list = files ? Array.from(files) : [];
      if (list.length === 0 || !projectId || uploading || disabled) return;
      setUploading(true);
      setUploadError(null);
      try {
        const uploaded: EvalAttachment[] = [];
        for (const file of list) {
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
        }
        setPendingAttachments([...pendingAttachments, ...uploaded]);
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading(false);
      }
    },
    [projectId, suiteId, uploading, disabled, pendingAttachments, setPendingAttachments]
  );

  const submitPrompt = useCallback(() => {
    const trimmed = input.trim();
    if (
      (!trimmed && pendingAttachments.length === 0) ||
      streaming ||
      uploading ||
      disabled ||
      !hasEndpoint
    ) {
      return;
    }
    if (trimmed) {
      setHistory((prev) =>
        prev[prev.length - 1] === trimmed ? prev : [...prev.slice(-49), trimmed]
      );
    }
    setHistoryIndex(-1);
    const attsToSend =
      pendingAttachments.length > 0 ? [...pendingAttachments] : undefined;
    setInput("");
    if (pendingAttachments.length > 0) {
      setPendingAttachments([]);
    }
    setUploadError(null);
    onSend(trimmed, attsToSend);
  }, [
    input,
    pendingAttachments,
    streaming,
    uploading,
    disabled,
    hasEndpoint,
    setPendingAttachments,
    onSend,
  ]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitPrompt();
      return;
    }

    if (e.key === "ArrowUp" && history.length > 0) {
      const el = textareaRef.current;
      const atStart = !el || (el.selectionStart === 0 && el.selectionEnd === 0);
      if (atStart || input === "") {
        e.preventDefault();
        const nextIdx =
          historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(nextIdx);
        setInput(history[nextIdx] || "");
      }
      return;
    }

    if (e.key === "ArrowDown" && historyIndex !== -1) {
      const el = textareaRef.current;
      const atEnd =
        !el ||
        (el.selectionStart === input.length && el.selectionEnd === input.length);
      if (atEnd) {
        e.preventDefault();
        if (historyIndex + 1 >= history.length) {
          setHistoryIndex(-1);
          setInput("");
        } else {
          const nextIdx = historyIndex + 1;
          setHistoryIndex(nextIdx);
          setInput(history[nextIdx] || "");
        }
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!projectId || disabled || !hasEndpoint) return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      void handleUploadFiles(files);
    }
  };

  const canAttach = Boolean(projectId) && !disabled && !streaming;
  const canSend =
    (Boolean(input.trim()) || pendingAttachments.length > 0) &&
    hasEndpoint &&
    !disabled &&
    !uploading;

  return (
    <div className="border-t border-bea-border bg-bea-card px-5 py-3">
      <div className="mx-auto max-w-5xl space-y-2">
        {!hasEndpoint && (
          <div className="alert alert-warning py-2 text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              No target agent endpoint is configured for this suite yet. Add an
              endpoint in Suite Settings before chatting with the target agent.
            </span>
          </div>
        )}

        {uploadError && (
          <div className="alert alert-danger items-center justify-between gap-2 py-1.5 text-xs">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{uploadError}</span>
            </div>
            <button
              type="button"
              onClick={() => setUploadError(null)}
              aria-label="Dismiss attachment error"
              className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
            >
              <X className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="flex flex-col gap-2 rounded-xl border border-bea-border bg-bea-surface-subtle p-2.5 focus-within:border-solar-red focus-within:ring-2 focus-within:ring-solar-red/15">
          {pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-1 pt-0.5">
              {pendingAttachments.map((att, ai) => {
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
                    key={`${att.fixture_id || att.name}-${ai}`}
                    className="flex items-center gap-1.5 rounded border border-bea-border bg-bea-card px-2 py-1 text-xs"
                  >
                    {imgUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={imgUrl}
                        alt={att.name}
                        className="size-5 rounded object-cover"
                      />
                    ) : (
                      getAttachmentIcon(att)
                    )}
                    <span
                      title={att.name}
                      className="max-w-[180px] truncate font-mono text-bea-text-strong"
                    >
                      {att.name}
                    </span>
                    <button
                      type="button"
                      disabled={streaming || uploading}
                      onClick={() =>
                        setPendingAttachments(
                          pendingAttachments.filter((_, idx) => idx !== ai)
                        )
                      }
                      aria-label={`Remove ${att.name}`}
                      title={`Remove ${att.name}`}
                      className="btn btn-sm btn-icon btn-ghost h-5 min-h-0 w-5 text-bea-text-secondary hover:text-solar-red"
                    >
                      <X className="size-3 shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            disabled={disabled || !hasEndpoint}
            onChange={(e) => {
              setInput(e.target.value);
              if (historyIndex !== -1) setHistoryIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              !hasEndpoint
                ? "Configure suite endpoint to chat with target agent..."
                : streaming
                ? "Target agent is responding... (you can annotate earlier turns on the left)"
                : "Ask the target agent a question or attach files... (Enter to send, Shift+Enter for newline)"
            }
            aria-label="Prompt for target agent"
            className="w-full resize-none border-0 bg-transparent px-1.5 py-1 text-sm leading-relaxed text-bea-text-strong placeholder:text-bea-text-secondary focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bea-border/60 pt-2">
            <div className="flex min-w-0 items-center gap-2 text-[11px] text-bea-text-secondary">
              {projectId && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="sr-only"
                    disabled={!canAttach || uploading || !hasEndpoint}
                    onChange={(e) => {
                      void handleUploadFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <button
                    type="button"
                    disabled={!canAttach || uploading || !hasEndpoint}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach file or image to this turn"
                    aria-label="Attach file or image"
                    className="btn btn-sm btn-icon btn-ghost text-bea-text-secondary hover:text-bea-text-strong"
                  >
                    {uploading ? (
                      <Loader2
                        className="size-3.5 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Paperclip className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                </>
              )}
              <span className="tag tag-neutral py-0 font-mono text-[10px]">
                {activeEnvLabel}
              </span>
              {suiteName && (
                <span className="truncate font-medium text-bea-text-strong">
                  {suiteName}
                </span>
              )}
              {endpointLabel && (
                <span
                  title={endpointLabel}
                  className="hidden truncate font-mono sm:inline"
                >
                  · {endpointLabel}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {turnsCount > 0 && (
                <button
                  type="button"
                  disabled={streaming || disabled}
                  onClick={() => {
                    setPendingAttachments([]);
                    setUploadError(null);
                    onResetSession();
                  }}
                  title="Clear current draft transcript and reset agent session"
                  className="btn btn-sm btn-ghost text-bea-text-secondary"
                >
                  <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Reset Session</span>
                </button>
              )}

              {streaming ? (
                <button
                  type="button"
                  onClick={onStop}
                  className="btn btn-sm btn-danger"
                >
                  <Square className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={submitPrompt}
                  className="btn btn-sm btn-primary"
                >
                  <Send className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Send</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
