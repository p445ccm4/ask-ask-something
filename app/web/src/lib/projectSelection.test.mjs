import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTIVE_PROJECT_STORAGE_KEY,
  buildProjectDocumentTitle,
  decodeProjectParam,
  getHomePickerHref,
  getNewProjectHref,
  getProjectHref,
  parseRunIndexParam,
  readStoredProjectId,
  resolveActiveProjectId,
  resolveProjectEnv,
  writeStoredProjectId,
} from "./projectSelection.ts";

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

const PROJECTS = [
  {
    id: "ask-hr",
    name: "AskHR",
    active_env: "dev",
    configured_envs: ["dev", "uat"],
  },
  {
    id: "ask-legal",
    name: "AskLegal",
    active_env: "uat",
    configured_envs: ["sbx", "uat", "prod"],
  },
];

test("resolveActiveProjectId returns empty string on fresh visit even when projects exist", () => {
  assert.equal(
    resolveActiveProjectId({
      projects: PROJECTS,
      preferredId: undefined,
      currentId: "",
      storedId: "",
    }),
    ""
  );
});

test("resolveActiveProjectId prefers preferredId > currentId > storedId when no routeProjectId is set", () => {
  assert.equal(
    resolveActiveProjectId({
      projects: PROJECTS,
      preferredId: "ask-legal",
      currentId: "ask-hr",
      storedId: "ask-hr",
    }),
    "ask-legal"
  );

  assert.equal(
    resolveActiveProjectId({
      projects: PROJECTS,
      preferredId: "missing",
      currentId: "ask-hr",
      storedId: "ask-legal",
    }),
    "ask-hr"
  );

  assert.equal(
    resolveActiveProjectId({
      projects: PROJECTS,
      preferredId: undefined,
      currentId: "",
      storedId: "ask-legal",
    }),
    "ask-legal"
  );
});

test("resolveActiveProjectId strictly honors routeProjectId and never falls back to storedId", () => {
  assert.equal(
    resolveActiveProjectId({
      projects: PROJECTS,
      routeProjectId: "ask-hr",
      preferredId: "ask-legal",
      currentId: "ask-legal",
      storedId: "ask-legal",
    }),
    "ask-hr"
  );

  assert.equal(
    resolveActiveProjectId({
      projects: PROJECTS,
      routeProjectId: "deleted-project",
      preferredId: "ask-legal",
      currentId: "ask-legal",
      storedId: "ask-legal",
    }),
    ""
  );
});

test("resolveActiveProjectId ignores stale storedId not present in projects", () => {
  assert.equal(
    resolveActiveProjectId({
      projects: PROJECTS,
      preferredId: undefined,
      currentId: "",
      storedId: "deleted-project",
    }),
    ""
  );
});

test("resolveProjectEnv honors valid configured requestedEnv and falls back safely", () => {
  assert.equal(
    resolveProjectEnv({
      project: PROJECTS[0],
      requestedEnv: "UAT",
    }),
    "uat"
  );

  assert.equal(
    resolveProjectEnv({
      project: PROJECTS[0],
      requestedEnv: "prod",
    }),
    "dev"
  );

  assert.equal(
    resolveProjectEnv({
      project: PROJECTS[1],
      requestedEnv: "invalid",
      fallbackEnv: "sbx",
    }),
    "sbx"
  );

  assert.equal(
    resolveProjectEnv({
      project: {
        id: "empty-envs",
        name: "Empty",
        active_env: "dev",
        configured_envs: [],
      },
      requestedEnv: "uat",
    }),
    "uat"
  );
});

test("readStoredProjectId and writeStoredProjectId persist and clear safely", () => {
  const storage = createMemoryStorage();
  assert.equal(readStoredProjectId(storage), "");

  writeStoredProjectId("ask-legal", storage);
  assert.equal(storage.getItem(ACTIVE_PROJECT_STORAGE_KEY), "ask-legal");
  assert.equal(readStoredProjectId(storage), "ask-legal");

  writeStoredProjectId("", storage);
  assert.equal(storage.getItem(ACTIVE_PROJECT_STORAGE_KEY), null);
  assert.equal(readStoredProjectId(storage), "");
});

test("getProjectHref encodes project IDs and optional query params cleanly", () => {
  assert.equal(getHomePickerHref(), "/?pick=1");
  assert.equal(getNewProjectHref(), "/new");
  assert.equal(getProjectHref("   "), "/");
  assert.equal(getProjectHref("ask-hr"), "/projects/ask-hr");
  assert.equal(getProjectHref("my project/1"), "/projects/my%20project%2F1");
  assert.equal(
    getProjectHref("ask-hr", { env: "uat" }),
    "/projects/ask-hr?env=uat"
  );
  assert.equal(
    getProjectHref("ask-hr", { env: "dev", suiteId: "core-v1", jobId: "job_123" }),
    "/projects/ask-hr?env=dev&suite=core-v1&job=job_123"
  );
  assert.equal(
    getProjectHref("ask-hr", { env: "invalid", suiteId: "  ", jobId: "" }),
    "/projects/ask-hr"
  );
  assert.equal(
    getProjectHref("ask-hr", {
      env: "dev",
      suiteId: "core-v1",
      jobId: "job_123",
      caseId: "CASE-01",
      runIndex: 3,
    }),
    "/projects/ask-hr?env=dev&suite=core-v1&job=job_123&case=CASE-01&run=3"
  );
  assert.equal(
    getProjectHref("ask-hr", {
      env: "dev",
      caseId: "",
      runIndex: 3,
    }),
    "/projects/ask-hr?env=dev"
  );
  assert.equal(
    getProjectHref("ask-hr", {
      env: "dev",
      caseId: "CASE-01",
      runIndex: 0,
    }),
    "/projects/ask-hr?env=dev&case=CASE-01"
  );
});

test("parseRunIndexParam parses positive integer run indices safely", () => {
  assert.equal(parseRunIndexParam("1"), 1);
  assert.equal(parseRunIndexParam(" 12 "), 12);
  assert.equal(parseRunIndexParam("0"), null);
  assert.equal(parseRunIndexParam("-2"), null);
  assert.equal(parseRunIndexParam("2.5"), null);
  assert.equal(parseRunIndexParam("abc"), null);
  assert.equal(parseRunIndexParam(null), null);
  assert.equal(parseRunIndexParam(undefined), null);
});

test("decodeProjectParam decodes URL segments safely", () => {
  assert.equal(decodeProjectParam("ask-hr"), "ask-hr");
  assert.equal(decodeProjectParam("my%20project%2F1"), "my project/1");
  assert.equal(decodeProjectParam(["ask-legal", "ignored"]), "ask-legal");
  assert.equal(decodeProjectParam("%E0%A4%A"), "%E0%A4%A");
  assert.equal(decodeProjectParam(undefined), "");
});

test("buildProjectDocumentTitle formats active project cleanly", () => {
  assert.equal(
    buildProjectDocumentTitle("AskHR"),
    "AskHR · AskAsk* Workbench"
  );
  assert.equal(
    buildProjectDocumentTitle("  AskLegal  "),
    "AskLegal · AskAsk* Workbench"
  );
  assert.equal(
    buildProjectDocumentTitle(""),
    "AskAsk* Workbench — Multi-Env Eval & Maintainer"
  );
  assert.equal(
    buildProjectDocumentTitle(undefined),
    "AskAsk* Workbench — Multi-Env Eval & Maintainer"
  );
});
