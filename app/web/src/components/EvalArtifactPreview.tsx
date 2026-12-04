"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Layers,
  Presentation,
  Wrench,
  XCircle,
} from "lucide-react";
import { apiUrl } from "@/lib/basePath";
import type {
  EvalOutputArtifact,
  EvalPptxInspection,
  EvalSlideImage,
  EvalTurnResult,
} from "@/lib/types";

interface EvalArtifactPreviewProps {
  rawResponse?: EvalTurnResult["raw_response"];
}

export function resolveArtifactWebUrl(url?: string | null): string {
  const val = (url || "").trim();
  if (!val) return "";
  if (val.startsWith("http://") || val.startsWith("https://") || val.startsWith("data:") || val.startsWith("blob:")) {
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

function safeJsonStringify(value: unknown, maxChars = 4000): string {
  try {
    const str = JSON.stringify(value, null, 2);
    if (!str) return "";
    return str.length > maxChars ? `${str.slice(0, maxChars)}\n... [truncated]` : str;
  } catch {
    return String(value);
  }
}

function HtmlArtifactCard({ artifact }: { artifact: EvalOutputArtifact }) {
  const slideImages = artifact.slide_images || [];
  const [viewMode, setViewMode] = useState<"iframe" | "images">(
    artifact.url ? "iframe" : "images"
  );
  const webUrl = resolveArtifactWebUrl(artifact.url);
  const downloadUrl = appendDownloadQuery(webUrl);

  return (
    <div className="overflow-hidden rounded-lg border border-bea-border bg-bea-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-border bg-bea-surface-subtle px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode2 className="size-4 shrink-0 text-bea-blue" aria-hidden="true" />
          <span className="truncate font-mono text-xs font-bold text-bea-text-strong">
            {artifact.filename}
          </span>
          <span className="tag tag-neutral text-[10px]">HTML Preview</span>
          {typeof artifact.size_bytes === "number" && artifact.size_bytes > 0 && (
            <span className="font-mono text-[11px] text-bea-text-secondary">
              {formatBytes(artifact.size_bytes)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {slideImages.length > 0 && webUrl && (
            <div className="tabs-list w-auto border-b-0" role="tablist" aria-label="HTML preview mode">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "iframe"}
                onClick={() => setViewMode("iframe")}
                className="tab-item px-2 py-1 text-[11px]"
              >
                <Eye className="size-3.5 shrink-0" aria-hidden="true" />
                <span>HTML Render</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "images"}
                onClick={() => setViewMode("images")}
                className="tab-item px-2 py-1 text-[11px]"
              >
                <ImageIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Slides ({slideImages.length})</span>
              </button>
            </div>
          )}

          {webUrl && (
            <>
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open HTML preview in new tab"
                className="btn btn-sm btn-secondary"
              >
                <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Open</span>
              </a>
              <a
                href={downloadUrl}
                download={artifact.filename}
                title="Download HTML file"
                className="btn btn-sm btn-secondary"
              >
                <Download className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Download</span>
              </a>
            </>
          )}
        </div>
      </div>

      {artifact.error ? (
        <div className="alert alert-danger m-3 items-start gap-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div>Failed to download HTML preview: {artifact.error}</div>
            {artifact.source_url && (
              <div className="mt-1 truncate font-mono text-[11px] opacity-80">
                {artifact.source_url}
              </div>
            )}
          </div>
        </div>
      ) : viewMode === "images" && slideImages.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2">
          {slideImages.map((img, i) => {
            const imgSrc = resolveArtifactWebUrl(img.url);
            return (
              <div
                key={`${img.filename}-${i}`}
                className="overflow-hidden rounded border border-bea-border bg-bea-canvas"
              >
                {imgSrc ? (
                  <a href={imgSrc} target="_blank" rel="noopener noreferrer" className="block">
                    <img
                      src={imgSrc}
                      alt={`Extracted HTML slide ${img.index ?? i + 1}`}
                      className="max-h-56 w-full bg-white object-contain"
                    />
                  </a>
                ) : null}
                <div className="flex items-center justify-between gap-2 border-t border-bea-border px-2.5 py-1.5 text-[11px] text-bea-text-secondary">
                  <span className="truncate font-mono">{img.filename}</span>
                  {img.width && img.height && (
                    <span className="shrink-0 font-mono">
                      {img.width}x{img.height}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : webUrl ? (
        <div className="bg-bea-canvas p-2">
          <iframe
            sandbox="allow-scripts"
            src={webUrl}
            title={`HTML Preview: ${artifact.filename}`}
            className="h-[420px] w-full rounded border border-bea-border bg-white"
          />
        </div>
      ) : (
        <div className="p-3 text-xs text-bea-text-secondary">
          No preview URL available.
        </div>
      )}
    </div>
  );
}

function PptxArtifactCard({
  artifact,
  verificationReceipt,
}: {
  artifact: EvalOutputArtifact;
  verificationReceipt?: Record<string, unknown>;
}) {
  const inspection: EvalPptxInspection | undefined = artifact.pptx_inspection;
  const renderedImages: EvalSlideImage[] = inspection?.rendered_images || [];
  const slides = inspection?.slides || [];
  const totalSlides = Math.max(slides.length, renderedImages.length, inspection?.slide_count || 0);

  const [tab, setTab] = useState<"slides" | "python">(
    totalSlides > 0 ? "slides" : "python"
  );
  const [activeIdx, setActiveIdx] = useState(0);

  const webUrl = resolveArtifactWebUrl(artifact.url);
  const downloadUrl = appendDownloadQuery(webUrl);
  const safeIdx = totalSlides > 0 ? Math.min(activeIdx, totalSlides - 1) : 0;
  const currentSlide = slides[safeIdx];
  const currentImage = renderedImages[safeIdx];
  const currentImgUrl = resolveArtifactWebUrl(currentImage?.url);
  const warnings = inspection?.qa_warnings || [];

  return (
    <div className="overflow-hidden rounded-lg border border-bea-border bg-bea-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-border bg-bea-surface-subtle px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Presentation className="size-4 shrink-0 text-solar-orange" aria-hidden="true" />
          <span className="truncate font-mono text-xs font-bold text-bea-text-strong">
            {artifact.filename}
          </span>
          {inspection && (
            <>
              <span className="tag tag-neutral font-mono text-[10px]">
                {inspection.slide_count} slides
              </span>
              <span className="tag tag-neutral font-mono text-[10px]">
                {inspection.aspect_ratio}
              </span>
              {warnings.length > 0 ? (
                <span className="tag tag-warning text-[10px]">
                  <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                  <span>{warnings.length} QA warning{warnings.length === 1 ? "" : "s"}</span>
                </span>
              ) : (
                <span className="tag tag-success text-[10px]">
                  <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
                  <span>QA clean</span>
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {inspection && (
            <div className="tabs-list w-auto border-b-0" role="tablist" aria-label="PowerPoint inspection tabs">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "slides"}
                onClick={() => setTab("slides")}
                className="tab-item px-2 py-1 text-[11px]"
              >
                <Layers className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Slides Preview</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "python"}
                onClick={() => setTab("python")}
                className="tab-item px-2 py-1 text-[11px]"
              >
                <Code2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Python Inspector</span>
              </button>
            </div>
          )}

          {webUrl && (
            <a
              href={downloadUrl}
              download={artifact.filename}
              title="Download .pptx presentation"
              className="btn btn-sm btn-primary"
            >
              <Download className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Download .pptx</span>
            </a>
          )}
        </div>
      </div>

      {artifact.error && (
        <div className="alert alert-danger m-3 items-start gap-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div>Failed to download PPTX: {artifact.error}</div>
            {artifact.source_url && (
              <div className="mt-1 truncate font-mono text-[11px] opacity-80">
                {artifact.source_url}
              </div>
            )}
          </div>
        </div>
      )}

      {artifact.inspection_error && (
        <div className="alert alert-warning m-3 items-start gap-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>OOXML inspection warning: {artifact.inspection_error}</span>
        </div>
      )}

      {inspection && tab === "slides" && (
        <div className="space-y-3 p-3">
          {totalSlides > 0 && (
            <>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={safeIdx <= 0}
                  onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                  className="btn btn-sm btn-secondary disabled:opacity-40"
                >
                  <ChevronLeft className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Prev</span>
                </button>
                <div className="min-w-0 flex-1 text-center">
                  <div className="font-mono text-xs font-bold text-bea-text-strong">
                    Slide {safeIdx + 1} / {totalSlides}
                  </div>
                  {currentSlide?.title && (
                    <div className="truncate text-xs text-bea-text-secondary">
                      {currentSlide.title}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={safeIdx >= totalSlides - 1}
                  onClick={() => setActiveIdx((i) => Math.min(totalSlides - 1, i + 1))}
                  className="btn btn-sm btn-secondary disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                </button>
              </div>

              {currentImgUrl ? (
                <div className="overflow-hidden rounded border border-bea-border bg-bea-canvas">
                  <a href={currentImgUrl} target="_blank" rel="noopener noreferrer" className="block">
                    <img
                      src={currentImgUrl}
                      alt={`Slide ${safeIdx + 1}: ${currentSlide?.title || artifact.filename}`}
                      className="mx-auto max-h-[420px] w-full bg-white object-contain"
                    />
                  </a>
                </div>
              ) : currentSlide ? (
                <div className="rounded border border-bea-border bg-bea-surface-subtle p-3 text-xs">
                  <div className="font-semibold text-bea-text-strong">
                    {currentSlide.title || `Slide ${currentSlide.slide}`}
                  </div>
                  <div className="mt-1.5 whitespace-pre-wrap text-bea-text-primary">
                    {currentSlide.text || "(No text extracted)"}
                  </div>
                </div>
              ) : null}

              {currentSlide && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-bea-text-secondary">
                  <span className="font-mono">{currentSlide.shape_count} shapes</span>
                  <span>·</span>
                  <span className="font-mono">{currentSlide.word_count} words</span>
                  {currentSlide.tables?.length > 0 && (
                    <>
                      <span>·</span>
                      <span className="font-mono">{currentSlide.tables.length} tables</span>
                    </>
                  )}
                  {currentSlide.charts?.length > 0 && (
                    <>
                      <span>·</span>
                      <span className="font-mono">{currentSlide.charts.length} charts</span>
                    </>
                  )}
                  {currentImage?.renderer && (
                    <>
                      <span>·</span>
                      <span className="font-mono">renderer: {currentImage.renderer}</span>
                    </>
                  )}
                </div>
              )}

              {currentSlide?.qa_warnings && currentSlide.qa_warnings.length > 0 && (
                <div className="alert alert-warning items-start gap-2.5 text-xs">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <ul className="list-disc pl-4">
                    {currentSlide.qa_warnings.map((w, wi) => (
                      <li key={wi}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {totalSlides > 1 && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {Array.from({ length: totalSlides }).map((_, idx) => {
                    const thumbUrl = resolveArtifactWebUrl(renderedImages[idx]?.url);
                    const sTitle = slides[idx]?.title || `Slide ${idx + 1}`;
                    const hasWarn = (slides[idx]?.qa_warnings?.length || 0) > 0;
                    const active = idx === safeIdx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setActiveIdx(idx)}
                        title={sTitle}
                        className={`flex w-28 shrink-0 flex-col overflow-hidden rounded border text-left transition ${
                          active
                            ? "border-solar-red ring-1 ring-solar-red"
                            : "border-bea-border hover:border-solar-orange"
                        }`}
                      >
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt={`Thumbnail slide ${idx + 1}`}
                            className="h-16 w-full bg-white object-cover"
                          />
                        ) : (
                          <div className="flex h-16 w-full items-center justify-center bg-bea-surface-subtle font-mono text-[10px] text-bea-text-secondary">
                            Slide {idx + 1}
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-1 bg-bea-card px-1.5 py-1 text-[10px]">
                          <span className="truncate font-mono font-semibold text-bea-text-strong">
                            #{idx + 1}
                          </span>
                          {hasWarn && (
                            <AlertTriangle className="size-3 shrink-0 text-solar-orange" aria-hidden="true" />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {inspection && tab === "python" && (
        <div className="space-y-3 p-3 text-xs">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded border border-bea-border bg-bea-surface-subtle p-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Dimensions
              </div>
              <div className="font-mono font-bold text-bea-text-strong">
                {inspection.slide_width_in} x {inspection.slide_height_in} in ({inspection.aspect_ratio})
              </div>
            </div>
            <div className="rounded border border-bea-border bg-bea-surface-subtle p-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Elements
              </div>
              <div className="font-mono font-bold text-bea-text-strong">
                {inspection.media_count} img · {inspection.tables_count} tbl · {inspection.charts_count} ch
              </div>
            </div>
            <div className="rounded border border-bea-border bg-bea-surface-subtle p-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Overlaps
              </div>
              <div
                className={`font-mono font-bold ${
                  inspection.overlap_count > 0 ? "text-solar-red" : "text-bea-teal"
                }`}
              >
                {inspection.overlap_count}
              </div>
            </div>
            <div className="rounded border border-bea-border bg-bea-surface-subtle p-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Fonts
              </div>
              <div className="truncate font-mono font-semibold text-bea-text-strong" title={inspection.fonts.join(", ")}>
                {inspection.fonts.length > 0 ? inspection.fonts.join(", ") : "Default"}
              </div>
            </div>
          </div>

          {warnings.length > 0 && (
            <div className="alert alert-warning items-start gap-2.5 text-xs">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold">Programmatic QA Warnings ({warnings.length})</div>
                <ul className="list-disc pl-4">
                  {warnings.map((w, wi) => (
                    <li key={wi}>{w}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {verificationReceipt && Object.keys(verificationReceipt).length > 0 && (
            <div className="rounded border border-bea-border bg-bea-surface-subtle p-2.5">
              <div className="mb-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                Verification Receipt
              </div>
              <pre className="max-h-40 overflow-auto font-mono text-[11px] text-bea-text-primary">
                {safeJsonStringify(verificationReceipt, 2500)}
              </pre>
            </div>
          )}

          <div>
            <div className="mb-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
              Python OOXML Presentation Representation
            </div>
            <pre className="max-h-80 overflow-auto rounded border border-bea-border bg-bea-canvas p-3 font-mono text-[11px] leading-relaxed text-bea-text-strong">
              {inspection.python_repr || safeJsonStringify(inspection.slides, 6000)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export function EvalArtifactPreview({ rawResponse }: EvalArtifactPreviewProps) {
  const [toolsExpanded, setToolsExpanded] = useState(false);

  if (!rawResponse) return null;

  const toolCalls = rawResponse.tool_calls || [];
  const artifacts = rawResponse.artifacts || [];
  const assertionResults = rawResponse.assertion_results;
  const sessionSummary = rawResponse.session_state_summary;
  const stateDeltas = rawResponse.state_deltas || [];
  const verificationReceipt = rawResponse.verification_receipt;
  const authors = rawResponse.authors || [];

  const hasContent =
    toolCalls.length > 0 ||
    artifacts.length > 0 ||
    Boolean(assertionResults?.checks?.length) ||
    Boolean(sessionSummary && Object.keys(sessionSummary).length > 0) ||
    stateDeltas.length > 0 ||
    Boolean(verificationReceipt && Object.keys(verificationReceipt).length > 0);

  if (!hasContent) return null;

  const htmlArtifacts = artifacts.filter((a) => a.kind === "html");
  const pptxArtifacts = artifacts.filter((a) => a.kind === "pptx");
  const imageArtifacts = artifacts.filter((a) => a.kind === "image");
  const otherArtifacts = artifacts.filter(
    (a) => a.kind !== "html" && a.kind !== "pptx" && a.kind !== "image"
  );

  const sessionStateKeys = Array.isArray(sessionSummary?.state_keys)
    ? (sessionSummary?.state_keys as string[])
    : Object.keys(sessionSummary || {});

  return (
    <div data-no-turn-toggle className="space-y-3 border-t border-bea-border pt-3">
      {/* Deterministic Assertions */}
      {assertionResults && assertionResults.checks && assertionResults.checks.length > 0 && (() => {
        const checks = assertionResults.checks;
        const passedAll =
          assertionResults.passed ??
          assertionResults.passed_all ??
          checks.every((c) => c.passed);
        const passedCount =
          assertionResults.passed_count ??
          checks.filter((c) => c.passed).length;
        const totalCount = assertionResults.total_count ?? checks.length;
        return (
          <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-bea-text-strong">
                {passedAll ? (
                  <CheckCircle2 className="size-4 shrink-0 text-bea-emerald" aria-hidden="true" />
                ) : (
                  <XCircle className="size-4 shrink-0 text-solar-red" aria-hidden="true" />
                )}
                <span>Deterministic Assertions</span>
              </span>
              <span
                className={`tag font-mono text-[11px] ${
                  passedAll ? "tag-success" : "tag-danger"
                }`}
              >
                {passedCount}/{totalCount} passed
              </span>
            </div>
            <div className="space-y-1.5">
              {checks.map((chk, idx) => (
                <div
                  key={`${chk.name}-${idx}`}
                  className="flex items-start gap-2 rounded border border-bea-border bg-bea-card px-2.5 py-1.5 text-xs"
                >
                  {chk.passed ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-bea-emerald" aria-hidden="true" />
                  ) : (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
                  )}
                  <span className="shrink-0 font-mono font-semibold text-bea-text-strong">
                    {chk.name}
                  </span>
                  <span className="min-w-0 flex-1 text-bea-text-primary">{chk.detail}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* HTML Preview Mockups */}
      {htmlArtifacts.map((art, i) => (
        <HtmlArtifactCard key={`html-${art.filename}-${i}`} artifact={art} />
      ))}

      {/* PowerPoint Product Viewers */}
      {pptxArtifacts.map((art, i) => (
        <PptxArtifactCard
          key={`pptx-${art.filename}-${i}`}
          artifact={art}
          verificationReceipt={verificationReceipt}
        />
      ))}

      {/* Image Artifacts */}
      {imageArtifacts.length > 0 && (
        <div className="rounded-lg border border-bea-border bg-bea-card p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-bea-text-strong">
            <ImageIcon className="size-4 shrink-0 text-bea-teal" aria-hidden="true" />
            <span>Generated Images ({imageArtifacts.length})</span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3">
            {imageArtifacts.map((img, idx) => {
              const imgUrl = resolveArtifactWebUrl(img.url);
              return (
                <div
                  key={`img-${img.filename}-${idx}`}
                  className="overflow-hidden rounded border border-bea-border bg-bea-surface-subtle"
                >
                  {img.error ? (
                    <div className="p-2 text-xs text-solar-red">{img.error}</div>
                  ) : imgUrl ? (
                    <a href={imgUrl} target="_blank" rel="noopener noreferrer" className="block">
                      <img
                        src={imgUrl}
                        alt={img.filename}
                        className="h-36 w-full bg-white object-contain"
                      />
                    </a>
                  ) : null}
                  <div className="flex items-center justify-between gap-2 border-t border-bea-border px-2 py-1 text-[11px]">
                    <span className="truncate font-mono text-bea-text-strong">{img.filename}</span>
                    {imgUrl && (
                      <a
                        href={appendDownloadQuery(imgUrl)}
                        download={img.filename}
                        aria-label={`Download ${img.filename}`}
                        title={`Download ${img.filename}`}
                        className="link shrink-0"
                      >
                        <Download className="size-3.5 shrink-0" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Other Document Artifacts (PDF, DOCX, XLSX) */}
      {otherArtifacts.length > 0 && (
        <div className="space-y-1.5">
          {otherArtifacts.map((art, idx) => {
            const artUrl = resolveArtifactWebUrl(art.url);
            return (
              <div
                key={`doc-${art.filename}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-bea-border bg-bea-surface-subtle px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FileText className="size-4 shrink-0 text-bea-blue" aria-hidden="true" />
                  <span className="truncate font-mono font-semibold text-bea-text-strong">
                    {art.filename}
                  </span>
                  <span className="tag tag-neutral font-mono text-[10px] uppercase">
                    {art.kind}
                  </span>
                  {typeof art.size_bytes === "number" && art.size_bytes > 0 && (
                    <span className="font-mono text-[11px] text-bea-text-secondary">
                      {formatBytes(art.size_bytes)}
                    </span>
                  )}
                </div>
                {art.error ? (
                  <span className="text-solar-red">{art.error}</span>
                ) : (
                  artUrl && (
                    <a
                      href={appendDownloadQuery(artUrl)}
                      download={art.filename}
                      className="btn btn-sm btn-secondary"
                    >
                      <Download className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>Download</span>
                    </a>
                  )
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Tool Calls & Session State Logs */}
      {(toolCalls.length > 0 ||
        Boolean(sessionSummary && Object.keys(sessionSummary).length > 0) ||
        stateDeltas.length > 0) && (
        <div className="overflow-hidden rounded-lg border border-bea-border bg-bea-surface-subtle">
          <button
            type="button"
            onClick={() => setToolsExpanded((v) => !v)}
            aria-expanded={toolsExpanded}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-bea-text-strong hover:bg-bea-card/60"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Wrench className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
              <span>Tool Calls &amp; Session State Logs</span>
              {toolCalls.length > 0 && (
                <span className="tag tag-neutral font-mono text-[10px]">
                  {toolCalls.length} tool call{toolCalls.length === 1 ? "" : "s"}
                </span>
              )}
              {sessionStateKeys.length > 0 && (
                <span className="tag tag-neutral font-mono text-[10px]">
                  <Database className="size-3 shrink-0" aria-hidden="true" />
                  <span>{sessionStateKeys.length} state keys</span>
                </span>
              )}
              {authors.length > 0 && (
                <span className="font-mono text-[11px] text-bea-text-secondary">
                  agents: {authors.join(", ")}
                </span>
              )}
            </div>
            {toolsExpanded ? (
              <ChevronDown className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
            )}
          </button>

          {toolsExpanded && (
            <div className="space-y-3 border-t border-bea-border bg-bea-card p-3 text-xs">
              {toolCalls.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                    Tool Calls ({toolCalls.length})
                  </div>
                  {toolCalls.map((tc, idx) => (
                    <div
                      key={`${tc.name}-${tc.id || idx}`}
                      className="rounded border border-bea-border bg-bea-surface-subtle p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-bold text-bea-text-strong">
                          {idx + 1}. {tc.name}
                        </span>
                        {tc.author && (
                          <span className="tag tag-neutral font-mono text-[10px]">
                            {tc.author}
                          </span>
                        )}
                      </div>
                      {tc.args && Object.keys(tc.args).length > 0 && (
                        <div className="mt-1.5">
                          <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                            Args
                          </div>
                          <pre className="mt-0.5 max-h-36 overflow-auto rounded border border-bea-border bg-bea-canvas p-2 font-mono text-[11px] text-bea-text-primary">
                            {safeJsonStringify(tc.args, 2000)}
                          </pre>
                        </div>
                      )}
                      {tc.response !== undefined && tc.response !== null && (
                        <div className="mt-1.5">
                          <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                            Response
                          </div>
                          <pre className="mt-0.5 max-h-36 overflow-auto rounded border border-bea-border bg-bea-canvas p-2 font-mono text-[11px] text-bea-text-primary">
                            {safeJsonStringify(tc.response, 2000)}
                          </pre>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {sessionSummary && Object.keys(sessionSummary).length > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                    Session State Snapshot
                  </div>
                  <pre className="max-h-60 overflow-auto rounded border border-bea-border bg-bea-canvas p-2.5 font-mono text-[11px] text-bea-text-primary">
                    {safeJsonStringify(sessionSummary, 5000)}
                  </pre>
                </div>
              )}

              {stateDeltas.length > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                    Event State Deltas ({stateDeltas.length})
                  </div>
                  <pre className="max-h-48 overflow-auto rounded border border-bea-border bg-bea-canvas p-2.5 font-mono text-[11px] text-bea-text-primary">
                    {safeJsonStringify(stateDeltas, 3000)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
