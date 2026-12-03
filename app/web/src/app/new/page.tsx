"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { HeaderBar } from "@/components/HeaderBar";
import {
  ProjectConfigForm,
  type ProjectConfigSavePayload,
} from "@/components/ProjectConfigForm";
import { useProjects } from "@/components/ProjectsProvider";
import { saveProjectAndSyncSuites } from "@/lib/projectConfigClient";
import {
  getHomePickerHref,
  getProjectHref,
  writeStoredProjectId,
} from "@/lib/projectSelection";

export default function NewProjectPage() {
  const router = useRouter();
  const { projects, reloadProjects } = useProjects();

  useEffect(() => {
    document.title = "New Project · AskAsk* Workbench";
  }, []);

  const handleSave = async (payload: ProjectConfigSavePayload) => {
    const savedProj = await saveProjectAndSyncSuites(payload);
    await reloadProjects();
    writeStoredProjectId(savedProj.id);
    router.push(
      getProjectHref(savedProj.id, { env: savedProj.active_env })
    );
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bea-canvas text-bea-text-primary">
      <HeaderBar currentRoute="new" projects={projects} />
      <main className="min-h-0 flex-1 overflow-y-auto p-6">
        <ProjectConfigForm
          variant="page"
          mode="create"
          cancelHref={getHomePickerHref()}
          onSaveConfig={handleSave}
        />
      </main>
    </div>
  );
}
