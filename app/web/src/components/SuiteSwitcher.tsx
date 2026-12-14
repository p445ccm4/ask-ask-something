"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  FileSpreadsheet,
  Layers,
  Plus,
  Settings2,
} from "lucide-react";
import type { EvalActiveSuiteMeta, EvalSuiteSummary } from "@/lib/types";

export interface SuiteSwitcherProps {
  suites: EvalSuiteSummary[];
  activeSuite: EvalActiveSuiteMeta | null;
  activeSuiteId: string;
  disabled?: boolean;
  className?: string;
  onSelectSuite: (suiteId: string) => void;
  onOpenCreateSuite: () => void;
  onOpenImportXlsx: () => void;
  onOpenEditSuite?: (suiteId: string) => void;
}

export function SuiteSwitcher({
  suites,
  activeSuite,
  activeSuiteId,
  disabled = false,
  className = "",
  onSelectSuite,
  onOpenCreateSuite,
  onOpenImportXlsx,
  onOpenEditSuite,
}: SuiteSwitcherProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const currentId = activeSuite?.id || activeSuiteId;
  const activeSummary =
    suites.find((s) => s.id === currentId) || null;
  const displayName = activeSuite?.name || activeSummary?.name || "No Test Set";

  return (
    <div
      ref={containerRef}
      className={`relative inline-flex min-w-0 items-center ${className}`}
    >
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={
          suites.length > 1
            ? `${displayName} — click to switch or manage test sets (${suites.length})`
            : `${displayName} — manage test sets`
        }
        className={`inline-flex min-h-[var(--control-height-sm)] max-w-full min-w-0 flex-1 items-center justify-between gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1 text-left transition ${
          open
            ? "border-solar-red/45 bg-bea-surface-subtle text-bea-text-strong"
            : "border-bea-border bg-bea-card text-bea-text-strong hover:border-bea-border-strong hover:bg-bea-surface-subtle"
        } disabled:cursor-not-allowed disabled:opacity-60`}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Layers className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
          <span className="truncate text-xs font-semibold">{displayName}</span>
        </span>
        <ChevronDown
          className={`size-3.5 shrink-0 text-bea-text-secondary transition-transform ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Test sets switcher"
          className="dropdown-menu absolute top-full left-0 z-40 mt-1.5 w-80 p-1.5"
        >
          <div className="px-2.5 py-1 text-[10px] font-bold tracking-wide text-bea-text-secondary uppercase">
            Test Sets ({suites.length})
          </div>

          {suites.length === 0 ? (
            <div className="px-2.5 py-3 text-xs text-bea-text-secondary">
              No test sets in this project yet.
            </div>
          ) : (
            <div className="max-h-64 space-y-0.5 overflow-y-auto">
              {suites.map((s) => {
                const isActive = s.id === currentId;
                return (
                  <div key={s.id} className="group relative">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={isActive}
                      onClick={() => {
                        setOpen(false);
                        if (!isActive) {
                          onSelectSuite(s.id);
                        }
                      }}
                      className={`dropdown-item w-full items-start gap-2 px-2.5 py-2 text-left ${
                        isActive ? "bg-bea-surface-subtle" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-bea-text-strong">
                            {s.name}
                          </span>
                          {isActive && (
                            <Check
                              className="size-3.5 shrink-0 text-solar-red"
                              aria-label="Active test set"
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10px] text-bea-text-secondary tabular-nums">
                          <span>
                            {s.total_cases}{" "}
                            {s.total_cases === 1 ? "test" : "tests"}
                          </span>
                          {s.evaluated_cases > 0 && (
                            <span>· {s.score_pct}%</span>
                          )}
                          {(s.source_xlsx_name || s.description) && (
                            <span className="truncate">
                              · {s.source_xlsx_name || s.description}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>

                    {onOpenEditSuite && (
                      <div className="pointer-events-none absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center rounded-lg border border-bea-border/80 bg-bea-card/95 px-0.5 py-0.5 opacity-0 shadow-xs backdrop-blur-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpen(false);
                            onOpenEditSuite(s.id);
                          }}
                          title={`Test set settings — ${s.name}`}
                          aria-label={`Test set settings — ${s.name}`}
                          className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 text-bea-text-secondary hover:text-bea-text-strong"
                        >
                          <Settings2
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="my-1 border-t border-bea-border" />

          <div className="space-y-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenCreateSuite();
              }}
              className="dropdown-item w-full text-xs"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
                <span>New Test Set...</span>
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenImportXlsx();
              }}
              className="dropdown-item w-full text-xs"
            >
              <span className="inline-flex items-center gap-2">
                <FileSpreadsheet
                  className="size-3.5 shrink-0 text-bea-teal"
                  aria-hidden="true"
                />
                <span>Import Excel (.xlsx)...</span>
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
