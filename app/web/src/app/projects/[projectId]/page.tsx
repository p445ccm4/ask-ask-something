"use client";

import React, { Suspense } from "react";
import { useParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { ProjectWorkbenchView } from "@/components/ProjectWorkbenchView";
import { decodeProjectParam } from "@/lib/projectSelection";

export default function ProjectPage() {
  const params = useParams<{ projectId?: string | string[] }>();
  const routeProjectId = decodeProjectParam(params?.projectId);

  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center bg-bea-canvas p-6 text-bea-text-secondary">
          <div className="flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin text-solar-red" />
            <span>Loading project...</span>
          </div>
        </div>
      }
    >
      <ProjectWorkbenchView routeProjectId={routeProjectId} />
    </Suspense>
  );
}
