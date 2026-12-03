export interface DiffSegment {
  text: string;
  changed: boolean;
}

export type DiffLineKind =
  | "meta"
  | "hunk"
  | "header"
  | "add"
  | "del"
  | "context";

export interface ComputedDiffLine {
  kind: DiffLineKind;
  raw: string;
  prefix: string;
  segments: DiffSegment[];
}

const MAX_DIFF_LINES = 2500;
const MAX_LINE_LENGTH = 500;
const MAX_BLOCK_PAIR_SIZE = 25;
const MAX_TOKENS_FOR_LCS = 200;

const TOKEN_RE = /[A-Za-z0-9_]+|\s+|./gu;

export function tokenizeDiffLine(text: string): string[] {
  if (!text) return [];
  return text.match(TOKEN_RE) ?? [];
}

function mergeSegments(segments: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      merged.push({ text: seg.text, changed: seg.changed });
    }
  }
  return merged;
}

export function computeIntralineSegments(
  oldLine: string,
  newLine: string
): { oldSegments: DiffSegment[]; newSegments: DiffSegment[] } {
  if (oldLine === newLine) {
    return {
      oldSegments: oldLine ? [{ text: oldLine, changed: false }] : [],
      newSegments: newLine ? [{ text: newLine, changed: false }] : [],
    };
  }
  if (
    oldLine.length > MAX_LINE_LENGTH ||
    newLine.length > MAX_LINE_LENGTH
  ) {
    return {
      oldSegments: oldLine ? [{ text: oldLine, changed: false }] : [],
      newSegments: newLine ? [{ text: newLine, changed: false }] : [],
    };
  }

  const oldTokens = tokenizeDiffLine(oldLine);
  const newTokens = tokenizeDiffLine(newLine);

  // O(n) common prefix trim
  let prefixLen = 0;
  const minLen = Math.min(oldTokens.length, newTokens.length);
  while (
    prefixLen < minLen &&
    oldTokens[prefixLen] === newTokens[prefixLen]
  ) {
    prefixLen++;
  }

  // O(n) common suffix trim
  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldTokens[oldTokens.length - 1 - suffixLen] ===
      newTokens[newTokens.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const oldPrefix = oldTokens.slice(0, prefixLen).join("");
  const oldSuffix =
    suffixLen > 0 ? oldTokens.slice(oldTokens.length - suffixLen).join("") : "";
  const newPrefix = newTokens.slice(0, prefixLen).join("");
  const newSuffix =
    suffixLen > 0 ? newTokens.slice(newTokens.length - suffixLen).join("") : "";

  const oldMid = oldTokens.slice(prefixLen, oldTokens.length - suffixLen);
  const newMid = newTokens.slice(prefixLen, newTokens.length - suffixLen);

  const oldMidSegs: DiffSegment[] = [];
  const newMidSegs: DiffSegment[] = [];

  if (oldMid.length === 0 && newMid.length === 0) {
    // identical after trim
  } else if (oldMid.length === 0) {
    newMidSegs.push({ text: newMid.join(""), changed: true });
  } else if (newMid.length === 0) {
    oldMidSegs.push({ text: oldMid.join(""), changed: true });
  } else if (
    oldMid.length > MAX_TOKENS_FOR_LCS ||
    newMid.length > MAX_TOKENS_FOR_LCS
  ) {
    oldMidSegs.push({ text: oldMid.join(""), changed: true });
    newMidSegs.push({ text: newMid.join(""), changed: true });
  } else {
    // Token-level LCS on bounded middle slice
    const m = oldMid.length;
    const n = newMid.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (oldMid[i] === newMid[j]) {
          dp[i * stride + j] = 1 + dp[(i + 1) * stride + (j + 1)];
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldMid[i] === newMid[j]) {
        oldMidSegs.push({ text: oldMid[i], changed: false });
        newMidSegs.push({ text: newMid[j], changed: false });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        oldMidSegs.push({ text: oldMid[i], changed: true });
        i++;
      } else {
        newMidSegs.push({ text: newMid[j], changed: true });
        j++;
      }
    }
    while (i < m) {
      oldMidSegs.push({ text: oldMid[i], changed: true });
      i++;
    }
    while (j < n) {
      newMidSegs.push({ text: newMid[j], changed: true });
      j++;
    }
  }

  return {
    oldSegments: mergeSegments([
      ...(oldPrefix ? [{ text: oldPrefix, changed: false }] : []),
      ...oldMidSegs,
      ...(oldSuffix ? [{ text: oldSuffix, changed: false }] : []),
    ]),
    newSegments: mergeSegments([
      ...(newPrefix ? [{ text: newPrefix, changed: false }] : []),
      ...newMidSegs,
      ...(newSuffix ? [{ text: newSuffix, changed: false }] : []),
    ]),
  };
}

export function classifyDiffLine(line: string): DiffLineKind {
  if (
    line.startsWith("diff --git") ||
    line.startsWith("index ") ||
    line.startsWith("new file mode") ||
    line.startsWith("deleted file mode")
  ) {
    return "meta";
  }
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---")) return "header";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}

export function computeDiffLines(diff: string): ComputedDiffLine[] {
  if (!diff) return [];
  const rawLines = diff.split("\n");
  const enableIntraline = rawLines.length <= MAX_DIFF_LINES;

  const result: ComputedDiffLine[] = rawLines.map((raw) => {
    const kind = classifyDiffLine(raw);
    if (kind === "add" || kind === "del") {
      const body = raw.slice(1);
      return {
        kind,
        raw,
        prefix: raw.slice(0, 1),
        segments: body ? [{ text: body, changed: false }] : [],
      };
    }
    return {
      kind,
      raw,
      prefix: "",
      segments: raw ? [{ text: raw, changed: false }] : [],
    };
  });

  if (!enableIntraline) {
    return result;
  }

  let idx = 0;
  while (idx < result.length) {
    if (result[idx].kind !== "del") {
      idx++;
      continue;
    }

    const delStart = idx;
    while (idx < result.length && result[idx].kind === "del") {
      idx++;
    }
    const delEnd = idx;

    const addStart = idx;
    while (idx < result.length && result[idx].kind === "add") {
      idx++;
    }
    const addEnd = idx;

    const delCount = delEnd - delStart;
    const addCount = addEnd - addStart;
    if (
      delCount > 0 &&
      delCount === addCount &&
      delCount <= MAX_BLOCK_PAIR_SIZE
    ) {
      for (let offset = 0; offset < delCount; offset++) {
        const delItem = result[delStart + offset];
        const addItem = result[addStart + offset];
        const oldBody = delItem.raw.slice(1);
        const newBody = addItem.raw.slice(1);
        const { oldSegments, newSegments } = computeIntralineSegments(
          oldBody,
          newBody
        );
        delItem.segments = oldSegments;
        addItem.segments = newSegments;
      }
    }
  }

  return result;
}
