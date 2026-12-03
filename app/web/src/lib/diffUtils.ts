const ENV_HEADER_PREFIXES = ["sbx/", "dev/", "uat/", "prod/", "a/", "b/"];

function normalizePath(rawPath: string, serviceSubpath?: string): string {
  let clean = rawPath.trim().replace(/^"+|"+$/g, "").replace(/\\/g, "/");
  for (const prefix of ENV_HEADER_PREFIXES) {
    if (clean.startsWith(prefix)) {
      clean = clean.slice(prefix.length);
      break;
    }
  }
  while (clean.startsWith("./")) {
    clean = clean.slice(2);
  }
  const sub = (serviceSubpath || "").trim().replace(/^\/+|\/+$/g, "");
  if (sub && sub !== "." && clean.startsWith(`${sub}/`)) {
    clean = clean.slice(sub.length + 1);
  }
  return clean.replace(/^\/+/, "");
}

function extractPathFromGitHeader(line: string, serviceSubpath?: string): string | null {
  const match = /^diff --git\s+(?:"?a\/(.+?)"?)\s+(?:"?b\/(.+?)"?)$/.exec(line.trim());
  if (!match) return null;
  const candidate = match[2] || match[1];
  return candidate ? normalizePath(`b/${candidate}`, serviceSubpath) : null;
}

function extractPathFromUnifiedHeader(
  minusLine: string,
  plusLine: string,
  serviceSubpath?: string
): string | null {
  const plusRaw = plusLine.slice(4).trim().split("\t")[0] ?? "";
  if (plusRaw && plusRaw !== "/dev/null") {
    return normalizePath(plusRaw, serviceSubpath);
  }
  const minusRaw = minusLine.slice(4).trim().split("\t")[0] ?? "";
  if (minusRaw && minusRaw !== "/dev/null") {
    return normalizePath(minusRaw, serviceSubpath);
  }
  return null;
}

export function splitDiffByFile(
  diff: string,
  serviceSubpath?: string
): Map<string, string> {
  const map = new Map<string, string>();
  if (!diff || !diff.trim()) {
    return map;
  }

  const lines = diff.split("\n");
  const hasGitHeaders = lines.some((line) => line.startsWith("diff --git "));

  let currentPath: string | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentPath) return;
    const text = currentLines.join("\n").trimEnd();
    if (!text) return;
    const prev = map.get(currentPath);
    map.set(currentPath, prev ? `${prev}\n\n${text}` : text);
  };

  if (hasGitHeaders) {
    for (const line of lines) {
      if (line.startsWith("diff --git ")) {
        flush();
        currentPath = extractPathFromGitHeader(line, serviceSubpath);
        currentLines = [line];
      } else if (currentPath) {
        currentLines.push(line);
      }
    }
    flush();
    return map;
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const nextLine = lines[i + 1] ?? "";
    if (line.startsWith("--- ") && nextLine.startsWith("+++ ")) {
      flush();
      currentPath = extractPathFromUnifiedHeader(line, nextLine, serviceSubpath);
      currentLines = [line];
    } else if (currentPath) {
      currentLines.push(line);
    }
  }
  flush();
  return map;
}

export function getDiffForFile(
  diffMap: Map<string, string>,
  filePath: string
): string {
  const direct = diffMap.get(filePath);
  if (direct) return direct;
  const norm = normalizePath(filePath);
  const normalizedHit = diffMap.get(norm);
  if (normalizedHit) return normalizedHit;
  for (const [key, val] of diffMap.entries()) {
    if (key.endsWith(`/${norm}`) || norm.endsWith(`/${key}`)) {
      return val;
    }
  }
  return "";
}
