/**
 * Markdown pre-normalization helpers for Eval transcript responses.
 *
 * 1. Promotes standalone-line `$$...$$` and multi-line `$$` blocks to proper
 *    paragraph-separated display math blocks so `remark-math` renders them as
 *    centered `.katex-display` blocks rather than squished inline math.
 * 2. Isolates bare `http(s)://` URLs as CommonMark `<url>` autolinks when they
 *    appear adjacent to CJK punctuation/prose without whitespace, preventing
 *    GFM autolink literals from absorbing trailing Chinese/Japanese/Korean text.
 */

const CJK_CHAR_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF]/;
const FULLWIDTH_STOP_PUNCT_RE =
  /[（［｛「『【《〈）］｝」』】》〉，。；：！？、·‧～…—–‘’“”\u3000]/;
const HARD_URL_STOP_RE = /[\s<>"'`\\]/;
const TRAILING_ASCII_PUNCT_RE = /[.,;:!?]+$/;
const INLINE_SENTENCE_PUNCT_RE = /^[.,;:!?]$/;
const HTTP_PREFIX_RE = /https?:\/\//gi;

function isOpeningFence(line: string): { char: string; len: number } | null {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const marker = m[1];
  const info = m[2] || "";
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0], len: marker.length };
}

function isClosingFence(
  line: string,
  active: { char: string; len: number }
): boolean {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return false;
  return (
    m[1][0] === active.char &&
    m[1].length >= active.len &&
    (m[2] || "").trim() === ""
  );
}

/**
 * Ensures standalone `$$...$$` lines and multi-line `$$` display-math blocks
 * are surrounded by blank lines so `remark-math` parses them as display math.
 */
