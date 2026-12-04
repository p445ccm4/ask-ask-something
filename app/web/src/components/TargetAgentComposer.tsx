"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  AtSign,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Link2,
  Loader2,
  Presentation,
  RotateCcw,
  Send,
  Square,
  Upload,
  X,
} from "lucide-react";
import {
  PendingAttachmentStrip,
  createPendingFiles,
  formatFileSize,
  isImageFile,
  type PendingFile,
} from "@ag-workbench/index";
import { resolveArtifactWebUrl } from "@/components/EvalArtifactPreview";
import {
  extractInlineUriAttachments,
  findActiveAtMention,
  mergeUniqueAttachments,
  parseUriAttachment,
  type ActiveAtMention,
} from "@/lib/attachmentMentions";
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
  placeholder?: string;
  attachments?: EvalAttachment[];
  onAttachmentsChange?: (attachments: EvalAttachment[]) => void;
  onSend: (question: string, attachments?: EvalAttachment[]) => void;
  onStop: () => void;
  onResetSession: () => void;
}

interface PendingUploadEntry {
  pending: PendingFile;
  uploading: boolean;
  attachmentKey?: string;
  attachment?: EvalAttachment;
}

type MentionOption =
  | { kind: "uri"; id: string; uri: string; attachment: EvalAttachment }
  | { kind: "fixture"; id: string; fixture: EvalFixtureMeta };

function attachmentKey(att: EvalAttachment): string {
  if (att.fixture_id) return `fx:${att.fixture_id}`;
  if (att.gcs_uri) return `uri:${att.gcs_uri}`;
  return `name:${att.name}:${att.url || ""}`;
}

