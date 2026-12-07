"use client";

import React, { useMemo } from "react";
import { Maximize2, Minimize2, Minus } from "lucide-react";
import {
  AgentWorkbench,
  type AgentWorkbenchProps,
} from "@ag-workbench/components/AgentWorkbench";
import type {
  ConversationSummary,
  SessionRuntimeState,
} from "@ag-workbench/types";
import {
  deriveBrowserIconStatus,
  type BrowserIconStatus,
} from "@ag-workbench/utils/browserStatusIcon";
import {
  AgentWidgetLauncher,
  WIDGET_STATUS_DOT_CLASS,
  WIDGET_STATUS_LABEL,
} from "@/components/AgentWidgetLauncher";
import type { ProjectSummary } from "@/lib/types";

export type WidgetSize = "compact" | "expanded";

interface AgentWidgetProps {
  project: ProjectSummary | null;
  isOpen: boolean;
  widgetSize: WidgetSize;
  onOpen: () => void;
  onMinimize: () => void;
  onToggleSize: () => void;
  conversations: ConversationSummary[];
  activeConversationId: string;
  sessionStates: Record<string, SessionRuntimeState>;
  onClearUnread: () => void;
  workbenchProps: Omit<
    AgentWorkbenchProps,
    "isChatVisible" | "onClearUnread" | "workspaceId" | "workspaceName"
  >;
}

export function AgentWidget({
  project,
  isOpen,
  widgetSize,
  onOpen,
  onMinimize,
  onToggleSize,
  conversations,
  activeConversationId,
  sessionStates,
  onClearUnread,
  workbenchProps,
}: AgentWidgetProps) {
  const iconStatus = useMemo<BrowserIconStatus>(() => {
    return deriveBrowserIconStatus({
      activeConversationId,
      openTabIds: conversations.map((c) => c.conversation_id),
      sessionStates,
      streaming: workbenchProps.streaming,
    });
  }, [conversations, activeConversationId, sessionStates, workbenchProps.streaming]);

  const projectName = project?.name || "Project";
  const widgetTitle = `AI Assistant · ${projectName}`;

  return (
    <div
      className={`fixed bottom-5 z-40 flex flex-col items-end ${
        isOpen ? "right-5" : "right-0"
      }`}
    >
      {/* Minimized Right-Edge Launcher Tab */}
      {!isOpen && (
        <AgentWidgetLauncher
          title="AI Assistant"
          tooltipTitle={widgetTitle}
          status={iconStatus}
          onClick={() => {
            onOpen();
            onClearUnread();
          }}
        />
      )}

      {/* Always-mounted AgentWorkbench container (hidden via CSS when minimized so drafts/scroll/single icon controller stay alive) */}
      <div
        className={`widget-shadow flex flex-col overflow-hidden rounded-2xl border border-[var(--bea-border-strong)] bg-bea-card transition-all ${
          !isOpen
            ? "hidden"
            : widgetSize === "expanded"
            ? "h-[84vh] w-[min(760px,calc(100vw-2rem))]"
            : "h-[min(580px,calc(100vh-2.5rem))] w-[min(450px,calc(100vw-2rem))]"
        }`}
      >
        {/* Top Widget Chrome */}
        <div className="flex items-center justify-between gap-2 border-b border-bea-border bg-bea-surface-subtle px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`size-2.5 shrink-0 rounded-full ${WIDGET_STATUS_DOT_CLASS[iconStatus]}`}
              title={`Status: ${WIDGET_STATUS_LABEL[iconStatus]}`}
            />
            <span className="truncate text-xs leading-none font-bold text-bea-text-strong">
              {widgetTitle}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onToggleSize}
              title={
                widgetSize === "expanded"
                  ? "Compact size"
                  : "Expand drawer size"
              }
              aria-label={
                widgetSize === "expanded"
                  ? "Compact size"
                  : "Expand drawer size"
              }
              className="btn btn-sm btn-icon btn-ghost"
            >
              {widgetSize === "expanded" ? (
                <Minimize2 className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Maximize2 className="size-3.5 shrink-0" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onMinimize}
              title="Minimize widget"
              aria-label="Minimize widget"
              className="btn btn-sm btn-icon btn-ghost"
            >
              <Minus className="size-3.5 shrink-0" aria-hidden="true" />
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
