import assert from "node:assert/strict";
import test from "node:test";
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  normalizeThemePreference,
  readStoredThemePreference,
  resolveThemePreference,
  writeStoredThemePreference,
} from "./theme.ts";

test("normalizeThemePreference recognizes light/dark and defaults unknown values to system", () => {
  assert.equal(normalizeThemePreference("light"), "light");
  assert.equal(normalizeThemePreference("dark"), "dark");
  assert.equal(normalizeThemePreference("system"), "system");
  assert.equal(normalizeThemePreference(null), "system");
  assert.equal(normalizeThemePreference(undefined), "system");
  assert.equal(normalizeThemePreference("auto"), "system");
});

test("resolveThemePreference resolves explicit overrides and system preference", () => {
  assert.equal(resolveThemePreference("light", true), "light");
  assert.equal(resolveThemePreference("light", false), "light");
  assert.equal(resolveThemePreference("dark", true), "dark");
  assert.equal(resolveThemePreference("dark", false), "dark");
  assert.equal(resolveThemePreference("system", true), "dark");
  assert.equal(resolveThemePreference("system", false), "light");
});

test("readStoredThemePreference and writeStoredThemePreference persist light/dark and clear on system", () => {
  const store = new Map();
  const mockStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };

  assert.equal(readStoredThemePreference(mockStorage), "system");

  writeStoredThemePreference("dark", mockStorage);
  assert.equal(store.get(THEME_STORAGE_KEY), "dark");
  assert.equal(readStoredThemePreference(mockStorage), "dark");

  writeStoredThemePreference("light", mockStorage);
  assert.equal(store.get(THEME_STORAGE_KEY), "light");
  assert.equal(readStoredThemePreference(mockStorage), "light");

  writeStoredThemePreference("system", mockStorage);
  assert.equal(store.has(THEME_STORAGE_KEY), false);
  assert.equal(readStoredThemePreference(mockStorage), "system");
});

test("applyThemeToDocument toggles dark class and colorScheme", () => {
  const classes = new Set();
  const mockRoot = {
    classList: {
      toggle: (name, force) => {
        if (force) {
          classes.add(name);
          return true;
        }
        classes.delete(name);
        return false;
      },
    },
    style: {
      colorScheme: "",
    },
  };

  applyThemeToDocument("dark", mockRoot);
  assert.equal(classes.has("dark"), true);
  assert.equal(mockRoot.style.colorScheme, "dark");

  applyThemeToDocument("light", mockRoot);
  assert.equal(classes.has("dark"), false);
  assert.equal(mockRoot.style.colorScheme, "light");
});
