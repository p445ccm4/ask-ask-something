"use client";

import React, { Suspense } from "react";
import { useParams } from "next/navigation";
import { ProjectWorkbenchView } from "@/components/ProjectWorkbenchView";
import { decodeProjectParam } from "@/lib/projectSelection";

export default function ProjectPage() {
  const params = useParams<{ projectId?: string | string[] }>();
  const routeProjectId = decodeProjectParam(params?.projectId);

  return (
    <Suspense
      fallback={
        <div
          aria-busy="true"
          className="flex h-screen flex-col overflow-hidden bg-bea-canvas text-bea-text-primary"
        >
          <span className="sr-only" role="status">
            Loading project...
          </span>
          <div aria-hidden="true" className="app-header h-14 shrink-0">
            <div className="skeleton skeleton-title w-44" />
            <div className="skeleton skeleton-control w-52 rounded-lg" />
          </div>
          <div aria-hidden="true" className="flex min-h-0 flex-1 overflow-hidden">
            <div className="hidden w-[330px] shrink-0 space-y-3 border-r border-bea-border bg-bea-surface-subtle p-3 md:block">
              <div className="skeleton skeleton-control rounded-lg" />
              <div className="skeleton skeleton-control rounded-lg" />
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="card space-y-2 p-3">
                  <div className="skeleton skeleton-text w-24" />
                  <div className="skeleton skeleton-text w-full" />
                  <div className="skeleton skeleton-text w-1/2" />
                </div>
              ))}
            </div>
            <div className="flex-1 space-y-4 p-6">
              <div className="skeleton skeleton-title w-64" />
              <div className="skeleton h-28 rounded-xl" />
              <div className="skeleton h-44 rounded-xl" />
            </div>
          </div>
        </div>
      }
    >
      <ProjectWorkbenchView routeProjectId={routeProjectId} />
    </Suspense>
  );
}
