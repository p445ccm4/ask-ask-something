"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AlertCircle, Check, Copy, Loader2 } from "lucide-react";
import { LinkifiedText } from "@ag-workbench/components/LinkifiedText";
import { ToolTimeline } from "@ag-workbench/components/ToolTimeline";
import {
  getRenderBlocks,
  resolveStreamingStatusLabel,
  shouldAutoOpenToolBlock,
} from "@ag-workbench/hooks/sessionState";
import type { ChatMessage } from "@ag-workbench/types";

const MarkdownContent = React.lazy(() =>
  import("@ag-workbench/components/MarkdownContent").then((m) => ({
    default: m.MarkdownContent,
  }))
);

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface EvalTranscriptCanvasProps {
  conversationKey: string;
  messages: ChatMessage[];
  streaming?: boolean;
  initialScrollPosition?: "top" | "bottom";
  hideLeftMargin?: boolean;
  renderLeftMargin: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderHeaderStart?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderHeaderEnd?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderFloatingActions?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderUserBody?: (msg: ChatMessage, idx: number) => React.ReactNode | undefined;
  renderAssistantEmpty?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderFooter?: (msg: ChatMessage, idx: number) => React.ReactNode;
  getAssistantBubbleClassName?: (msg: ChatMessage, idx: number) => string;
  renderEmptyState?: () => React.ReactNode;
}

const GRID_COLS_CLASS =
  "grid grid-cols-1 md:grid-cols-[248px_minmax(0,1fr)] lg:grid-cols-[276px_minmax(0,1fr)]";

export const TRANSCRIPT_FLOATING_ACTION_BTN_CLASS =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-bea-border bg-bea-card text-bea-text-secondary shadow-2xs transition opacity-0 enabled:cursor-pointer disabled:cursor-not-allowed hover:border-solar-red/40 hover:bg-bea-canvas hover:text-bea-text-strong group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-visible:opacity-100 group-hover/msg:disabled:opacity-40 group-focus-within/msg:disabled:opacity-40 [@media(hover:none)]:opacity-100";

const CopyMessageButton = React.memo(function CopyMessageButton({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = useCallback(async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  }, [text]);

  if (!text) return null;

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={copied ? "Copied!" : label}
      aria-label={copied ? "Copied!" : label}
      className={
        copied
          ? "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-bea-emerald/50 bg-bea-card text-bea-emerald opacity-100 shadow-2xs transition [@media(hover:none)]:opacity-100"
          : TRANSCRIPT_FLOATING_ACTION_BTN_CLASS
      }
    >
      {copied ? (
        <Check className="size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5 shrink-0" aria-hidden="true" />
      )}
    </button>
  );
});