function isImageAttachment(att: EvalAttachment): boolean {
  return isImageFile({
    name: att.name || "",
    type: att.mime_type || "",
  } as unknown as File);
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
  placeholder,
  attachments: controlledAttachments,
  onAttachmentsChange,
  onSend,
  onStop,
  onResetSession,
}: TargetAgentComposerProps) {
  const [input, setInput] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [internalAttachments, setInternalAttachments] = useState<EvalAttachment[]>(
    []
  );
  const [uploadEntries, setUploadEntries] = useState<PendingUploadEntry[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  // @ mention fixture & URI autocomplete state
  const [fixtures, setFixtures] = useState<EvalFixtureMeta[]>([]);
  const [fixturesLoading, setFixturesLoading] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [dismissedMentionStart, setDismissedMentionStart] = useState<
    number | null
  >(null);

  const dragCounterRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const uploadEntriesRef = useRef<PendingUploadEntry[]>(uploadEntries);
  uploadEntriesRef.current = uploadEntries;

  const pendingAttachments = controlledAttachments ?? internalAttachments;
  const pendingAttachmentsRef = useRef(pendingAttachments);
  pendingAttachmentsRef.current = pendingAttachments;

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

  // Revoke any object URLs if component unmounts
  useEffect(() => {
    return () => {
      for (const entry of uploadEntriesRef.current) {
        if (entry.pending.previewUrl) {
          URL.revokeObjectURL(entry.pending.previewUrl);
        }
      }
    };
  }, []);

  // Prune local upload entries whose attachment was cleared externally (e.g. draft switch / reset)
  useEffect(() => {
    const activeKeys = new Set(pendingAttachments.map(attachmentKey));
    setUploadEntries((prev) => {
      const next = prev.filter(
        (entry) =>
          entry.uploading ||
          (entry.attachmentKey ? activeKeys.has(entry.attachmentKey) : false)
      );
      if (next.length === prev.length) return prev;
      for (const removed of prev) {
        if (!next.includes(removed) && removed.pending.previewUrl) {
          URL.revokeObjectURL(removed.pending.previewUrl);
        }
      }
      return next;
    });
  }, [pendingAttachments]);

  // Fetch project fixtures for @ mention autocomplete
  const refreshFixtures = useCallback(async () => {
    if (!projectId) {
      setFixtures([]);
      return;
    }
    setFixturesLoading(true);
    try {
      const res = await fetch(
        apiUrl(`/api/projects/${encodeURIComponent(projectId)}/eval/fixtures`)
      );
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.fixtures)) {
        setFixtures(data.fixtures as EvalFixtureMeta[]);
      }
    } catch {
      // Non-blocking fixture list fetch
    } finally {
      setFixturesLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void refreshFixtures();
  }, [refreshFixtures]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(40, el.scrollHeight))}px`;
  }, [input]);

  const clearAllUploadEntries = useCallback(() => {
    setUploadEntries((prev) => {
      for (const entry of prev) {
        if (entry.pending.previewUrl) {
          URL.revokeObjectURL(entry.pending.previewUrl);
        }
      }
      return [];
    });
  }, []);

  const handleDropOrPasteFiles = useCallback(
    async (files: FileList | File[] | null) => {
      const list = files ? Array.from(files) : [];
      if (list.length === 0 || !projectId || disabled || streaming) return;

      const created = createPendingFiles(list);
      if (created.length === 0) return;

      setUploadError(null);
      setUploadEntries((prev) => [
        ...prev,
        ...created.map((pending) => ({ pending, uploading: true })),
      ]);

      try {
        const uploadedList: EvalAttachment[] = [];
        for (const item of created) {
          const fd = new FormData();
          fd.append("file", item.file);
          if (suiteId) fd.append("suite_id", suiteId);
          const res = await fetch(
            apiUrl(
              `/api/projects/${encodeURIComponent(projectId)}/eval/fixtures`
            ),
            { method: "POST", body: fd }
          );
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.detail || `Failed to upload ${item.file.name}`);
          }
          const fx = data.fixture as EvalFixtureMeta;
          const att: EvalAttachment = {
            name: fx.name,
            mime_type: fx.mime_type,
            fixture_id: fx.fixture_id,
            url: fx.url,
            size_bytes: fx.size_bytes,
          };
          uploadedList.push(att);
          const key = attachmentKey(att);
          setFixtures((prev) => [
            fx,
            ...prev.filter((f) => f.fixture_id !== fx.fixture_id),
          ]);
          setUploadEntries((prev) =>
            prev.map((entry) =>
              entry.pending.id === item.id
                ? {
                    ...entry,
                    uploading: false,
                    attachmentKey: key,
                    attachment: att,
                  }
                : entry
            )
          );
        }
        if (uploadedList.length > 0) {
          setPendingAttachments(
            mergeUniqueAttachments(pendingAttachmentsRef.current, uploadedList)
          );
        }
      } catch (err) {
        const failedIds = new Set(created.map((c) => c.id));
        setUploadEntries((prev) => {
          const remaining: PendingUploadEntry[] = [];
          for (const entry of prev) {
            if (failedIds.has(entry.pending.id) && !entry.attachment) {
              if (entry.pending.previewUrl) {
                URL.revokeObjectURL(entry.pending.previewUrl);
              }
            } else {
              remaining.push(entry);
            }
          }
          return remaining;
        });
        setUploadError(err instanceof Error ? err.message : String(err));
      }
    },
    [projectId, suiteId, disabled, streaming, setPendingAttachments]
  );

  const handleRemovePendingFile = useCallback(
    (pendingId: string) => {
      if (disabled || streaming) return;
      const target = uploadEntriesRef.current.find(
        (e) => e.pending.id === pendingId
      );
      if (target?.pending.previewUrl) {
        URL.revokeObjectURL(target.pending.previewUrl);
      }
      setUploadEntries((prev) =>
        prev.filter((e) => e.pending.id !== pendingId)
      );
      if (target?.attachmentKey) {
        setPendingAttachments(
          pendingAttachmentsRef.current.filter(
            (att) => attachmentKey(att) !== target.attachmentKey
          )
        );
      }
    },
    [disabled, streaming, setPendingAttachments]
  );

  const handleRemoveExternalAttachment = useCallback(
    (keyToRemove: string) => {
      setPendingAttachments(
        pendingAttachmentsRef.current.filter(
          (att) => attachmentKey(att) !== keyToRemove
        )
      );
    },
    [setPendingAttachments]
  );

  // Compute active @mention query
  const activeMention: ActiveAtMention | null = useMemo(() => {
    if (disabled || !hasEndpoint || streaming) return null;
    const found = findActiveAtMention(input, cursorPos);
    if (!found) return null;
    if (dismissedMentionStart === found.start) return null;
    return found;
  }, [input, cursorPos, disabled, hasEndpoint, streaming, dismissedMentionStart]);

  const mentionOptions: MentionOption[] = useMemo(() => {
    if (!activeMention) return [];
    const q = activeMention.query.trim();
    const ql = q.toLowerCase();
    const opts: MentionOption[] = [];

    const parsedUri = parseUriAttachment(q);
    if (parsedUri) {
      opts.push({
        kind: "uri",
        id: `uri:${parsedUri.gcs_uri}`,
        uri: parsedUri.gcs_uri || q,
        attachment: parsedUri,
      });
    }

    const matchingFixtures = fixtures
      .filter((fx) => {
        if (!ql) return true;
        return (
          fx.name.toLowerCase().includes(ql) ||
          fx.fixture_id.toLowerCase().includes(ql)
        );
      })
      .slice(0, 12);

    for (const fx of matchingFixtures) {
      opts.push({
        kind: "fixture",
        id: `fx:${fx.fixture_id}`,
        fixture: fx,
      });
    }
    return opts;
  }, [activeMention, fixtures]);

  useEffect(() => {
    setMentionIdx(0);
  }, [activeMention?.start, activeMention?.query]);

  const applyMentionOption = useCallback(
    (option: MentionOption) => {
      if (!activeMention) return;
      const att: EvalAttachment =
        option.kind === "uri"
          ? option.attachment
          : {
              name: option.fixture.name,
              mime_type: option.fixture.mime_type,
              fixture_id: option.fixture.fixture_id,
              url: option.fixture.url,
              size_bytes: option.fixture.size_bytes,
            };

      const nextAttachments = mergeUniqueAttachments(pendingAttachments, [att]);
      setPendingAttachments(nextAttachments);

      const before = input.slice(0, activeMention.start);
      const after = input.slice(activeMention.end);
      const joined = `${before}${after.replace(/^[ \t]+/, "")}`;
      setInput(joined);
      setDismissedMentionStart(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          const nextPos = before.length;
          el.setSelectionRange(nextPos, nextPos);
          setCursorPos(nextPos);
        }
      });
    },
    [activeMention, input, pendingAttachments, setPendingAttachments]
  );

  const uploadingCount = useMemo(
    () => uploadEntries.filter((e) => e.uploading).length,
    [uploadEntries]
  );

  // Separate PendingFile items (shown with PendingAttachmentStrip) from restored / @-mentioned attachments
  const localPendingFiles = useMemo(
    () => uploadEntries.map((e) => e.pending),
    [uploadEntries]
  );

  const localUploadedKeys = useMemo(() => {
    const s = new Set<string>();
    for (const entry of uploadEntries) {
      if (entry.attachmentKey) s.add(entry.attachmentKey);
    }
    return s;
  }, [uploadEntries]);

  const externalAttachments = useMemo(
    () =>
      pendingAttachments.filter(
        (att) => !localUploadedKeys.has(attachmentKey(att))
      ),
    [pendingAttachments, localUploadedKeys]
  );

  const submitPrompt = useCallback(() => {
    const { cleanedText, extracted } = extractInlineUriAttachments(input);
    const mergedAttachments = mergeUniqueAttachments(
      pendingAttachments,
      extracted
    );

    if (
      (!cleanedText && mergedAttachments.length === 0) ||
      streaming ||
      uploadingCount > 0 ||
      disabled ||
      !hasEndpoint
    ) {
      return;
    }

    const rawTrimmed = input.trim();
    if (rawTrimmed) {
      setHistory((prev) =>
        prev[prev.length - 1] === rawTrimmed ? prev : [...prev.slice(-49), rawTrimmed]
      );
    }
    setHistoryIndex(-1);
    setDismissedMentionStart(null);
    const attsToSend =
      mergedAttachments.length > 0 ? mergedAttachments : undefined;
    setInput("");
    setCursorPos(0);
    if (pendingAttachments.length > 0) {
      setPendingAttachments([]);
    }
    clearAllUploadEntries();
    setUploadError(null);
    onSend(cleanedText, attsToSend);
  }, [
    input,
    pendingAttachments,
    streaming,
    uploadingCount,
    disabled,
    hasEndpoint,
    setPendingAttachments,
    clearAllUploadEntries,
    onSend,
  ]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (activeMention && mentionOptions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIdx((prev) => (prev + 1) % mentionOptions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIdx(
          (prev) => (prev - 1 + mentionOptions.length) % mentionOptions.length
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const selected = mentionOptions[mentionIdx] || mentionOptions[0];
        if (selected) applyMentionOption(selected);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedMentionStart(activeMention.start);
        return;
      }
    } else if (activeMention && e.key === "Escape") {
      e.preventDefault();
      setDismissedMentionStart(activeMention.start);
      return;
    }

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
        const val = history[nextIdx] || "";
        setInput(val);
        setCursorPos(val.length);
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
          setCursorPos(0);
        } else {
          const nextIdx = historyIndex + 1;
          setHistoryIndex(nextIdx);
          const val = history[nextIdx] || "";
          setInput(val);
          setCursorPos(val.length);
        }
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!projectId || disabled || !hasEndpoint || streaming) return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      void handleDropOrPasteFiles(files);
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!projectId || disabled || !hasEndpoint || streaming) return;
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!projectId || disabled || !hasEndpoint || streaming) return;
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!projectId || disabled || !hasEndpoint || streaming) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    dragCounterRef.current = 0;
    setIsDraggingFiles(false);
    if (!projectId || disabled || !hasEndpoint || streaming) return;
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      void handleDropOrPasteFiles(files);
    }
  };

  const canSend =
    (Boolean(input.trim()) || pendingAttachments.length > 0) &&
    hasEndpoint &&
    !disabled &&
    uploadingCount === 0;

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

        <div
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative flex flex-col gap-2 rounded-xl border p-2.5 transition focus-within:border-solar-red focus-within:ring-2 focus-within:ring-solar-red/15 ${
            isDraggingFiles
              ? "border-dashed border-solar-red bg-solar-red/5 ring-2 ring-solar-red/20"
              : "border-bea-border bg-bea-surface-subtle"
          }`}
        >
          {/* @ Mention Fixture & gs:// URI Autocomplete Popover */}
          {activeMention && (
            <div
              role="listbox"
              aria-label="Mention project fixture or gs:// URI"
              className="absolute right-0 bottom-full left-0 z-30 mb-1.5 max-h-60 overflow-y-auto rounded-xl border border-bea-border bg-bea-card p-1.5 shadow-lg sm:max-w-lg"
            >
              <div className="flex items-center justify-between gap-2 border-b border-bea-border/70 px-2 pb-1.5 text-[11px] text-bea-text-secondary">
                <span className="inline-flex items-center gap-1 font-semibold text-bea-text-strong">
                  <AtSign className="size-3 shrink-0 text-solar-red" aria-hidden="true" />
                  <span>Attach Fixture or gs:// URI</span>
                </span>
                {fixturesLoading && (
                  <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
                )}
              </div>

              {mentionOptions.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-bea-text-secondary">
                  {activeMention.query
                    ? `No matching project fixtures for "${activeMention.query}". Paste a full gs://bucket/path or https:// URI to attach it.`
                    : "No uploaded fixtures yet. Drag files onto the composer or type @gs://bucket/file."}
                </div>
              ) : (
                <div className="mt-1 space-y-0.5">
                  {mentionOptions.map((opt, idx) => {
                    const isActive = idx === mentionIdx;
                    if (opt.kind === "uri") {
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyMentionOption(opt);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            isActive
                              ? "bg-solar-red/10 text-bea-text-strong"
                              : "hover:bg-bea-surface-subtle"
                          }`}
                        >
                          <span className="inline-flex min-w-0 items-center gap-2">
                            <Link2
                              className="size-3.5 shrink-0 text-bea-blue"
                              aria-hidden="true"
                            />
                            <span className="truncate font-mono text-bea-text-strong">
                              {opt.uri}
                            </span>
                          </span>
                          <span className="tag tag-neutral shrink-0 py-0 text-[10px]">
                            Attach URI
                          </span>
                        </button>
                      );
                    }
                    const fx = opt.fixture;
                    const fxAsAtt: EvalAttachment = {
                      name: fx.name,
                      mime_type: fx.mime_type,
                      fixture_id: fx.fixture_id,
                      url: fx.url,
                      size_bytes: fx.size_bytes,
                    };
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyMentionOption(opt);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                          isActive
                            ? "bg-solar-red/10 text-bea-text-strong"
                            : "hover:bg-bea-surface-subtle"
                        }`}
                      >
                        <span className="inline-flex min-w-0 items-center gap-2">
                          {getAttachmentIcon(fxAsAtt)}
                          <span className="truncate font-mono text-bea-text-strong">
                            {fx.name}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-bea-text-secondary tabular-nums">
                          {formatFileSize(fx.size_bytes)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Drag-over overlay hint */}
          {isDraggingFiles && (
            <div className="pointer-events-none flex items-center justify-center gap-2 rounded-lg border border-dashed border-solar-red/60 bg-bea-card/90 px-3 py-2 text-xs font-semibold text-solar-red">
              <Upload className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Drop files or images to upload &amp; attach to this turn</span>
            </div>
          )}

          {/* Dropped/pasted files rendered via @ag-workbench PendingAttachmentStrip */}
          {localPendingFiles.length > 0 && (
            <PendingAttachmentStrip
              files={localPendingFiles}
              onRemove={handleRemovePendingFile}
              className={`flex flex-wrap gap-2 border-b border-bea-border/60 px-1 pb-2 ${
                streaming || disabled ? "pointer-events-none opacity-65" : ""
              }`}
            />
          )}

          {/* Restored or @-mentioned attachments (fixtures / gs:// URIs) */}
          {externalAttachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-bea-border/60 px-1 pb-2">
              {externalAttachments.map((att, ai) => {
                const key = attachmentKey(att);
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
                    key={`${key}-${ai}`}
                    className="flex items-center gap-1.5 rounded-lg border border-bea-border bg-bea-card px-2 py-1 text-xs"
                  >
                    {imgUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={imgUrl}
                        alt={att.name}
                        className="size-6 rounded object-cover"
                      />
                    ) : (
                      getAttachmentIcon(att)
                    )}
                    <div className="min-w-0">
                      <div
                        title={att.gcs_uri || att.name}
                        className="max-w-[180px] truncate font-mono text-[11px] font-medium text-bea-text-strong"
                      >
                        {att.name}
                      </div>
                      {(typeof att.size_bytes === "number" || att.gcs_uri) && (
                        <div className="truncate text-[10px] text-bea-text-secondary">
                          {typeof att.size_bytes === "number"
                            ? formatFileSize(att.size_bytes)
                            : att.gcs_uri}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={streaming || disabled}
                      onClick={() => handleRemoveExternalAttachment(key)}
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
              const nextVal = e.target.value;
              const nextPos = e.target.selectionStart ?? nextVal.length;
              setInput(nextVal);
              setCursorPos(nextPos);
              setDismissedMentionStart(null);
              if (historyIndex !== -1) setHistoryIndex(-1);
            }}
            onClick={(e) => {
              setCursorPos(e.currentTarget.selectionStart ?? input.length);
            }}
            onKeyUp={(e) => {
              if (
                e.key !== "ArrowUp" &&
                e.key !== "ArrowDown" &&
                e.key !== "Enter" &&
                e.key !== "Escape" &&
                e.key !== "Tab"
              ) {
                setCursorPos(e.currentTarget.selectionStart ?? input.length);
              }
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              placeholder ||
              (!hasEndpoint
                ? "Configure suite endpoint to chat with target agent..."
                : streaming
                ? "Target agent is responding... (you can annotate earlier turns on the left)"
                : "Ask the target agent, drop/paste files, or type @ for fixtures / gs:// URIs... (Enter to send)")
            }
            aria-label="Prompt for target agent"
            className="w-full resize-none border-0 bg-transparent px-1.5 py-1 text-sm leading-relaxed text-bea-text-strong placeholder:text-bea-text-secondary focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bea-border/60 pt-2">
            <div className="flex min-w-0 items-center gap-2 text-[11px] text-bea-text-secondary">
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
              {uploadingCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-solar-red">
                  <Loader2
                    className="size-3 shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                  <span>Uploading...</span>
                </span>
              ) : (
                projectId && (
                  <span className="hidden text-[10px] text-bea-text-secondary md:inline">
                    · Drop/paste files · @ fixtures / gs://
                  </span>
                )
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {turnsCount > 0 && (
                <button
                  type="button"
                  disabled={streaming || disabled}
                  onClick={() => {
                    setPendingAttachments([]);
                    clearAllUploadEntries();
                    setUploadError(null);
                    onResetSession();
                  }}
                  title="Clear current live session turns and reset agent session"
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
