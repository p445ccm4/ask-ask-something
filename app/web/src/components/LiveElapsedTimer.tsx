"use client";

import React, { useEffect, useState } from "react";

export interface LiveElapsedTimerProps {
  startedAt: number | null | undefined;
  active?: boolean;
  className?: string;
}

export function formatLiveElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${mins}:${pad(secs)}`;
}

export const LiveElapsedTimer = React.memo(function LiveElapsedTimer({
  startedAt,
  active = true,
  className = "font-mono text-[11px] text-bea-text-secondary tabular-nums",
}: LiveElapsedTimerProps) {
  const [nowSec, setNowSec] = useState(() => Date.now() / 1000);

  useEffect(() => {
    if (!active || !startedAt) return;
    setNowSec(Date.now() / 1000);
    const id = window.setInterval(() => {
      setNowSec(Date.now() / 1000);
    }, 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);

  if (!startedAt) return null;

  return (
    <span className={className} aria-label="Elapsed time">
      {formatLiveElapsed(nowSec - startedAt)}
    </span>
  );
});
