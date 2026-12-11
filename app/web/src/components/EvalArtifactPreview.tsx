"use client";

import React from "react";
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Presentation,
} from "lucide-react";
import { apiUrl } from "@/lib/basePath";
import type { EvalOutputArtifact, EvalTurnResult } from "@/lib/types";

interface EvalArtifactPreviewProps {
  rawResponse?: EvalTurnResult["raw_response"];
}

export function resolveArtifactWebUrl(url?: string | null): string {
  const val = (url || "").trim();
  if (!val) return "";
  if (
    val.startsWith("http://") ||
    val.startsWith("https://") ||
    val.startsWith("data:") ||
    val.startsWith("blob:")
  ) {
    return val;
  }
  return apiUrl(val);
}

function appendDownloadQuery(url: string): string {
  if (!url) return "";
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  return url.includes("?") ? `${url}&download=1` : `${url}?download=1`;
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== "number" || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function renderKindIcon(kind: string) {
  const k = kind.toLowerCase();
  if (k === "html") {
    return (
      <FileCode2 className="size-4 shrink-0 text-bea-blue" aria-hidden="true" />
    );
  }
  if (k === "pptx") {
    return (
      <Presentation
        className="size-4 shrink-0 text-solar-orange"
        aria-hidden="true"
      />
    );
  }
  if (k === "image") {
    return (
      <ImageIcon className="size-4 shrink-0 text-bea-teal" aria-hidden="true" />
    );
  }
  if (k === "xlsx" || k === "csv") {
    return (
      <FileSpreadsheet
        className="size-4 shrink-0 text-bea-emerald"
        aria-hidden="true"
      />
    );
  }
  return <FileText className="size-4 shrink-0 text-bea-blue" aria-hidden="true" />;
}

function canOpenInBrowser(kind: string): boolean {
  const k = kind.toLowerCase();
  return k === "html" || k === "image" || k === "pdf";
}

function ArtifactDownloadRow({ artifact }: { artifact: EvalOutputArtifact }) {
  const webUrl = resolveArtifactWebUrl(artifact.url);
  const downloadUrl = appendDownloadQuery(webUrl);
  const kind = (artifact.kind || "file").toLowerCase();
  const pptxInfo = artifact.pptx_inspection;
  const htmlInfo = artifact.html_inspection;
  const warnings = pptxInfo?.qa_warnings || [];
  const sizeLabel = formatBytes(artifact.size_bytes);
  const showOpen = Boolean(webUrl && !artifact.error && canOpenInBrowser(kind));

  return (
    <div className="overflow-hidden rounded-lg border border-bea-border bg-bea-surface-subtle">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {renderKindIcon(kind)}
          <span
            title={artifact.filename}
            className="min-w-0 truncate font-mono font-semibold text-bea-text-strong"
          >
            {artifact.filename}
          </span>
          <span className="tag tag-neutral font-mono text-[10px] uppercase">
            <span>{kind}</span>
          </span>

          {htmlInfo && htmlInfo.options.length > 0 && (
            <span className="tag tag-neutral font-mono text-[10px]">
              <span>
                {htmlInfo.options.length} option
                {htmlInfo.options.length === 1 ? "" : "s"}
              </span>
            </span>
          )}

          {pptxInfo && (
            <>
              <span className="tag tag-neutral font-mono text-[10px]">
                <span>{pptxInfo.slide_count} slides</span>
              </span>
              {pptxInfo.aspect_ratio && pptxInfo.aspect_ratio !== "unknown" && (
                <span className="tag tag-neutral font-mono text-[10px]">
                  <span>{pptxInfo.aspect_ratio}</span>
                </span>
              )}
              {warnings.length > 0 && (
                <span
                  title={warnings.join("\n")}
                  className="tag tag-warning text-[10px]"
                >
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {warnings.length} QA warning
                    {warnings.length === 1 ? "" : "s"}
                  </span>
                </span>
              )}
            </>
          )}

          {sizeLabel && (
            <span className="font-mono text-[11px] text-bea-text-secondary">
              {sizeLabel}
            </span>
          )}
        </div>

        {!artifact.error && webUrl && (
          <div className="flex shrink-0 items-center gap-1.5">
            {showOpen && (
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={`Open ${artifact.filename} in new tab`}
                className="btn btn-sm btn-secondary"
              >
                <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Open</span>
              </a>
            )}
            <a
              href={downloadUrl}
              download={artifact.filename}
              title={`Download ${artifact.filename}`}
              className="btn btn-sm btn-secondary"
            >
              <Download className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Download</span>
            </a>
          </div>
        )}
      </div>

      {artifact.error && (
        <div className="alert alert-danger mx-3 mb-2.5 items-start gap-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div>Failed to download file: {artifact.error}</div>
            {artifact.source_url && (
              <div className="mt-0.5 truncate font-mono text-[11px] opacity-80">
                {artifact.source_url}
              </div>
            )}
          </div>
        </div>
      )}

      {!artifact.error && artifact.inspection_error && (
        <div className="alert alert-warning mx-3 mb-2.5 items-start gap-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            Inspection warning: {artifact.inspection_error}
          </span>
        </div>
      )}
    </div>
  );
}

export function EvalArtifactPreview({ rawResponse }: EvalArtifactPreviewProps) {
  if (!rawResponse) return null;

  const artifacts = rawResponse.artifacts || [];
  if (artifacts.length === 0) return null;

  return (
    <div
      data-no-turn-toggle
      className="space-y-1.5 border-t border-bea-border pt-3"
    >
      {artifacts.map((art, idx) => (
        <ArtifactDownloadRow
          key={`${art.kind}-${art.filename}-${idx}`}
          artifact={art}
        />
      ))}
    </div>
  );
}
