import { NextRequest, NextResponse } from "next/server";
import {
  createWorkbenchCatchAllHandlers,
  proxySse,
} from "@ag-workbench/server/backendClient";

export {
  AGENT_SERVICE_URL,
  createWorkbenchCatchAllHandlers,
  proxyJson,
  proxySse,
} from "@ag-workbench/server/backendClient";

type OptionalCatchAllContext = {
  params: Promise<{ path?: string[] }>;
};

export function createScopedProxyHandlers(allowedRoots: readonly string[]) {
  const allowed = new Set(allowedRoots);
  const base = createWorkbenchCatchAllHandlers();

  const wrap =
    (
      handler: (
        req: NextRequest,
        context: { params: Promise<{ path: string[] }> }
      ) => Promise<Response>
    ) =>
    async (req: NextRequest, context: OptionalCatchAllContext) => {
      const { path } = await context.params;
      if (!path || path.length === 0 || !allowed.has(path[0])) {
        return NextResponse.json({ detail: "Not found" }, { status: 404 });
      }
      return handler(req, { params: Promise.resolve({ path }) });
    };

  const handlePost = async (
    req: NextRequest,
    context: { params: Promise<{ path: string[] }> }
  ) => {
    const { path } = await context.params;
    const isPlaygroundSse =
      path.length >= 2 &&
      path[path.length - 2] === "playground" &&
      path[path.length - 1] === "chat";
    const acceptsSse = req.headers.get("accept")?.includes("text/event-stream");
    if (isPlaygroundSse || acceptsSse) {
      const qs = req.nextUrl.searchParams.toString();
      const target = `/${path.map((s) => encodeURIComponent(s)).join("/")}${
        qs ? `?${qs}` : ""
      }`;
      const body = await req.text();
      return proxySse(target, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body,
        signal: req.signal,
      });
    }
    return base.POST(req, { params: Promise.resolve({ path }) });
  };

  return {
    GET: wrap(base.GET),
    POST: wrap(handlePost),
    PATCH: wrap(base.PATCH),
    DELETE: wrap(base.DELETE),
  };
}
