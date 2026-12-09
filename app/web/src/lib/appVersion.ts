import type {
  HostAppVersionInfo,
  WorkbenchVersionInfo,
} from "@ag-workbench/types";
import {
  resolveHeaderVersionBadge,
  type HeaderVersionBadgeState,
} from "../../../vendor/antigravity-workbench/ui/src/utils/versionInfo.ts";

export const APP_UI_VERSION: WorkbenchVersionInfo = {
  version: process.env.NEXT_PUBLIC_APP_VERSION || undefined,
  commit: process.env.NEXT_PUBLIC_APP_COMMIT || undefined,
  dirty: process.env.NEXT_PUBLIC_APP_DIRTY === "true",
  tag: process.env.NEXT_PUBLIC_APP_TAG || undefined,
  describe: process.env.NEXT_PUBLIC_APP_DESCRIBE || undefined,
};

function cleanStr(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function hostVersionToWorkbenchInfo(
  hostVersion?: HostAppVersionInfo | null
): WorkbenchVersionInfo | null {
  if (!hostVersion) return null;
  const version = cleanStr(hostVersion.version);
  const commit = cleanStr(hostVersion.commit);
  const display = cleanStr(hostVersion.display);
  const dirty = Boolean(hostVersion.dirty);
  if (!version && !commit && !display) {
    return null;
  }
  return {
    version,
    commit,
    dirty,
    display,
  };
}

export function resolveAskHeaderVersionBadge(
  uiVersion?: WorkbenchVersionInfo | null,
  hostVersion?: HostAppVersionInfo | null
): HeaderVersionBadgeState | null {
  return resolveHeaderVersionBadge(
    uiVersion,
    hostVersionToWorkbenchInfo(hostVersion)
  );
}
