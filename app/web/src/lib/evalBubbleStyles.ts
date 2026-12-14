/**
 * Shared Tier 2 recessed bubble styles for User Input Bubbles and Expectation Bubbles.
 *
 * Visual hierarchy (company-web-ui-standard):
 * - Tier 1 (Focal): Agent Result & AI Review use elevated `bg-bea-card`, `shadow-xs`,
 *   strong text (`text-bea-text-strong`), and semantic status accents.
 * - Tier 2 (Recessed): User Input and Expected Answer share a flat, muted surface
 *   (`bg-bea-surface-subtle`, no shadow, `border-bea-border`, `rounded-xl`, `text-xs`,
 *   `text-bea-text-secondary`) so test fixtures sit at a lower visual ranking.
 */

export const RECESSED_BUBBLE_BASE_CLASS =
  "rounded-xl border bg-bea-surface-subtle px-4 py-2.5 text-xs leading-relaxed text-bea-text-secondary";

export const RECESSED_BUBBLE_DEFAULT_BORDER_CLASS = "border-bea-border";

export const RECESSED_BUBBLE_CLASS = `${RECESSED_BUBBLE_BASE_CLASS} ${RECESSED_BUBBLE_DEFAULT_BORDER_CLASS}`;

export const RECESSED_BUBBLE_HEADER_CLASS =
  "mb-1.5 flex min-h-[20px] items-center justify-between gap-2 border-b border-bea-border/70 pb-1.5 text-[11px] leading-none font-semibold text-bea-text-secondary";

export const RECESSED_BUBBLE_HEADER_LABEL_CLASS =
  "inline-flex min-w-0 items-center gap-1.5 leading-none";

export const RECESSED_BUBBLE_TOGGLE_BTN_CLASS =
  "inline-flex size-5 shrink-0 items-center justify-center rounded text-bea-text-secondary transition hover:bg-bea-border/50 hover:text-bea-text-strong";

export const RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS =
  "group/editable -mx-1.5 -my-0.5 block w-[calc(100%+0.75rem)] cursor-pointer rounded-md border border-transparent px-1.5 py-0.5 text-left transition-colors hover:border-bea-border hover:bg-bea-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solar-red";

export const RECESSED_BUBBLE_EMPTY_TEXT_CLASS =
  "text-xs font-normal italic leading-relaxed text-bea-text-secondary";
