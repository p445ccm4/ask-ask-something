import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

const rawBasePath = (process.env.NEXT_PUBLIC_BASE_PATH || "")
  .trim()
  .replace(/\/+$/, "");
const basePath =
  rawBasePath && !rawBasePath.startsWith("/") ? `/${rawBasePath}` : rawBasePath;

const repoRoot = path.resolve(__dirname, "../..");

function runGit(args: string): string {
  try {
    return execSync(`git ${args}`, {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
  } catch {
    return "";
  }
}

function readPackageVersion(packageDir: string): string {
  try {
    const raw = fs.readFileSync(path.join(packageDir, "package.json"), "utf-8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version.trim() : "";
  } catch {
    return "";
  }
}

function resolveAppBuildEnv(
  rootDir: string,
  packageDir: string
): Record<string, string> {
  const hasGitRoot = fs.existsSync(path.join(rootDir, ".git"));
  const readGit = (envKey: string, gitArgs: string): string =>
    process.env[envKey] || (hasGitRoot ? runGit(gitArgs) : "");

  const gitCommit = readGit("NEXT_PUBLIC_APP_COMMIT", "rev-parse --short=7 HEAD");
  const gitTag = readGit("NEXT_PUBLIC_APP_TAG", "describe --tags --abbrev=0");
  const gitDescribe = readGit(
    "NEXT_PUBLIC_APP_DESCRIBE",
    "describe --tags --always --dirty"
  );
  const gitDirty =
    process.env.NEXT_PUBLIC_APP_DIRTY ||
    (hasGitRoot && runGit("status --porcelain --untracked-files=no")
      ? "true"
      : "false");
  const pkgVersion = readPackageVersion(packageDir);
  const tagVersion =
    gitTag && /^v?\d+\.\d+\.\d+/.test(gitTag) ? gitTag.replace(/^v/, "") : "";
  const appVersion =
    process.env.NEXT_PUBLIC_APP_VERSION || pkgVersion || tagVersion || "0.1.0";
  const effectiveTag =
    process.env.NEXT_PUBLIC_APP_TAG ||
    (tagVersion === appVersion ? gitTag : "");

  return {
    NEXT_PUBLIC_APP_VERSION: appVersion,
    NEXT_PUBLIC_APP_COMMIT: gitCommit,
    NEXT_PUBLIC_APP_DIRTY: gitDirty,
    NEXT_PUBLIC_APP_TAG: effectiveTag,
    NEXT_PUBLIC_APP_DESCRIBE: gitDescribe,
  };
}

const nextConfig: NextConfig = {
  basePath: basePath || undefined,
  reactStrictMode: true,
  env: resolveAppBuildEnv(repoRoot, __dirname),
  experimental: {
    externalDir: true,
  },
  webpack: (config) => {
    config.resolve.modules = [
      ...(config.resolve.modules ?? ["node_modules"]),
      path.resolve(__dirname, "node_modules"),
    ];
    return config;
  },
};

export default nextConfig;
