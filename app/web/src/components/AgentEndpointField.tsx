"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Globe,
  Laptop,
  Loader2,
  Server,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { apiUrl } from "@/lib/basePath";
import {
  AUTH_MODE_LABELS,
  detectEndpointTarget,
  isRemoteTargetReadyForAutoResolve,
  REQUEST_FORMAT_LABELS,
  RESPONSE_MODE_LABELS,
  type EndpointTargetKind,
  type RemoteResolvedEndpoint,
} from "@/lib/endpointTarget";

export interface AgentEndpointFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  authOverride: string;
  requestOverride: string;
  responseOverride: string;
  sourceTarget?: string;
  displayName?: string;
  onChangeValue: (nextValue: string) => void;
  onChangeOverrides: (next: {
    authOverride: string;
    requestOverride: string;
    responseOverride: string;
  }) => void;
  onResolvedRemote?: (resolved: RemoteResolvedEndpoint) => void;
}

function renderKindIcon(kind: EndpointTargetKind) {
  switch (kind) {
    case "cloud_run":
      return <Cloud className="size-3.5 shrink-0" aria-hidden="true" />;
    case "local":
      return <Laptop className="size-3.5 shrink-0" aria-hidden="true" />;
    case "workbench":
      return <Server className="size-3.5 shrink-0" aria-hidden="true" />;
    case "vertex_agent_engine":
      return <Bot className="size-3.5 shrink-0" aria-hidden="true" />;
    case "gemini_enterprise":
      return <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />;
    case "invalid":
      return <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />;
    default:
      return <Globe className="size-3.5 shrink-0" aria-hidden="true" />;
  }
}

function getKindTagClass(kind: EndpointTargetKind): string {
  switch (kind) {
    case "cloud_run":
    case "vertex_agent_engine":
    case "gemini_enterprise":
      return "tag-success";
    case "local":
    case "workbench":
    case "custom_http":
      return "tag-neutral";
    case "invalid":
      return "tag-danger";
    default:
      return "tag-neutral";
  }
}

