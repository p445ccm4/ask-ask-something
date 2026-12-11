const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatRelativeTime(epochSec: number | null | undefined): string {
  if (!epochSec) return "Never";
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - epochSec));
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function formatRunDateTime(epochSec: number | null | undefined): string {
  if (!epochSec) return "—";
  const d = new Date(epochSec * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  const mon = SHORT_MONTHS[d.getMonth()] ?? "Jan";
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${mon} ${day} ${hh}:${mm}`;
}

export function formatRunTimeLabel(epochSec: number | null | undefined): string {
  if (!epochSec) return "—";
  return `${formatRunDateTime(epochSec)} (${formatRelativeTime(epochSec)})`;
}

export function formatRunDisplayName(
  run?: { name?: string | null; run_number?: number | null } | null
): string {
  const custom = run?.name?.trim();
  if (custom) return custom;
  if (typeof run?.run_number === "number" && run.run_number > 0) {
    return `Run ${run.run_number}`;
  }
  return "Test Run";
}
