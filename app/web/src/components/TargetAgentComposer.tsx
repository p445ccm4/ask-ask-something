"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, RotateCcw, Send, Square } from "lucide-react";

export interface TargetAgentComposerProps {
  streaming: boolean;
  hasEndpoint: boolean;
  endpointLabel?: string;
  activeEnvLabel: string;
  suiteName?: string;
  turnsCount: number;
  disabled?: boolean;
  onSend: (question: string) => void;
  onStop: () => void;
  onResetSession: () => void;
}

export function TargetAgentComposer({
  streaming,
  hasEndpoint,
  endpointLabel,
  activeEnvLabel,
  suiteName,
  turnsCount,
  disabled = false,
  onSend,
  onStop,
  onResetSession,
}: TargetAgentComposerProps) {
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(40, el.scrollHeight))}px`;
  }, [input]);

  const submitPrompt = useCallback(() => {
    const trimmed = input.trim();
    if (!trimmed || streaming || disabled || !hasEndpoint) return;
    setHistory((prev) =>
      prev[prev.length - 1] === trimmed ? prev : [...prev.slice(-49), trimmed]
    );
    setHistoryIndex(-1);
    setInput("");
    onSend(trimmed);
  }, [input, streaming, disabled, hasEndpoint, onSend]);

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

  return (
    <div className="border-t border-bea-border bg-bea-card px-5 py-3">
      <div className="mx-auto max-w-5xl space-y-2">
        {!hasEndpoint && (
          <div className="alert alert-warning py-2 text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              No target agent endpoint is configured for this suite yet. Add an
              endpoint in Suite Settings before chatting in Playground.
            </span>
          </div>
        )}

        <div className="flex flex-col gap-2 rounded-xl border border-bea-border bg-bea-surface-subtle p-2.5 focus-within:border-solar-red focus-within:ring-2 focus-within:ring-solar-red/15">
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
            placeholder={
              !hasEndpoint
                ? "Configure suite endpoint to chat with target agent..."
                : streaming
                ? "Target agent is responding... (you can annotate earlier turns on the left)"
                : "Ask the target agent a question to capture a new eval turn... (Enter to send, Shift+Enter for newline)"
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
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {turnsCount > 0 && (
                <button
                  type="button"
                  disabled={streaming || disabled}
                  onClick={onResetSession}
                  title="Clear current Playground transcript and reset agent session"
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
                  disabled={!input.trim() || !hasEndpoint || disabled}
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
