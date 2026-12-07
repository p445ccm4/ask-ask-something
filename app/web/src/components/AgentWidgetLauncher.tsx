"use client";

import React from "react";
import type { BrowserIconStatus } from "@ag-workbench/utils/browserStatusIcon";

export const WIDGET_STATUS_DOT_CLASS: Record<BrowserIconStatus, string> = {
  idle: "bg-bea-emerald",
  running: "bg-solar-orange animate-pulse",
  unread: "bg-solar-red",
  failed: "bg-bea-burgundy",
};

export const WIDGET_STATUS_LABEL: Record<BrowserIconStatus, string> = {
  idle: "Ready",
  running: "Running...",
  unread: "New",
  failed: "Error",
};

interface AgentWidgetLauncherProps {
  title: string;
  status: BrowserIconStatus;
  onClick: () => void;
  onPrefetch?: () => void;
}

/**
 * Slim vertical right-edge tab anchored at the bottom-right corner when the
 * Ask[Project] widget is minimized, keeping bottom-bar actions unobstructed.
 */
export function AgentWidgetLauncher({
  title,
  status,
  onClick,
  onPrefetch,
}: AgentWidgetLauncherProps) {
  const label = `${title} (${WIDGET_STATUS_LABEL[status]})`;

  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      title={label}
      aria-label={`Open ${label}`}
      className="widget-shadow inline-flex cursor-pointer items-center gap-2 rounded-l-xl rounded-r-none border border-r-0 border-[var(--bea-border-strong)] bg-bea-card py-3 pr-2 pl-2 text-xs font-bold text-bea-text-strong transition-[padding,border-color,background-color] [writing-mode:vertical-rl] hover:border-solar-red hover:bg-bea-surface-subtle hover:pl-2.5"
    >
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full ${WIDGET_STATUS_DOT_CLASS[status]}`}
      />
      <span className="max-h-44 truncate leading-none">{title}</span>
    </button>
  );
}
