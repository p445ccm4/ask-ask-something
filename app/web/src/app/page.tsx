"use client";

import React, { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { HeaderBar } from "@/components/HeaderBar";
import { ProjectHomeView } from "@/components/ProjectHomeView";
import { useProjects } from "@/components/ProjectsProvider";
import {
  buildProjectDocumentTitle,
  getProjectHref,
  readStoredProjectId,
  writeStoredProjectId,
} from "@/lib/projectSelection";

function HomePageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const skipAutoRedirect = searchParams.get("pick") === "1";
  const { projects, projectsLoading } = useProjects();

  const shouldRedirectFromRoot =
    !skipAutoRedirect &&
    !projectsLoading &&
    (() => {
      const storedId = readStoredProjectId();
      return Boolean(storedId && projects.some((p) => p.id === storedId));
    })();

  useEffect(() => {
    document.title = buildProjectDocumentTitle();
  }, []);

  useEffect(() => {
    if (skipAutoRedirect || projectsLoading) return;
    const storedId = readStoredProjectId();
    if (!storedId) return;
    const matched = projects.find((p) => p.id === storedId);
    if (matched) {
      router.replace(getProjectHref(matched.id, { env: matched.active_env }));
    } else {
      writeStoredProjectId("");
    }
  }, [skipAutoRedirect, projectsLoading, projects, router]);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bea-canvas text-bea-text-primary">
      <HeaderBar currentRoute="home" projects={projects} />
      {shouldRedirectFromRoot ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex items-center gap-2 text-sm text-bea-text-secondary">
            <Loader2 className="size-4 animate-spin text-solar-red" />
            <span>Opening project...</span>
          </div>
        </div>
      ) : (
        <ProjectHomeView />
      )}
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center bg-bea-canvas p-6 text-bea-text-secondary">
          <div className="flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin text-solar-red" />
            <span>Loading projects...</span>
          </div>
        </div>
      }
    >
      <HomePageContent />
    </Suspense>
  );
}
