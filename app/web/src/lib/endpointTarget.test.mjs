import assert from "node:assert/strict";
import test from "node:test";
import {
  detectEndpointTarget,
  extractOverrideModesFromConfig,
  isRemoteTargetReadyForAutoResolve,
} from "./endpointTarget.ts";

test("detectEndpointTarget classifies Cloud Run URLs", () => {
  const res = detectEndpointTarget(
    "https://ask-legal-service-dev-376665625916.asia-east2.run.app/askLegal/chat"
  );
  assert.equal(res.targetKind, "cloud_run");
  assert.equal(res.authMode, "gcloud-id-token");
  assert.equal(res.requestFormat, "gemini-contents");
  assert.equal(res.responseMode, "sse");
  assert.equal(res.needsRemoteResolution, false);
  assert.equal(res.supportsRemoteVerify, false);
});

test("detectEndpointTarget classifies local and Workbench URLs", () => {
  const localBare = detectEndpointTarget("localhost:8080/chat");
  assert.equal(localBare.targetKind, "local");
  assert.equal(localBare.normalizedEndpoint, "http://localhost:8080/chat");
  assert.equal(localBare.authMode, "none");
  assert.equal(localBare.supportsRemoteVerify, false);

  const wb = detectEndpointTarget(
    "https://demo.notebooks.googleusercontent.com/proxy/8080/chat"
  );
  assert.equal(wb.targetKind, "workbench");
  assert.equal(wb.authMode, "none");
  assert.equal(wb.supportsRemoteVerify, false);
});

test("detectEndpointTarget normalizes Vertex AI Reasoning Engine resource IDs and Console URLs", () => {
  const res = detectEndpointTarget(
    "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728"
  );
  assert.equal(res.targetKind, "vertex_agent_engine");
  assert.equal(
    res.normalizedEndpoint,
    "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728:streamQuery?alt=sse"
  );
  assert.equal(res.authMode, "gcloud-access-token");
  assert.equal(res.requestFormat, "adk-reasoning-engine");
  assert.equal(res.responseMode, "adk-stream");
  assert.equal(res.needsRemoteResolution, false);
  assert.equal(res.supportsRemoteVerify, true);
  assert.equal(isRemoteTargetReadyForAutoResolve(res), true);

  const streamUrl = detectEndpointTarget(
    "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728:streamQuery?alt=sse"
  );
  assert.equal(streamUrl.targetKind, "vertex_agent_engine");
  assert.equal(streamUrl.supportsRemoteVerify, true);
  assert.equal(isRemoteTargetReadyForAutoResolve(streamUrl), true);

  const queryRes = detectEndpointTarget(
    "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728:query"
  );
  assert.equal(queryRes.targetKind, "vertex_agent_engine");
  assert.equal(queryRes.responseMode, "adk-json");
  assert.equal(queryRes.supportsRemoteVerify, true);
});

test("detectEndpointTarget detects Gemini Enterprise Console URLs", () => {
  const res = detectEndpointTarget(
    "https://console.cloud.google.com/gemini-enterprise/locations/us/engines/andrew-testing-project_1794988674150/agentic/agents/8811782843636136239/details?project=gcp-prj-appl-gem-dev"
  );
  assert.equal(res.targetKind, "gemini_enterprise");
  assert.equal(res.needsRemoteResolution, true);
  assert.equal(res.supportsRemoteVerify, true);
  assert.equal(res.authMode, "gcloud-access-token");
  assert.equal(res.requestFormat, "adk-reasoning-engine");
  assert.equal(res.responseMode, "adk-stream");
  assert.match(res.discoveryAgentResource || "", /agents\/8811782843636136239$/);
  assert.equal(isRemoteTargetReadyForAutoResolve(res), true);
});

test("isRemoteTargetReadyForAutoResolve blocks premature partial typing", () => {
  const shortProject = detectEndpointTarget(
    "https://console.cloud.google.com/gemini-enterprise/locations/us/engines/app1/agentic/agents/881178/details?project=g"
  );
  assert.equal(isRemoteTargetReadyForAutoResolve(shortProject), false);

  const missingProject = detectEndpointTarget(
    "https://console.cloud.google.com/gemini-enterprise/locations/us/engines/app1/agentic/agents/881178/details"
  );
  assert.equal(isRemoteTargetReadyForAutoResolve(missingProject), false);

  const shortEngineId = detectEndpointTarget(
    "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/12"
  );
  assert.equal(shortEngineId.supportsRemoteVerify, true);
  assert.equal(isRemoteTargetReadyForAutoResolve(shortEngineId), false);

  const shortVertexProject = detectEndpointTarget(
    "projects/abc/locations/us-central1/reasoningEngines/123456"
  );
  assert.equal(isRemoteTargetReadyForAutoResolve(shortVertexProject), false);
});

test("extractOverrideModesFromConfig collapses defaults to auto while preserving bespoke overrides", () => {
  const emptySuite = extractOverrideModesFromConfig({
    endpoint: "",
    auth: { mode: "none" },
    response: { mode: "sse" },
  });
  assert.deepEqual(emptySuite, {
    authOverride: "auto",
    requestOverride: "auto",
    responseOverride: "auto",
  });

  const matchingCloudRun = extractOverrideModesFromConfig({
    endpoint: "https://svc-dev.asia-east2.run.app/chat",
    auth: { mode: "gcloud-id-token" },
    request: { format: "gemini-contents" },
    response: { mode: "sse" },
  });
  assert.deepEqual(matchingCloudRun, {
    authOverride: "auto",
    requestOverride: "auto",
    responseOverride: "auto",
  });

  const bespokeCloudRun = extractOverrideModesFromConfig({
    endpoint: "https://svc-dev.asia-east2.run.app/chat",
    auth: { mode: "bearer-env" },
    request: { format: "openai-messages" },
    response: { mode: "json" },
  });
  assert.deepEqual(bespokeCloudRun, {
    authOverride: "bearer-env",
    requestOverride: "openai-messages",
    responseOverride: "json",
  });
});