export function AgentEndpointField({
  label,
  value,
  placeholder = "Paste Cloud Run URL, Gemini Enterprise URL, Agent Engine ID, or localhost:8080/chat",
  authOverride,
  requestOverride,
  responseOverride,
  sourceTarget,
  displayName,
  onChangeValue,
  onChangeOverrides,
  onResolvedRemote,
}: AgentEndpointFieldProps) {
  const hasCustomOverride =
    authOverride !== "auto" ||
    requestOverride !== "auto" ||
    responseOverride !== "auto";
  const [advancedOpen, setAdvancedOpen] = useState(hasCustomOverride);
  const [resolving, setResolving] = useState(false);
  const [resolveResult, setResolveResult] =
    useState<RemoteResolvedEndpoint | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const lastResolvedTargetRef = useRef<string>("");
  const onResolvedRemoteRef = useRef(onResolvedRemote);
  onResolvedRemoteRef.current = onResolvedRemote;

  useEffect(() => {
    if (hasCustomOverride) {
      setAdvancedOpen(true);
    }
  }, [hasCustomOverride]);

  const detected = useMemo(() => detectEndpointTarget(value), [value]);

  const effectiveAuth =
    authOverride !== "auto" ? authOverride : detected.authMode;
  const effectiveReq =
    requestOverride !== "auto" ? requestOverride : detected.requestFormat;
  const effectiveResp =
    responseOverride !== "auto" ? responseOverride : detected.responseMode;

  const resolveRemoteTarget = useCallback(
    async (trimmed: string, signal?: AbortSignal) => {
      setResolving(true);
      setResolveError(null);
      try {
        const res = await fetch(apiUrl("/api/eval/resolve-endpoint"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target: trimmed, probe: true }),
          signal,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Failed to resolve endpoint target");
        }
        if (signal?.aborted) return;
        const resolved = data.resolved as RemoteResolvedEndpoint;
        lastResolvedTargetRef.current = trimmed;
        setResolveResult(resolved);
        onResolvedRemoteRef.current?.(resolved);
      } catch (err) {
        if (signal?.aborted) return;
        setResolveError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!signal?.aborted) {
          setResolving(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const trimmed = value.trim();
    setResolveError(null);
    if (!trimmed || !detected.supportsRemoteVerify) {
      setResolveResult(null);
      setResolving(false);
      if (!trimmed) lastResolvedTargetRef.current = "";
      return;
    }

    if (resolveResult && resolveResult.raw_target.trim() === trimmed) {
      return;
    }
    setResolveResult(null);

    const hasPersistedVerification = Boolean(
      displayName &&
        (!detected.needsRemoteResolution ||
          (sourceTarget && sourceTarget.trim() === trimmed))
    );
    if (hasPersistedVerification) {
      lastResolvedTargetRef.current = trimmed;
      return;
    }

    if (!isRemoteTargetReadyForAutoResolve(detected)) {
      setResolving(false);
      return;
    }

    if (lastResolvedTargetRef.current === trimmed) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void resolveRemoteTarget(trimmed, controller.signal);
    }, 550);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    value,
    detected,
    sourceTarget,
    displayName,
    resolveResult,
    resolveRemoteTarget,
  ]);

  const handleManualResolve = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    lastResolvedTargetRef.current = "";
    void resolveRemoteTarget(trimmed);
  };

  const isAlreadyVerified = Boolean(
    (resolveResult && resolveResult.raw_target.trim() === value.trim()) ||
      (displayName &&
        value.trim() &&
        (!detected.needsRemoteResolution ||
          (sourceTarget && sourceTarget.trim() === value.trim())))
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-semibold text-bea-text-strong">
          {label}
        </label>
        {hasCustomOverride && (
          <span className="tag tag-warning">
            <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Custom override</span>
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <input
          type="text"
          value={value}
          onChange={(e) => onChangeValue(e.target.value)}
          placeholder={placeholder}
          className="input input-sm min-w-0 flex-1 font-mono"
        />
        {value.trim() && (
          <button
            type="button"
            onClick={() => onChangeValue("")}
            title={`Clear ${label}`}
            aria-label={`Clear ${label}`}
            className="btn btn-sm btn-icon btn-ghost shrink-0"
          >
            <X className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        )}
        {value.trim() &&
          detected.supportsRemoteVerify &&
          (!isAlreadyVerified || Boolean(resolveError)) && (
            <button
              type="button"
              onClick={handleManualResolve}
              disabled={resolving}
              title={
                detected.needsRemoteResolution
                  ? "Resolve Gemini Enterprise agent to its underlying Vertex AI Reasoning Engine"
                  : "Verify Vertex AI Agent Engine and fetch agent display name"
              }
              className="btn btn-sm btn-secondary shrink-0"
            >
              {resolving ? (
                <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
              )}
              <span>
                {resolving
                  ? detected.needsRemoteResolution
                    ? "Resolving..."
                    : "Verifying..."
                  : resolveError
                  ? "Retry"
                  : detected.needsRemoteResolution
                  ? "Resolve"
                  : "Verify"}
              </span>
            </button>
          )}
      </div>

      {/* Auto-detected platform + pipeline summary */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className={`tag ${getKindTagClass(detected.targetKind)}`}>
            {renderKindIcon(detected.targetKind)}
            <span>{detected.label}</span>
          </span>

          {detected.targetKind !== "unconfigured" &&
            detected.targetKind !== "invalid" && (
              <span className="hint-text">
                {AUTH_MODE_LABELS[effectiveAuth] || effectiveAuth} ·{" "}
                {REQUEST_FORMAT_LABELS[effectiveReq] || effectiveReq} ·{" "}
                {RESPONSE_MODE_LABELS[effectiveResp] || effectiveResp}
              </span>
            )}

          {detected.targetKind === "unconfigured" && (
            <span className="hint-text">
              Supports Cloud Run, Gemini Enterprise, Vertex Agent Engine, Workbench, or localhost.
            </span>
          )}
        </div>

        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
          className="btn btn-sm btn-ghost shrink-0 text-bea-text-secondary"
        >
          <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Advanced</span>
          {advancedOpen ? (
            <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>
      </div>

      {detected.error && (
        <div className="alert alert-warning items-start gap-3 py-2 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{detected.error}</span>
        </div>
      )}

      {resolveError && (
        <div className="alert alert-danger items-start gap-3 py-2 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{resolveError}</span>
          <button
            type="button"
            onClick={() => setResolveError(null)}
            aria-label="Dismiss error"
            title="Dismiss error"
            className="btn btn-sm btn-icon btn-ghost shrink-0"
          >
            <X className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      )}

      {(resolveResult || ((sourceTarget || displayName) && value.trim())) &&
        !resolveError && (
          <div className="flex items-start gap-3 rounded-lg border border-bea-border bg-bea-surface-subtle px-3 py-2 text-xs text-bea-text-primary">
            <CheckCircle2
              className="mt-0.5 size-4 shrink-0 text-bea-emerald"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-semibold text-bea-text-strong">
                {resolveResult?.display_name || displayName
                  ? `Agent: ${resolveResult?.display_name || displayName}`
                  : resolveResult?.label || "Resolved Agent"}
              </div>
              {(resolveResult?.reasoning_engine_resource ||
                detected.reasoningEngineResource) && (
                <div className="hint-text truncate font-mono">
                  {resolveResult?.reasoning_engine_resource ||
                    detected.reasoningEngineResource}
                </div>
              )}
            </div>
          </div>
        )}

      {advancedOpen && (
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-bea-border bg-bea-surface-subtle p-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Auth Mode
            </label>
            <select
              value={authOverride}
              onChange={(e) =>
                onChangeOverrides({
                  authOverride: e.target.value,
                  requestOverride,
                  responseOverride,
                })
              }
              className="select select-sm"
            >
              <option value="auto">
                Auto ({detected.authLabel})
              </option>
              <option value="none">No Auth</option>
              <option value="gcloud-id-token">GCP ID Token (Cloud Run)</option>
              <option value="gcloud-access-token">GCP Access Token (Vertex AI)</option>
              <option value="bearer-env">Bearer Env</option>
              <option value="header-env">Header Env</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Request Format
            </label>
            <select
              value={requestOverride}
              onChange={(e) =>
                onChangeOverrides({
                  authOverride,
                  requestOverride: e.target.value,
                  responseOverride,
                })
              }
              className="select select-sm"
            >
              <option value="auto">
                Auto ({detected.requestLabel})
              </option>
              <option value="gemini-contents">Gemini Contents</option>
              <option value="adk-reasoning-engine">ADK Agent Engine</option>
              <option value="openai-messages">OpenAI Messages</option>
              <option value="simple-chat">Simple Chat</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Response Mode
            </label>
            <select
              value={responseOverride}
              onChange={(e) =>
                onChangeOverrides({
                  authOverride,
                  requestOverride,
                  responseOverride: e.target.value,
                })
              }
              className="select select-sm"
            >
              <option value="auto">
                Auto ({detected.responseLabel})
              </option>
              <option value="sse">SSE Stream</option>
              <option value="json">JSON</option>
              <option value="adk-stream">ADK Event Stream</option>
              <option value="adk-json">ADK JSON</option>
            </select>
          </div>
        </div>
      )}
    </div>
  );
}
