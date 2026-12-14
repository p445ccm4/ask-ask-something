import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSaveEnvironmentsPayload,
  getActiveRepoPath,
  getProjectPrimaryEndpoint,
  getRepoEnvs,
  inferProjectNameFromConfig,
  projectMatchesQuery,
} from "./projectEnvConfig.ts";

test("getRepoEnvs returns only environments with non-empty repo paths in canonical order", () => {
  assert.deepEqual(getRepoEnvs(null), []);
  assert.deepEqual(
    getRepoEnvs({
      environments: { uat: " /srv/uat ", dev: "", prod: "/srv/prod" },
    }),
    ["uat", "prod"]
  );
  assert.deepEqual(
    getRepoEnvs({
      environments: { dev: "  " },
    }),
    []
  );
});

test("getActiveRepoPath returns strictly the selected env repo without falling back to another env", () => {
  const mixed = {
    environments: { dev: "/srv/dev" },
  };
  assert.equal(getActiveRepoPath(mixed, "dev"), "/srv/dev");
  assert.equal(getActiveRepoPath(mixed, "uat"), "");
  assert.equal(getActiveRepoPath(null, "dev"), "");
});

test("getProjectPrimaryEndpoint prefers active_env endpoint and falls back to configured envs", () => {
  assert.equal(
    getProjectPrimaryEndpoint({
      active_env: "uat",
      configured_envs: ["dev", "uat"],
      env_endpoints: {
        dev: { endpoint: "https://dev.example.com/chat" },
        uat: { endpoint: "https://uat.example.com/chat" },
      },
      env_eval: {},
    }),
    "https://uat.example.com/chat"
  );

  assert.equal(
    getProjectPrimaryEndpoint({
      active_env: "dev",
      configured_envs: ["dev", "uat"],
      env_endpoints: { dev: {} },
      env_eval: {
        uat: {
          endpoint: "https://uat-eval.example.com/chat",
          total_cases: 0,
          evaluated_cases: 0,
          pass_count: 0,
          partial_count: 0,
          fail_count: 0,
          score_pct: 0,
          suite_count: 0,
        },
      },
    }),
    "https://uat-eval.example.com/chat"
  );
});

test("projectMatchesQuery matches names, ids, repo paths, endpoint URLs, and display names", () => {
  const proj = {
    id: "ask-hr",
    name: "AskHR",
    path: "",
    environments: {},
    active_env: "uat",
    configured_envs: ["uat"],
    env_endpoints: {
      uat: {
        endpoint: "https://hr-bot.example.com/chat",
        display_name: "HR Concierge",
      },
    },
  };
  assert.equal(projectMatchesQuery(proj, "hr-bot.example.com"), true);
  assert.equal(projectMatchesQuery(proj, "concierge"), true);
  assert.equal(projectMatchesQuery(proj, "nonexistent"), false);
});

test("inferProjectNameFromConfig infers from repo tail, then displayName, then endpoint host", () => {
  assert.equal(
    inferProjectNameFromConfig(
      { dev: "/home/user/repos/my-agent/" },
      { dev: { endpoint: "https://bot.example.com/chat" } }
    ),
    "my-agent"
  );
  assert.equal(
    inferProjectNameFromConfig(
      {},
      { sbx: { endpoint: "https://bot.example.com/chat", displayName: "Support Agent" } }
    ),
    "Support Agent"
  );
  assert.equal(
    inferProjectNameFromConfig(
      {},
      { uat: { endpoint: "https://api.askhr.internal:8080/chat" } }
    ),
    "api.askhr.internal"
  );
  assert.equal(inferProjectNameFromConfig({}, {}), "New Project");
});

test("buildSaveEnvironmentsPayload keeps empty strings in edit mode and omits them in create mode", () => {
  assert.deepEqual(
    buildSaveEnvironmentsPayload("create", {
      sbx: " ",
      dev: " /srv/dev ",
    }),
    { dev: "/srv/dev" }
  );
  assert.deepEqual(
    buildSaveEnvironmentsPayload("edit", {
      dev: "/srv/dev",
      uat: " ",
    }),
    { sbx: "", dev: "/srv/dev", uat: "", prod: "" }
  );
});