const TranscriptTurnRow = React.memo(function TranscriptTurnRow({
  msg,
  idx,
  hideLeftMargin = false,
  leftMarginNode,
  headerStartNode,
  headerEndNode,
  floatingActionsNode,
  userBodyNode,
  assistantEmptyNode,
  footerNode,
  assistantBubbleClassName,
}: {
  msg: ChatMessage;
  idx: number;
  hideLeftMargin?: boolean;
  leftMarginNode: React.ReactNode;
  headerStartNode: React.ReactNode;
  headerEndNode: React.ReactNode;
  floatingActionsNode: React.ReactNode;
  userBodyNode?: React.ReactNode;
  assistantEmptyNode?: React.ReactNode;
  footerNode: React.ReactNode;
  assistantBubbleClassName: string;
}) {
  const isUser = msg.role === "user";
  const rowGridClass = hideLeftMargin ? "grid grid-cols-1" : GRID_COLS_CLASS;
  const hasCopy = Boolean(msg.content);

  if (isUser) {
    const hasUserGutter = hasCopy || Boolean(floatingActionsNode);
    const userGutter = hasUserGutter ? (
      <div className="flex shrink-0 flex-col justify-start pt-0.5">
        <div className="sticky top-2 flex flex-col items-center gap-1.5 md:top-9">
          {hasCopy && (
            <CopyMessageButton text={msg.content || ""} label="Copy prompt" />
          )}
          {floatingActionsNode}
        </div>
      </div>
    ) : null;

    return (
      <div data-msg-idx={idx} data-turn-msg-idx={idx} className={rowGridClass}>
        {/* Continuous Left Margin Gutter (empty spacer for user rows on desktop) */}
        {!hideLeftMargin && (
          <div
            aria-hidden="true"
            className="hidden bg-bea-canvas/85 md:block md:border-r md:border-dotted md:border-bea-border-strong"
          />
        )}

        {/* Right Main Conversation Canvas */}
        <div className="min-w-0 bg-bea-card px-4 pt-3.5 pb-1.5 sm:px-5">
          <div className="flex justify-end">
            <div
              className={`group/msg flex w-full min-w-0 items-stretch justify-end gap-1.5 ${
                hasUserGutter
                  ? "max-w-[min(calc(86%+2.125rem),calc(46rem+2.125rem),100%)]"
                  : "max-w-[min(86%,46rem)]"
              }`}
            >
              {userGutter}
              <div className="ag-white-on-solar min-w-0 flex-1 rounded-xl px-4 py-2.5 text-sm leading-relaxed shadow-xs">
                {(headerStartNode || headerEndNode) && (
                  <div className="mb-1.5 flex items-center justify-between gap-3 border-b border-white/20 pb-1.5 text-xs font-semibold text-white">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {headerStartNode}
                    </div>
                    {headerEndNode && (
                      <div className="flex shrink-0 items-center gap-1.5">
                        {headerEndNode}
                      </div>
                    )}
                  </div>
                )}

                {userBodyNode !== undefined ? (
                  userBodyNode
                ) : (
                  msg.content && (
                    <div className="whitespace-pre-wrap break-words">
                      <LinkifiedText
                        text={msg.content}
                        linkClassName="underline decoration-white/80 underline-offset-2 hover:decoration-white break-all"
                      />
                    </div>
                  )
                )}

                {footerNode}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Assistant row: M365/Google Workspace margin comment on left + bright main canvas on right (NO hover effects on assistant bubble)
  const renderBlocks = getRenderBlocks(msg);
  const hasTextContent =
    renderBlocks.some((b) => b.type === "text" && b.text.length > 0) ||
    Boolean(msg.content);
  const hasToolContent = renderBlocks.some(
    (b) => b.type === "tools" && b.events.length > 0
  );
  const hasAssistantGutter = hasCopy || Boolean(floatingActionsNode);
  const assistantGutter = hasAssistantGutter ? (
    <div className="flex shrink-0 flex-col justify-start pt-0.5">
      <div className="sticky top-2 flex flex-col items-center gap-1.5 md:top-9">
        {hasCopy && (
          <CopyMessageButton
            text={msg.content || ""}
            label="Copy agent response"
          />
        )}
        {floatingActionsNode}
      </div>
    </div>
  ) : null;

  return (
    <div data-msg-idx={idx} className={rowGridClass}>
      {/* Left Margin Comment Gutter */}
      {!hideLeftMargin && (
        <div className="relative order-2 bg-bea-canvas/85 px-3 pt-1 pb-3 md:order-1 md:border-r md:border-dotted md:border-bea-border-strong md:py-2.5">
          {leftMarginNode && (
            <>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-8 right-0 hidden w-3 border-t border-dotted border-bea-border-strong md:block"
              />
              {leftMarginNode}
            </>
          )}
        </div>
      )}

      {/* Right Main Agent Response Canvas (intentionally no hover visual effects) */}
      <div
        className={`min-w-0 bg-bea-card px-4 pt-1.5 pb-3.5 sm:px-5 md:py-2.5 ${
          hideLeftMargin ? "" : "order-1 md:order-2"
        }`}
      >
        <div className="group/msg flex min-w-0 items-stretch gap-1.5">
          <div
            className={`min-w-0 flex-1 rounded-xl border px-4 py-3 text-sm leading-relaxed text-bea-text-strong shadow-2xs ${
              assistantBubbleClassName || "border-bea-border bg-bea-card"
            }`}
          >
            {/* Header */}
            {(headerStartNode || headerEndNode) && (
              <div className="mb-2 flex min-h-[20px] flex-wrap items-center justify-between gap-2 text-xs text-bea-text-secondary">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {headerStartNode}
                </div>
                {headerEndNode && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    {headerEndNode}
                  </div>
                )}
              </div>
            )}

          {/* Tool calls + Markdown body */}
          {renderBlocks.map((block, bIdx) => {
            if (block.type === "tools") {
              return (
                <ToolTimeline
                  key={`tools-${bIdx}`}
                  events={block.events}
                  isStreaming={Boolean(msg.streaming)}
                  autoOpen={shouldAutoOpenToolBlock(
                    renderBlocks,
                    bIdx,
                    Boolean(msg.streaming)
                  )}
                />
              );
            }
            if (block.type !== "text") return null;
            return (
              <div key={`text-${bIdx}`}>
                <Suspense
                  fallback={
                    <div className="text-sm leading-relaxed whitespace-pre-wrap text-bea-text-primary">
                      {block.text}
                    </div>
                  }
                >
                  <MarkdownContent
                    content={block.text}
                    isStreaming={
                      Boolean(msg.streaming) && bIdx === renderBlocks.length - 1
                    }
                  />
                </Suspense>
              </div>
            );
          })}

          {msg.error && (
            <div className="my-2 rounded-lg border border-solar-red/40 bg-bea-coral/25 p-3 text-xs text-bea-burgundy">
              <LinkifiedText
                text={msg.error}
                className="whitespace-pre-wrap break-words"
                linkClassName="underline decoration-bea-burgundy/60 underline-offset-2 break-all"
              />
            </div>
          )}

          {msg.streaming && (
            <div className="mt-2 flex items-center gap-2 text-xs font-medium text-bea-text-secondary">
              {msg.reconnecting ? (
                <AlertCircle className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
              ) : (
                <Loader2 className="size-3.5 shrink-0 animate-spin text-solar-red" aria-hidden="true" />
              )}
              <span>
                {hasTextContent
                  ? msg.reconnecting
                    ? "Reconnecting stream..."
                    : "Streaming response..."
                  : resolveStreamingStatusLabel(msg)}
              </span>
            </div>
          )}

          {!hasTextContent && !hasToolContent && !msg.streaming && !msg.error && assistantEmptyNode}

          {footerNode}
          </div>
          {assistantGutter}
        </div>
      </div>
    </div>
  );
});

export function EvalTranscriptCanvas({
  conversationKey,
  messages,
  streaming = false,
  initialScrollPosition = "top",
  hideLeftMargin = false,
  renderLeftMargin,
  renderHeaderStart,
  renderHeaderEnd,
  renderFloatingActions,
  renderUserBody,
  renderAssistantEmpty,
  renderFooter,
  getAssistantBubbleClassName,
  renderEmptyState,
}: EvalTranscriptCanvasProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevKeyRef = useRef<string>("");
  const prevLenRef = useRef<number>(0);

  useIsomorphicLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const keyChanged = prevKeyRef.current !== conversationKey;
    const grew = messages.length > prevLenRef.current;
    prevKeyRef.current = conversationKey;
    prevLenRef.current = messages.length;

    if (keyChanged) {
      el.scrollTop = initialScrollPosition === "bottom" ? el.scrollHeight : 0;
      return;
    }

    if ((streaming || grew) && initialScrollPosition === "bottom") {
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distFromBottom < 220) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [conversationKey, messages.length, streaming, initialScrollPosition]);

  if (messages.length === 0 && renderEmptyState) {
    return (
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {renderEmptyState()}
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto bg-bea-card"
    >
      <div className="flex min-h-full flex-col">
        {/* Continuous Column Header Strip */}
        <div
          className={`sticky top-0 z-10 hidden border-b border-dotted border-bea-border-strong/80 ${
            hideLeftMargin
              ? "md:grid md:grid-cols-1"
              : "md:grid md:grid-cols-[248px_minmax(0,1fr)] lg:grid-cols-[276px_minmax(0,1fr)]"
          }`}
        >
          {!hideLeftMargin && (
            <div className="bg-bea-canvas/95 px-3 py-1.5 text-[10px] font-bold tracking-wide text-bea-text-secondary uppercase backdrop-blur-xs md:border-r md:border-dotted md:border-bea-border-strong">
              Expected &amp; AI Review
            </div>
          )}
          <div className="bg-bea-card/95 px-5 py-1.5 text-[10px] font-bold tracking-wide text-bea-text-secondary uppercase backdrop-blur-xs">
            Conversation &amp; Agent Output
          </div>
        </div>

        {/* Turn Rows */}
        <div className="flex flex-1 flex-col">
          {messages.map((msg, idx) => (
            <TranscriptTurnRow
              key={`${conversationKey}:${idx}:${msg.role}`}
              msg={msg}
              idx={idx}
              hideLeftMargin={hideLeftMargin}
              leftMarginNode={
                !hideLeftMargin && msg.role === "assistant"
                  ? renderLeftMargin(msg, idx)
                  : null
              }
              headerStartNode={
                renderHeaderStart ? renderHeaderStart(msg, idx) : null
              }
              headerEndNode={
                renderHeaderEnd ? renderHeaderEnd(msg, idx) : null
              }
              floatingActionsNode={
                renderFloatingActions ? renderFloatingActions(msg, idx) : null
              }
              userBodyNode={
                msg.role === "user" && renderUserBody
                  ? renderUserBody(msg, idx)
                  : undefined
              }
              assistantEmptyNode={
                msg.role === "assistant" && renderAssistantEmpty
                  ? renderAssistantEmpty(msg, idx)
                  : undefined
              }
              footerNode={renderFooter ? renderFooter(msg, idx) : null}
              assistantBubbleClassName={
                msg.role === "assistant" && getAssistantBubbleClassName
                  ? getAssistantBubbleClassName(msg, idx)
                  : ""
              }
            />
          ))}

          {/* Fill remaining vertical height so the dotted vertical gutter extends to bottom */}
          <div
            className={`${
              hideLeftMargin ? "grid grid-cols-1" : GRID_COLS_CLASS
            } flex-1`}
          >
            {!hideLeftMargin && (
              <div
                aria-hidden="true"
                className="hidden bg-bea-canvas/85 md:block md:border-r md:border-dotted md:border-bea-border-strong"
              />
            )}
            <div className="bg-bea-card" />
          </div>
        </div>
      </div>
    </div>
  );
}
