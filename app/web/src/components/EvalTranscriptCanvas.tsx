"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Loader2,
} from "lucide-react";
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
  onToggleLeftMargin?: () => void;
  hasOuterLeftTab?: boolean;
  renderLeftMargin: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderHeaderStart?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderHeaderEnd?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderFloatingActions?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderUserBody?: (msg: ChatMessage, idx: number) => React.ReactNode | undefined;
  isEditingUserPrompt?: (msg: ChatMessage, idx: number) => boolean;
  renderAssistantEmpty?: (msg: ChatMessage, idx: number) => React.ReactNode;
  renderFooter?: (msg: ChatMessage, idx: number) => React.ReactNode;
  getAssistantBubbleClassName?: (msg: ChatMessage, idx: number) => string;
  renderEmptyState?: () => React.ReactNode;
}

function getTranscriptGridClass(
  hideLeftMargin: boolean,
  hasOuterLeftTab: boolean,
  hiddenOnMobile = false
): string {
  const display = hiddenOnMobile ? "hidden md:grid" : "grid grid-cols-1";
  const cols = hideLeftMargin
    ? "md:grid-cols-[0px_minmax(0,1fr)] lg:grid-cols-[0px_minmax(0,1fr)]"
    : hasOuterLeftTab
    ? "md:grid-cols-[276px_minmax(0,1fr)] lg:grid-cols-[304px_minmax(0,1fr)]"
    : "md:grid-cols-[248px_minmax(0,1fr)] lg:grid-cols-[276px_minmax(0,1fr)]";
  return `${display} transition-[grid-template-columns] duration-200 ease-out motion-reduce:transition-none ${cols}`;
}

function isCollapsiblePrompt(content?: string): boolean {
  if (!content) return false;
  return content.length > 180 || content.split("\n").length > 3;
}

