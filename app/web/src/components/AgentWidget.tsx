"use client";

import React, { useMemo } from "react";
import { Maximize2, Minimize2, Minus } from "lucide-react";
import {
  AgentWorkbench,
  deriveBrowserIconStatus,
  type AgentWorkbenchProps,
  type BrowserIconStatus,
  type ConversationSummary,
  type SessionRuntimeState,
} from "@ag-workbench/index";
import type { ProjectSummary } from "@/lib/types";

export type WidgetMode = "minimized" | "compact" | "expanded";

interface AgentWidgetProps {
  project: ProjectSummary | null;
  widgetMode: WidgetMode;
  onChangeWidgetMode: (mode: WidgetMode) => void;
  conversations: ConversationSummary[];
  activeConversationId: string;
  sessionStates: Record<string, SessionRuntimeState>;
  onClearUnread: () => void;
  workbenchProps: Omit<
    AgentWorkbenchProps,
    "isChatVisible" | "onClearUnread" | "workspaceId" | "workspaceName"
  >;
}

const DOT_COLOR_CLASS: Record<BrowserIconStatus, string> = {
  idle: "bg-bea-emerald",
  running: "bg-solar-orange animate-pulse",
  unread: "bg-solar-red",
  failed: "bg-bea-burgundy",
};

const STATUS_LABEL: Record<BrowserIconStatus, string> = {
  idle: "Ready",
  running: "Running...",
  unread: "New",
  failed: "Error",
};

export function AgentWidget({
  project,
  widgetMode,
  onChangeWidgetMode,
  conversations,
  activeConversationId,
  sessionStates,
  onClearUnread,
  workbenchProps,
}: AgentWidgetProps) {
  const isOpen = widgetMode !== "minimized";

  const iconStatus = useMemo<BrowserIconStatus>(() => {
    return deriveBrowserIconStatus({
      activeConversationId,
      openTabIds: conversations.map((c) => c.conversation_id),
      sessionStates,
      streaming: workbenchProps.streaming,
    });
  }, [conversations, activeConversationId, sessionStates, workbenchProps.streaming]);

  const projectName = project?.name || "Project";
  const widgetTitle = `Ask${projectName}`;

  return (
    <div className="fixed right-5 bottom-5 z-40 flex flex-col items-end">
      {/* Minimized Launcher Pill */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => {
            onChangeWidgetMode("compact");
            onClearUnread();
          }}
          title={`${widgetTitle} (${STATUS_LABEL[iconStatus]})`}
          className="widget-shadow inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--bea-border-strong)] bg-bea-card px-4 py-2.5 text-xs font-bold text-bea-text-strong transition hover:-translate-y-0.5 hover:border-solar-red"
        >
          <span
            className={`size-2.5 shrink-0 rounded-full ${DOT_COLOR_CLASS[iconStatus]}`}
          />
          <span className="leading-none">{widgetTitle}</span>
        </button>
      )}

      {/* Always-mounted AgentWorkbench container (hidden via CSS when minimized so drafts/scroll/single icon controller stay alive) */}
      <div
        className={`widget-shadow flex flex-col overflow-hidden rounded-2xl border border-[var(--bea-border-strong)] bg-bea-card transition-all ${
          !isOpen
            ? "hidden"
            : widgetMode === "expanded"
            ? "h-[84vh] w-[min(760px,calc(100vw-2rem))]"
            : "h-[min(580px,calc(100vh-2.5rem))] w-[min(450px,calc(100vw-2rem))]"
        }`}
      >
        {/* Top Widget Chrome */}
        <div className="flex items-center justify-between gap-2 border-b border-bea-border bg-bea-surface-subtle px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`size-2.5 shrink-0 rounded-full ${DOT_COLOR_CLASS[iconStatus]}`}
              title={`Status: ${STATUS_LABEL[iconStatus]}`}
            />
            <span className="truncate text-xs leading-none font-bold text-bea-text-strong">
              {widgetTitle}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() =>
                onChangeWidgetMode(
                  widgetMode === "expanded" ? "compact" : "expanded"
                )
              }
              title={
                widgetMode === "expanded"
                  ? "Compact size"
                  : "Expand drawer size"
              }
              aria-label={
                widgetMode === "expanded"
                  ? "Compact size"
                  : "Expand drawer size"
              }
              className="btn btn-sm btn-icon btn-ghost"
            >
              {widgetMode === "expanded" ? (
                <Minimize2 className="size-3.5 shrink-0" />
              ) : (
                <Maximize2 className="size-3.5 shrink-0" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onChangeWidgetMode("minimized")}
              title="Minimize widget"
              aria-label="Minimize widget"
              className="btn btn-sm btn-icon btn-ghost"
            >
              <Minus className="size-3.5 shrink-0" />
            </button>
          </div>
        </div>

        {/* Embedded Antigravity Workbench */}
        <div className="min-h-0 flex-1 overflow-hidden">
          <AgentWorkbench
            {...workbenchProps}
            workspaceId={project?.id || ""}
            workspaceName={projectName}
            isChatVisible={isOpen}
            onClearUnread={onClearUnread}
          />
        </div>
      </div>
    </div>
  );
}