function normalizeDisplayMathSegment(segment: string): string {
  const lines = segment.split("\n");
  const out: string[] = [];
  let inBlockMath = false;

  const ensureBlankLineBefore = () => {
    if (out.length > 0 && out[out.length - 1].trim() !== "") {
      out.push("");
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (inBlockMath) {
      out.push(line);
      if (trimmed === "$$") {
        inBlockMath = false;
        if (i + 1 < lines.length && lines[i + 1].trim() !== "") {
          out.push("");
        }
      }
      continue;
    }

    if (trimmed === "$$") {
      ensureBlankLineBefore();
      out.push("$$");
      inBlockMath = true;
      continue;
    }

    // Single-line standalone `$$...$$` (not containing another unescaped `$$` inside)
    if (
      trimmed.startsWith("$$") &&
      trimmed.endsWith("$$") &&
      trimmed.length > 4
    ) {
      const inner = trimmed.slice(2, -2);
      if (!inner.includes("$$") && inner.trim().length > 0) {
        ensureBlankLineBefore();
        out.push("$$", inner.trim(), "$$");
        if (i + 1 < lines.length && lines[i + 1].trim() !== "") {
          out.push("");
        }
        continue;
      }
    }

    out.push(line);
  }

  return out.join("\n");
}

function scanBareUrlEnd(text: string, start: number, protoLen: number): number {
  let pos = start + protoLen;
  let parenOpens = 0;
  let parenCloses = 0;
  let bracketOpens = 0;
  let bracketCloses = 0;
  let braceOpens = 0;
  let braceCloses = 0;

  while (pos < text.length) {
    const ch = text[pos];
    if (HARD_URL_STOP_RE.test(ch) || FULLWIDTH_STOP_PUNCT_RE.test(ch)) {
      break;
    }

    if (ch === "(") {
      parenOpens += 1;
    } else if (ch === ")") {
      if (parenCloses + 1 > parenOpens) break;
      parenCloses += 1;
    } else if (ch === "[") {
      bracketOpens += 1;
    } else if (ch === "]") {
      if (bracketCloses + 1 > bracketOpens) break;
      bracketCloses += 1;
    } else if (ch === "{") {
      braceOpens += 1;
    } else if (ch === "}") {
      if (braceCloses + 1 > braceOpens) break;
      braceCloses += 1;
    } else if (INLINE_SENTENCE_PUNCT_RE.test(ch)) {
      const next = text[pos + 1];
      if (next && (CJK_CHAR_RE.test(next) || FULLWIDTH_STOP_PUNCT_RE.test(next))) {
        break;
      }
    }

    pos += 1;
  }

  let raw = text.slice(start, pos);
  raw = raw.replace(TRAILING_ASCII_PUNCT_RE, "");

  // Also strip unbalanced trailing closing brackets if any slipped through
  while (raw.length > protoLen) {
    const last = raw[raw.length - 1];
    if (last === ")" || last === "]" || last === "}") {
      const openChar = last === ")" ? "(" : last === "]" ? "[" : "{";
      const opens = raw.split(openChar).length - 1;
      const closes = raw.split(last).length - 1;
      if (closes > opens) {
        raw = raw.slice(0, -1);
        continue;
      }
    }
    break;
  }

  const afterProto = raw.slice(protoLen);
  if (!afterProto || /^\/+$/.test(afterProto)) {
    return start;
  }
  return start + raw.length;
}

function isolateUrlsInPlainText(text: string): string {
  if (!text || (!text.includes("http://") && !text.includes("https://") && !/https?:\/\//i.test(text))) {
    return text;
  }

  const out: string[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // 1. Skip inline code spans (`...`, ``...``, etc.)
    if (ch === "`" && (i === 0 || text[i - 1] !== "\\")) {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === "`") {
        tickLen += 1;
      }
      const needle = "`".repeat(tickLen);
      let closeIdx = text.indexOf(needle, i + tickLen);
      while (
        closeIdx !== -1 &&
        (text[closeIdx - 1] === "`" || text[closeIdx + tickLen] === "`")
      ) {
        closeIdx = text.indexOf(needle, closeIdx + tickLen);
      }
      if (closeIdx !== -1) {
        out.push(text.slice(i, closeIdx + tickLen));
        i = closeIdx + tickLen;
        continue;
      }
      out.push(needle);
      i += tickLen;
      continue;
    }

    // 2. Skip LaTeX math delimiters ($...$, $$...$$, \(...\), \[...\])
    if (ch === "$" && (i === 0 || text[i - 1] !== "\\")) {
      const isDouble = text[i + 1] === "$";
      const delim = isDouble ? "$$" : "$";
      let closeIdx = text.indexOf(delim, i + delim.length);
      while (closeIdx !== -1 && text[closeIdx - 1] === "\\") {
        closeIdx = text.indexOf(delim, closeIdx + delim.length);
      }
      if (closeIdx !== -1) {
        const inner = text.slice(i + delim.length, closeIdx);
        const afterClose = text[closeIdx + delim.length] || "";
        const looksLikeLatexUrl = /\\(?:url|href)\b/.test(inner);
        const looksLikeCurrencyPair =
          !isDouble &&
          (/\d/.test(afterClose) ||
            (/^\d/.test(inner) &&
              (/https?:\/\//i.test(inner) && !looksLikeLatexUrl)));
        if (
          !looksLikeCurrencyPair &&
          (isDouble || (!inner.includes("\n") && !/^\s|\s$/.test(inner)))
        ) {
          out.push(text.slice(i, closeIdx + delim.length));
          i = closeIdx + delim.length;
          continue;
        }
      }
    }
    if (
      ch === "\\" &&
      (text[i + 1] === "(" || text[i + 1] === "[")
    ) {
      const closeDelim = text[i + 1] === "(" ? "\\)" : "\\]";
      const closeIdx = text.indexOf(closeDelim, i + 2);
      if (closeIdx !== -1) {
        out.push(text.slice(i, closeIdx + 2));
        i = closeIdx + 2;
        continue;
      }
    }

    // 3. Skip existing autolinks <http...> or HTML tags <tag...>
    if (ch === "<") {
      const closeAngle = text.indexOf(">", i + 1);
      if (closeAngle !== -1 && !text.slice(i + 1, closeAngle).includes("\n")) {
        out.push(text.slice(i, closeAngle + 1));
        i = closeAngle + 1;
        continue;
      }
    }

    // 4. Skip markdown links/images [label](url) or ![alt](url)
    if (
      ch === "[" ||
      (ch === "!" && text[i + 1] === "[")
    ) {
      const bracketStart = ch === "!" ? i + 1 : i;
      const closeBracket = text.indexOf("]", bracketStart + 1);
      if (
        closeBracket !== -1 &&
        !text.slice(bracketStart + 1, closeBracket).includes("\n") &&
        text[closeBracket + 1] === "("
      ) {
        const destStart = closeBracket + 2;
        let depth = 1;
        let p = destStart;
        while (p < text.length && depth > 0 && text[p] !== "\n") {
          if (text[p] === "\\" && p + 1 < text.length) {
            p += 2;
            continue;
          }
          if (text[p] === "(") depth += 1;
          else if (text[p] === ")") depth -= 1;
          p += 1;
        }
        if (depth === 0) {
          out.push(text.slice(i, p));
          i = p;
          continue;
        }
      }
    }

    // 5. Match bare http:// or https:// URLs
    if (ch === "h" || ch === "H") {
      HTTP_PREFIX_RE.lastIndex = i;
      const m = HTTP_PREFIX_RE.exec(text);
      if (m && m.index === i) {
        const prev = i > 0 ? text[i - 1] : "";
        if (!prev || !/[A-Za-z0-9_]/.test(prev)) {
          const urlEnd = scanBareUrlEnd(text, i, m[0].length);
          if (urlEnd > i) {
            out.push(`<${text.slice(i, urlEnd)}>`);
            i = urlEnd;
            continue;
          }
        }
      }
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

/**
 * Prepares Eval assistant markdown text for rendering:
 * - Normalizes standalone `$$...$$` display-math blocks outside fenced code blocks
 * - Wraps bare URLs in `<...>` outside code/math/existing links so CJK prose
 *   cannot be absorbed by GFM autolink literals.
 */
export function prepareEvalMarkdown(markdown: string): string {
  if (!markdown) return markdown;

  const lines = markdown.split("\n");
  const chunks: string[] = [];
  let plainLines: string[] = [];
  let activeFence: { char: string; len: number } | null = null;

  const flushPlain = () => {
    if (plainLines.length === 0) return;
    const raw = plainLines.join("\n");
    plainLines = [];
    const withMath = normalizeDisplayMathSegment(raw);
    const withUrls = isolateUrlsInPlainText(withMath);
    chunks.push(withUrls);
  };

  for (const line of lines) {
    if (!activeFence) {
      const opening = isOpeningFence(line);
      if (opening) {
        flushPlain();
        activeFence = opening;
        chunks.push(line);
        continue;
      }
      plainLines.push(line);
    } else {
      chunks.push(line);
      if (isClosingFence(line, activeFence)) {
        activeFence = null;
      }
    }
  }

  flushPlain();
  return chunks.join("\n");
}

const AGGREGATED_CASE_NOTES_RE =
  /^(Passed\s+\d+\/\d+\s+turns\.)\s+(Turn\s+\d+:[\s\S]*)$/;
const TURN_NOTE_SPLIT_RE = /\s*\|\s*(?=Turn\s+\d+:)/;
const TURN_NOTE_PREFIX_RE = /^(Turn\s+\d+:)\s*([\s\S]*)$/;

function formatTurnNoteListItem(segment: string): string {
  const m = segment.trim().match(TURN_NOTE_PREFIX_RE);
  if (!m) return `- ${segment.trim()}`;
  const body = m[2].trim();
  return body ? `- **${m[1]}** ${body}` : `- **${m[1]}**`;
}

/**
 * Formats aggregated case-level AI Review notes (`Passed X/Y turns. Turn 1: ... | Turn 2: ...`)
 * into structured Markdown before applying `prepareEvalMarkdown` URL/math normalization.
 */
export function prepareCaseReviewMarkdown(notes: string): string {
  if (!notes) return notes;

  const trimmed = notes.trim();
  const aggMatch = trimmed.match(AGGREGATED_CASE_NOTES_RE);
  if (aggMatch) {
    const summary = aggMatch[1];
    const items = aggMatch[2]
      .split(TURN_NOTE_SPLIT_RE)
      .map((part) => part.trim())
      .filter(Boolean)
      .map(formatTurnNoteListItem);
    return prepareEvalMarkdown(`${summary}\n\n${items.join("\n")}`);
  }

  if (TURN_NOTE_SPLIT_RE.test(trimmed)) {
    const items = trimmed
      .split(TURN_NOTE_SPLIT_RE)
      .map((part) => part.trim())
      .filter(Boolean)
      .map(formatTurnNoteListItem);
    return prepareEvalMarkdown(items.join("\n"));
  }

  return prepareEvalMarkdown(notes);
}