export const TRANSCRIPT_FLOATING_ACTION_BTN_CLASS =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-bea-border bg-bea-card text-bea-text-secondary shadow-2xs transition opacity-0 enabled:cursor-pointer disabled:cursor-not-allowed hover:border-solar-red/40 hover:bg-bea-surface-subtle hover:text-bea-text-strong group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-visible:opacity-100 group-hover/msg:disabled:opacity-40 group-focus-within/msg:disabled:opacity-40 [@media(hover:none)]:opacity-100";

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
  hasOuterLeftTab = false,
  hasMarginToggle = false,
  animateEnter = false,
  leftMarginNode,
  headerStartNode,
  headerEndNode,
  floatingActionsNode,
  userBodyNode,
  isEditingPrompt = false,
  assistantEmptyNode,
  footerNode,
  assistantBubbleClassName,
}: {
  msg: ChatMessage;
  idx: number;
  hideLeftMargin?: boolean;
  hasOuterLeftTab?: boolean;
  hasMarginToggle?: boolean;
  animateEnter?: boolean;
  leftMarginNode: React.ReactNode;
  headerStartNode: React.ReactNode;
  headerEndNode: React.ReactNode;
  floatingActionsNode: React.ReactNode;
  userBodyNode?: React.ReactNode;
  isEditingPrompt?: boolean;
  assistantEmptyNode?: React.ReactNode;
  footerNode: React.ReactNode;
  assistantBubbleClassName: string;
}) {
  const [promptExpanded, setPromptExpanded] = useState(false);

  const isUser = msg.role === "user";
  const rowGridClass = `${getTranscriptGridClass(hideLeftMargin, hasOuterLeftTab)}${
    animateEnter ? " ag-animate-msg-enter" : ""
  }`;
  const hasCopy = Boolean(msg.content);

  const rightColPaddingClass = hideLeftMargin
    ? "pr-4 pl-11 sm:pr-5 sm:pl-11"
    : hasMarginToggle
    ? "px-4 md:pr-5 md:pl-11"
    : "px-4 sm:px-5";

  if (isUser) {
    const hasUserGutter = hasCopy || Boolean(floatingActionsNode);
    const canTogglePrompt =
      !isEditingPrompt && isCollapsiblePrompt(msg.content);
    const clampPrompt = canTogglePrompt && !promptExpanded;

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
        <div
          aria-hidden="true"
          className={`hidden overflow-hidden bg-bea-canvas transition-opacity duration-200 ease-out motion-reduce:transition-none md:block ${
            hideLeftMargin
              ? "pointer-events-none border-r-0 opacity-0"
              : "opacity-100 md:border-r md:border-dotted md:border-bea-border-strong"
          }`}
        />

        {/* Right Main Conversation Canvas */}
        <div
          className={`min-w-0 bg-bea-canvas pt-3.5 pb-1.5 transition-[padding] duration-200 ease-out motion-reduce:transition-none ${rightColPaddingClass}`}
        >
          <div className="flex justify-end">
            <div
              className={`group/msg flex w-full min-w-0 items-stretch justify-end gap-1.5 ${
                hasUserGutter
                  ? "max-w-[min(calc(86%+2.125rem),calc(46rem+2.125rem),100%)]"
                  : "max-w-[min(86%,46rem)]"
              }`}
            >
              {userGutter}
              {/* Tier 2 Recessed User Bubble (Design D: muted surface, no shadow, clamped by default) */}
              <div className="min-w-0 flex-1 rounded-xl border border-bea-border bg-bea-surface-subtle px-4 py-2.5 text-xs leading-relaxed text-bea-text-secondary">
                {(headerStartNode || headerEndNode || canTogglePrompt) && (
                  <div className="mb-1.5 flex items-center justify-between gap-3 border-b border-bea-border/70 pb-1.5 text-[11px] font-semibold text-bea-text-secondary">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {headerStartNode}
                    </div>
                    {(headerEndNode || canTogglePrompt) && (
                      <div className="flex shrink-0 items-center gap-1.5">
                        {headerEndNode}
                        {canTogglePrompt && (
                          <button
                            type="button"
                            onClick={() => setPromptExpanded((prev) => !prev)}
                            aria-expanded={promptExpanded}
                            aria-label={
                              promptExpanded ? "Collapse prompt" : "Expand prompt"
                            }
                            title={
                              promptExpanded ? "Collapse prompt" : "Expand prompt"
                            }
                            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-bea-text-secondary transition hover:bg-bea-border/50 hover:text-bea-text-strong"
                          >
                            {promptExpanded ? (
                              <ChevronUp
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            ) : (
                              <ChevronDown
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div
                  className={
                    clampPrompt ? "line-clamp-3 overflow-hidden" : ""
                  }
                >
                  {userBodyNode !== undefined ? (
                    userBodyNode
                  ) : (
                    msg.content && (
                      <div className="whitespace-pre-wrap break-words">
                        <LinkifiedText
                          text={msg.content}
                          linkClassName="underline decoration-bea-text-secondary/60 underline-offset-2 hover:text-bea-text-strong break-all"
                        />
                      </div>
                    )
                  )}
                </div>

                {footerNode}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Assistant row (Tier 1 Focal Agent Result: elevated pure white card, no top accent line)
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
      <div
        inert={hideLeftMargin}
        aria-hidden={hideLeftMargin || undefined}
        className={`relative order-2 min-w-0 overflow-hidden bg-bea-canvas transition-[opacity,padding,border-color] duration-200 ease-out motion-reduce:transition-none md:order-1 ${
          hideLeftMargin
            ? "pointer-events-none max-h-0 border-r-0 p-0 opacity-0 md:max-h-none md:py-2.5"
            : `px-3 pt-1 pb-3 opacity-100 md:border-r md:border-dotted md:border-bea-border-strong md:py-2.5 ${
                hasOuterLeftTab ? "md:pr-3 md:pl-10" : ""
              }`
        }`}
      >
        {leftMarginNode && (
          <div className="relative md:w-[223px] lg:w-[251px]">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-[22px] -right-3 hidden w-3 border-t border-dotted border-bea-border-strong md:block"
            />
            {leftMarginNode}
          </div>
        )}
      </div>

      {/* Right Main Agent Response Canvas (Pure white elevated card with NO top accent line) */}
      <div
        className={`order-1 min-w-0 bg-bea-canvas pt-1.5 pb-3.5 transition-[padding] duration-200 ease-out motion-reduce:transition-none md:order-2 md:py-2.5 ${rightColPaddingClass}`}
      >
        <div className="group/msg flex min-w-0 items-stretch gap-1.5">
          <div
            className={`min-w-0 flex-1 rounded-xl border px-4 py-3.5 text-sm leading-relaxed text-bea-text-strong shadow-xs ${
              msg.streaming ? "ag-streaming-card " : ""
            }${assistantBubbleClassName || "border-bea-border bg-bea-card"}`}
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
              <div className="mt-2 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-medium text-bea-text-secondary">
                  {msg.reconnecting ? (
                    <AlertCircle className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
                  ) : (
                    <Loader2 className="size-3.5 shrink-0 animate-spin text-solar-red motion-reduce:animate-none" aria-hidden="true" />
                  )}
                  <span>
                    {hasTextContent
                      ? msg.reconnecting
                        ? "Reconnecting stream..."
                        : "Streaming response..."
                      : resolveStreamingStatusLabel(msg)}
                  </span>
                  {!msg.reconnecting && !hasTextContent && (
                    <span className="inline-flex items-center gap-1" aria-hidden="true">
                      <span className="eval-dot-bounce size-1.5 rounded-full bg-solar-orange" />
                      <span
                        className="eval-dot-bounce size-1.5 rounded-full bg-solar-orange"
                        style={{ animationDelay: "150ms" }}
                      />
                      <span
                        className="eval-dot-bounce size-1.5 rounded-full bg-solar-orange"
                        style={{ animationDelay: "300ms" }}
                      />
                    </span>
                  )}
                </div>
                {!hasTextContent && !hasToolContent && (
                  <div className="space-y-2 pt-0.5" aria-hidden="true">
                    <div className="eval-skeleton-line h-3 w-[88%]" />
                    <div className="eval-skeleton-line h-3 w-[72%]" />
                    <div className="eval-skeleton-line h-3 w-[48%]" />
                  </div>
                )}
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
  onToggleLeftMargin,
  hasOuterLeftTab = false,
  renderLeftMargin,
  renderHeaderStart,
  renderHeaderEnd,
  renderFloatingActions,
  renderUserBody,
  isEditingUserPrompt,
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

  // Unified Edge Tab for Expected Column: stays in same direction (rounded-r-xl border-l-0) with arrow-only icon
  const expectedEdgeTab = onToggleLeftMargin ? (
    <div
      className={`pointer-events-none absolute z-20 transition-[left,top] duration-200 ease-out motion-reduce:transition-none ${
        hideLeftMargin
          ? `left-0 ${hasOuterLeftTab ? "top-36" : "top-10"}`
          : `top-10 hidden md:block ${
              hasOuterLeftTab
                ? "md:left-[276px] lg:left-[304px]"
                : "md:left-[248px] lg:left-[276px]"
            }`
      }`}
    >
      <button
        type="button"
        onClick={onToggleLeftMargin}
        title={
          hideLeftMargin
            ? "Expand Expected & AI Review column"
            : "Collapse Expected & AI Review column"
        }
        aria-label={
          hideLeftMargin
            ? "Expand Expected & AI Review column"
            : "Collapse Expected & AI Review column"
        }
        aria-expanded={!hideLeftMargin}
        className="widget-shadow pointer-events-auto flex cursor-pointer flex-col items-center gap-2 rounded-r-xl rounded-l-none border border-l-0 border-[var(--bea-border-strong)] bg-bea-card py-3 pr-2 pl-2 text-xs font-bold text-bea-text-strong transition-[padding,border-color,background-color] hover:border-solar-red hover:bg-bea-surface-subtle hover:pr-2.5"
      >
        {hideLeftMargin ? (
          <ChevronRight
            className="size-3.5 shrink-0 text-solar-red"
            aria-hidden="true"
          />
        ) : (
          <ChevronLeft
            className="size-3.5 shrink-0 text-bea-text-secondary"
            aria-hidden="true"
          />
        )}
        <span className="block max-h-44 overflow-hidden leading-snug whitespace-nowrap text-ellipsis [writing-mode:vertical-rl]">
          Expected
        </span>
      </button>
    </div>
  ) : null;

  if (messages.length === 0 && renderEmptyState) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bea-canvas">
        {hideLeftMargin ? expectedEdgeTab : null}
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          {renderEmptyState()}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bea-canvas">
      {expectedEdgeTab}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto bg-bea-canvas"
      >
        <div className="flex min-h-full flex-col">
          {/* Continuous Column Header Strip */}
          <div
            className={`sticky top-0 z-10 border-b border-dotted border-bea-border-strong/80 ${getTranscriptGridClass(
              hideLeftMargin,
              hasOuterLeftTab,
              true
            )}`}
          >
            <div
              inert={hideLeftMargin}
              aria-hidden={hideLeftMargin || undefined}
              className={`flex min-w-0 items-center overflow-hidden bg-bea-canvas/95 py-1.5 backdrop-blur-xs transition-[opacity,padding,border-color] duration-200 ease-out motion-reduce:transition-none ${
                hideLeftMargin
                  ? "pointer-events-none border-r-0 px-0 opacity-0"
                  : `opacity-100 md:border-r md:border-dotted md:border-bea-border-strong ${
                      hasOuterLeftTab ? "pr-3 pl-10" : "px-3"
                    }`
              }`}
            >
              <div className="flex min-w-0 items-center gap-2 md:w-[223px] lg:w-[251px]">
                <span className="truncate text-[10px] font-bold tracking-wide text-bea-text-secondary uppercase">
                  AI Review &amp; Expected
                </span>
              </div>
            </div>
            <div
              className={`flex items-center bg-bea-canvas/95 py-1.5 text-[10px] font-bold tracking-wide text-bea-text-secondary uppercase backdrop-blur-xs transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
                hideLeftMargin || onToggleLeftMargin ? "pr-5 pl-11" : "px-5"
              }`}
            >
              Conversation &amp; Agent Result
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
                hasOuterLeftTab={hasOuterLeftTab}
                hasMarginToggle={Boolean(onToggleLeftMargin)}
                animateEnter={streaming}
                leftMarginNode={
                  msg.role === "assistant" ? renderLeftMargin(msg, idx) : null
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
                isEditingPrompt={
                  msg.role === "user" && isEditingUserPrompt
                    ? isEditingUserPrompt(msg, idx)
                    : false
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
              className={`${getTranscriptGridClass(
                hideLeftMargin,
                hasOuterLeftTab
              )} flex-1`}
            >
              <div
                aria-hidden="true"
                className={`hidden overflow-hidden bg-bea-canvas transition-opacity duration-200 ease-out motion-reduce:transition-none md:block ${
                  hideLeftMargin
                    ? "pointer-events-none border-r-0 opacity-0"
                    : "opacity-100 md:border-r md:border-dotted md:border-bea-border-strong"
                }`}
              />
              <div className="bg-bea-canvas" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
