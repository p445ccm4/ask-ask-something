import assert from "node:assert/strict";
import test from "node:test";
import { getDiffForFile, splitDiffByFile } from "./diffUtils.ts";

test("splitDiffByFile parses git diff chunks and strips service_subpath", () => {
  const raw = [
    "diff --git a/ask-hr-service/src/agent.py b/ask-hr-service/src/agent.py",
    "index 1111111..2222222 100644",
    "--- a/ask-hr-service/src/agent.py",
    "+++ b/ask-hr-service/src/agent.py",
    "@@ -1,2 +1,2 @@",
    "-old",
    "+new",
    "",
    "diff --git a/ask-hr-service/README.md b/ask-hr-service/README.md",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/ask-hr-service/README.md",
    "@@ -0,0 +1,1 @@",
    "+hello",
  ].join("\n");

  const map = splitDiffByFile(raw, "ask-hr-service");
  assert.equal(map.size, 2);
  assert.match(getDiffForFile(map, "src/agent.py"), /\+new/);
  assert.doesNotMatch(getDiffForFile(map, "src/agent.py"), /README\.md/);
  assert.match(getDiffForFile(map, "README.md"), /\+hello/);
});

test("splitDiffByFile parses difflib unified_diff chunks from promote mode", () => {
  const raw = [
    "--- uat/src/prompt.py",
    "+++ dev/src/prompt.py",
    "@@ -10,1 +10,1 @@",
    "-uat prompt",
    "+dev prompt",
    "",
    "--- /dev/null",
    "+++ dev/src/new_helper.py",
    "@@ -0,0 +1,2 @@",
    "+def helper():",
    "+    return True",
  ].join("\n");

  const map = splitDiffByFile(raw, "ask-hr-service");
  assert.equal(map.size, 2);
  assert.match(getDiffForFile(map, "src/prompt.py"), /\+dev prompt/);
  assert.doesNotMatch(getDiffForFile(map, "src/prompt.py"), /new_helper/);
  assert.match(getDiffForFile(map, "src/new_helper.py"), /def helper/);
});
