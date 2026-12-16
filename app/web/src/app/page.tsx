"use client";

import React, { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { HeaderBar } from "@/components/HeaderBar";
import { ProjectHomeView } from "@/components/ProjectHomeView";
import { useProjects } from "@/components/ProjectsProvider";
import {
  buildProjectDocumentTitle,
  getProjectHref,
  readStoredProjectId,
  writeStoredProjectId,
} from "@/lib/projectSelection";

function HomePageSkeleton({ withHeader = true }: { withHeader?: boolean }) {
  return (
    <div
      aria-busy="true"
      className="flex h-screen flex-col overflow-hidden bg-bea-canvas text-bea-text-primary"
    >
      <span className="sr-only" role="status">
        Loading projects...
      </span>
      {!withHeader && (
        <div
          aria-hidden="true"
          className="app-header h-14 shrink-0"
        >
          <div className="skeleton skeleton-title w-40" />
          <div className="skeleton skeleton-control w-48 rounded-lg" />
        </div>
      )}
      <div aria-hidden="true" className="flex-1 overflow-y-auto px-4 py-8 sm:px-6">
        <div className="mx-auto max-w-5xl space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="skeleton skeleton-title w-40" />
              <div className="skeleton skeleton-text w-72" />
            </div>
            <div className="skeleton skeleton-control w-36 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="card space-y-3">
                <div className="skeleton skeleton-title w-32" />
                <div className="skeleton skeleton-text w-full" />
                <div className="skeleton skeleton-text w-2/3" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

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
        <div
          aria-busy="true"
          className="flex-1 overflow-y-auto px-4 py-8 sm:px-6"
        >
          <span className="sr-only" role="status">
            Opening project...
          </span>
          <div aria-hidden="true" className="mx-auto max-w-5xl space-y-6">
            <div className="skeleton skeleton-title w-48" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="card h-36 space-y-3">
                <div className="skeleton skeleton-title w-28" />
                <div className="skeleton skeleton-text w-full" />
              </div>
              <div className="card h-36 space-y-3">
                <div className="skeleton skeleton-title w-28" />
                <div className="skeleton skeleton-text w-3/4" />
              </div>
              <div className="card h-36 space-y-3">
                <div className="skeleton skeleton-title w-28" />
                <div className="skeleton skeleton-text w-5/6" />
              </div>
            </div>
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
    <Suspense fallback={<HomePageSkeleton withHeader={false} />}>
      <HomePageContent />
    </Suspense>
  );
}
