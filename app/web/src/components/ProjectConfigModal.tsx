"use client";

import React, { useEffect } from "react";
import type { ModelOption } from "@ag-workbench/types";
import {
  ProjectConfigForm,
  type ProjectConfigSavePayload,
} from "@/components/ProjectConfigForm";
import type { EnvName, ProjectSummary } from "@/lib/types";

export type { ProjectConfigSavePayload };

export interface ProjectConfigModalProps {
  open: boolean;
  mode?: "create" | "edit";
  project?: ProjectSummary | null;
  activeEnv: EnvName;
  activeSuiteId?: string;
  availableModels?: ModelOption[];
  onClose: () => void;
  onSaveConfig: (payload: ProjectConfigSavePayload) => Promise<void>;
  onDeleteProject?: (projectId: string) => Promise<void>;
}

export function ProjectConfigModal({
  open,
  mode = "edit",
  project,
  activeEnv,
  activeSuiteId,
  availableModels,
  onClose,
  onSaveConfig,
  onDeleteProject,
}: ProjectConfigModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="modal-backdrop"
    >
      <ProjectConfigForm
        variant="modal"
        active={open}
        mode={mode}
        project={project}
        activeEnv={activeEnv}
        activeSuiteId={activeSuiteId}
        availableModels={availableModels}
        onClose={onClose}
        onSaveConfig={onSaveConfig}
        onDeleteProject={onDeleteProject}
      />
    </div>
  );
}
