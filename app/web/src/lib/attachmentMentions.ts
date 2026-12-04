import type { EvalAttachment } from "./types.ts";

export interface ActiveAtMention {
  start: number;
  end: number;
  query: string;
}

/**
 * Detect whether the cursor is currently inside an `@query` mention token.
 * Requires `@` to be at the start of the text or preceded by whitespace or `(`/`[`.
 */
export function findActiveAtMention(
  text: string,
  cursorPos: number
): ActiveAtMention | null {
  const clamped = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, clamped);
  const atIdx = before.lastIndexOf("@");
  if (atIdx === -1) return null;

  if (atIdx > 0 && !/[\s(\[]/.test(before[atIdx - 1])) {
    return null;
  }

  const query = before.slice(atIdx + 1);
  if (/\s/.test(query)) return null;

  return { start: atIdx, end: clamped, query };
}

/**
 * Parse a `gs://` or `http(s)://` URI (optionally prefixed with `@`) into an EvalAttachment.
 */
export function parseUriAttachment(rawInput: string): EvalAttachment | null {
  const trimmed = rawInput.trim().replace(/^@/, "");
  if (!/^(gs|https?):\/\/[^\s]+$/i.test(trimmed)) {
    return null;
  }
  const cleanPath = trimmed.split("?", 1)[0];
  const fname = cleanPath.split("/").filter(Boolean).pop() || "attachment";
  return {
    name: fname,
    gcs_uri: trimmed,
  };
}

/**
 * Extract explicit `@gs://...` or `@https://...` mention tokens from prompt text on send,
 * returning cleaned prompt text + parsed URI attachments.
 */
export function extractInlineUriAttachments(text: string): {
  cleanedText: string;
  extracted: EvalAttachment[];
} {
  const extracted: EvalAttachment[] = [];
  const pattern = /(^|[\s(\[])@((?:gs|https?):\/\/[^\s)\]]+)/gi;

  const replaced = text.replace(pattern, (full, prefix: string, uri: string) => {
    const att = parseUriAttachment(uri);
    if (!att) return full;
    extracted.push(att);
    return prefix;
  });

  const cleanedText = replaced
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .trim();

  return { cleanedText, extracted };
}

/**
 * Merge attachments without duplicating entries sharing the same fixture_id or gcs_uri.
 */
export function mergeUniqueAttachments(
  existing: readonly EvalAttachment[],
  incoming: readonly EvalAttachment[]
): EvalAttachment[] {
  const out = [...existing];
  for (const item of incoming) {
    const duplicate = out.some((cur) => {
      if (item.fixture_id && cur.fixture_id) {
        return cur.fixture_id === item.fixture_id;
      }
      if (item.gcs_uri && cur.gcs_uri) {
        return cur.gcs_uri === item.gcs_uri;
      }
      return false;
    });
    if (!duplicate) {
      out.push(item);
    }
  }
  return out;
}
