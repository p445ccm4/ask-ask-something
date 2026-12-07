import assert from "node:assert/strict";
import test from "node:test";
import { readEvalActorName, writeEvalActorName } from "./evalActor.ts";

test("evalActor gracefully handles missing window (SSR)", () => {
  const prevWindow = globalThis.window;
  delete globalThis.window;
  try {
    assert.equal(readEvalActorName(), "");
    assert.doesNotThrow(() => writeEvalActorName("Alice"));
  } finally {
    if (prevWindow !== undefined) {
      globalThis.window = prevWindow;
    }
  }
});

test("evalActor reads, trims, and clears actor name in localStorage", () => {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
      removeItem: (k) => {
        store.delete(k);
      },
    },
  };
  try {
    assert.equal(readEvalActorName(), "");
    writeEvalActorName("  Kenny  ");
    assert.equal(readEvalActorName(), "Kenny");
    writeEvalActorName("   ");
    assert.equal(readEvalActorName(), "");
  } finally {
    if (prevWindow !== undefined) {
      globalThis.window = prevWindow;
    } else {
      delete globalThis.window;
    }
  }
});
