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

function isEscapedAt(text: string, idx: number): boolean {
  let backslashes = 0;
  for (let p = idx - 1; p >= 0 && text[p] === "\\"; p -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function escapeReviewSyntaxInPlainText(
  text: string,
  {
    escapeSingleDollar,
    escapeWildcardEmphasis,
  }: { escapeSingleDollar: boolean; escapeWildcardEmphasis: boolean }
): string {
  if (!escapeSingleDollar && !escapeWildcardEmphasis) return text;
  if (
    (!escapeSingleDollar || !text.includes("$")) &&
    (!escapeWildcardEmphasis || (!text.includes("*") && !text.includes("_")))
  ) {
    return text;
  }

  const out: string[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // 1. Preserve inline code spans (`...`, ``...``, etc.)
    if (ch === "`" && !isEscapedAt(text, i)) {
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

    // 2. Preserve explicit display math ($$...$$) and LaTeX \(...\) / \[...\]
    if (ch === "$" && text[i + 1] === "$" && !isEscapedAt(text, i)) {
      let closeIdx = text.indexOf("$$", i + 2);
      while (closeIdx !== -1 && isEscapedAt(text, closeIdx)) {
        closeIdx = text.indexOf("$$", closeIdx + 2);
      }
      if (closeIdx !== -1) {
        out.push(text.slice(i, closeIdx + 2));
        i = closeIdx + 2;
        continue;
      }
    }
    if (ch === "\\" && (text[i + 1] === "(" || text[i + 1] === "[") && !isEscapedAt(text, i)) {
      const closeDelim = text[i + 1] === "(" ? "\\)" : "\\]";
      const closeIdx = text.indexOf(closeDelim, i + 2);
      if (closeIdx !== -1) {
        out.push(text.slice(i, closeIdx + 2));
        i = closeIdx + 2;
        continue;
      }
    }

    // 3. Preserve autolinks <http...> and link/image URL destinations ](url)
    if (ch === "<" && /^https?:\/\//i.test(text.slice(i + 1))) {
      const closeAngle = text.indexOf(">", i + 1);
      if (closeAngle !== -1 && !text.slice(i + 1, closeAngle).includes("\n")) {
        out.push(text.slice(i, closeAngle + 1));
        i = closeAngle + 1;
        continue;
      }
    }
    if (ch === "]" && text[i + 1] === "(" && !isEscapedAt(text, i)) {
      let depth = 1;
      let p = i + 2;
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

    // 4. Escape single currency/literal `$` so remark-math does not garble prose
    if (
      escapeSingleDollar &&
      ch === "$" &&
      text[i + 1] !== "$" &&
      !isEscapedAt(text, i)
    ) {
      out.push("\\$");
      i += 1;
      continue;
    }

    // 5. Escape identifier glob wildcards (e.g. cov_*, ty_*, dc_*, *.pptx) and trailing identifier underscores (cov_), (ty_)
    if (escapeWildcardEmphasis && !isEscapedAt(text, i)) {
      if (ch === "*" && text[i - 1] !== "*" && text[i + 1] !== "*") {
        const prev = i > 0 ? text[i - 1] : "";
        const next = i + 1 < text.length ? text[i + 1] : "";
        const adjacentToUnderscore = prev === "_" || next === "_";
        const extGlob =
          (!prev || !/[*\w]/.test(prev)) &&
          /^\.[A-Za-z0-9]{1,10}(?=$|[^A-Za-z0-9_])/.test(text.slice(i + 1));
        if (adjacentToUnderscore || extGlob) {
          out.push("\\*");
          i += 1;
          continue;
        }
      }

      if (ch === "_") {
        const prev = i > 0 ? text[i - 1] : "";
        const next = i + 1 < text.length ? text[i + 1] : "";
        if (
          /[A-Za-z0-9]/.test(prev) &&
          /[)）\]】」』,，.。;；:：!?/]/.test(next)
        ) {
          out.push("\\_");
          i += 1;
          continue;
        }
      }
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

/**
 * Splits single-line sequential numbered lists (e.g. `1. Foo。2. Bar。3. Baz`)
 * into proper Markdown list lines when a line starts with `1. ` and sequential
 * markers `2. `, `3. `, ... appear outside inline code after sentence punctuation.
 */
function splitSequentialInlineListLine(line: string): string[] | null {
  const trimmed = line.trim();
  if (!/^1\.\s+/.test(trimmed)) return null;

  const splitPoints: number[] = [];
  let expected = 2;
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === "`" && !isEscapedAt(trimmed, i)) {
      let tickLen = 1;
      while (i + tickLen < trimmed.length && trimmed[i + tickLen] === "`") {
        tickLen += 1;
      }
      const needle = "`".repeat(tickLen);
      let closeIdx = trimmed.indexOf(needle, i + tickLen);
      while (
        closeIdx !== -1 &&
        (trimmed[closeIdx - 1] === "`" || trimmed[closeIdx + tickLen] === "`")
      ) {
        closeIdx = trimmed.indexOf(needle, closeIdx + tickLen);
      }
      i = closeIdx !== -1 ? closeIdx + tickLen : i + tickLen;
      continue;
    }

    if (i > 0) {
      const prefix = `${expected}. `;
      if (trimmed.startsWith(prefix, i)) {
        // Require sentence-ending punctuation (immediately before CJK/fullwidth or + whitespace for ASCII)
        const beforeSlice = trimmed.slice(Math.max(0, i - 6), i);
        const matchesBoundary =
          /[。；！？）」』】]\s*$/.test(beforeSlice) ||
          /[.;!?)"':]\s+$/.test(beforeSlice);
        if (matchesBoundary) {
          splitPoints.push(i);
          expected += 1;
          i += prefix.length;
          continue;
        }
      }
    }

    i += 1;
  }

  if (splitPoints.length === 0) return null;

  const items: string[] = [];
  let start = 0;
  for (const pt of splitPoints) {
    const part = trimmed.slice(start, pt).trimEnd();
    if (part) items.push(part);
    start = pt;
  }
  const tail = trimmed.slice(start).trimEnd();
  if (tail) items.push(tail);
  return items.length > 1 ? items : null;
}

function splitInlineNumberedListsInPlainSegment(segment: string): string {
  const lines = segment.split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const items = splitSequentialInlineListLine(line);
    if (items) {
      out.push(...items);
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

export interface PrepareEvalMarkdownOptions {
  escapeSingleDollar?: boolean;
  escapeWildcardEmphasis?: boolean;
  splitInlineNumberedLists?: boolean;
}

/**
 * Prepares Eval assistant markdown text for rendering:
 * - Normalizes standalone `$$...$$` display-math blocks outside fenced code blocks
 * - Wraps bare URLs in `<...>` outside code/math/existing links so CJK prose
 *   cannot be absorbed by GFM autolink literals.
 */
export function prepareEvalMarkdown(
  markdown: string,
  options: PrepareEvalMarkdownOptions = {}
): string {
  if (!markdown) return markdown;

  const {
    escapeSingleDollar = false,
    escapeWildcardEmphasis = false,
    splitInlineNumberedLists = false,
  } = options;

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
    const withLists = splitInlineNumberedLists
      ? splitInlineNumberedListsInPlainSegment(withUrls)
      : withUrls;
    const escaped = escapeReviewSyntaxInPlainText(withLists, {
      escapeSingleDollar,
      escapeWildcardEmphasis,
    });
    chunks.push(escaped);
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

const REVIEW_MARKDOWN_OPTIONS: PrepareEvalMarkdownOptions = {
  escapeSingleDollar: true,
  escapeWildcardEmphasis: true,
  splitInlineNumberedLists: true,
};

/**
 * Prepares turn-level AI Review notes and Expected Answers for Markdown rendering:
 * escapes currency `$` and identifier globs (`cov_*`, `ty_*`) and splits inline numbered lists.
 */
export function prepareEvalReviewMarkdown(markdown: string): string {
  return prepareEvalMarkdown(markdown, REVIEW_MARKDOWN_OPTIONS);
}

const AGGREGATED_CASE_NOTES_RE =
  /^(Passed\s+\d+\/\d+\s+turns\.)\s+(Turn\s+\d+:[\s\S]*)$/;
const TURN_NOTE_SPLIT_RE = /\s*\|\s*(?=Turn\s+\d+:)/;
const TURN_NOTE_PREFIX_RE = /^(Turn\s+\d+:)\s*([\s\S]*)$/;

function formatTurnNoteListItem(segment: string): string {
  const m = segment.trim().match(TURN_NOTE_PREFIX_RE);
  if (!m) return `- ${segment.trim()}`;
  const body = m[2].trim();
  if (!body) return `- **${m[1]}**`;
  if (body.includes("\n")) {
    const indented = body
      .split("\n")
      .map((line) => (line.trim() ? `  ${line}` : ""))
      .join("\n");
    return `- **${m[1]}**\n\n${indented}`;
  }
  const inlineItems = splitSequentialInlineListLine(body);
  if (inlineItems) {
    const indented = inlineItems.map((item) => `  ${item}`).join("\n");
    return `- **${m[1]}**\n\n${indented}`;
  }
  const cleanSingle = body.startsWith("- ") ? body.slice(2).trim() : body;
  return `- **${m[1]}** ${cleanSingle}`;
}

/**
 * Formats aggregated case-level AI Review notes (`Passed X/Y turns. Turn 1: ... | Turn 2: ...`)
 * into structured Markdown before applying review-safe URL/currency/glob normalization.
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
    return prepareEvalMarkdown(
      `${summary}\n\n${items.join("\n")}`,
      REVIEW_MARKDOWN_OPTIONS
    );
  }

  if (TURN_NOTE_SPLIT_RE.test(trimmed)) {
    const items = trimmed
      .split(TURN_NOTE_SPLIT_RE)
      .map((part) => part.trim())
      .filter(Boolean)
      .map(formatTurnNoteListItem);
    return prepareEvalMarkdown(items.join("\n"), REVIEW_MARKDOWN_OPTIONS);
  }

  return prepareEvalMarkdown(notes, REVIEW_MARKDOWN_OPTIONS);
}
