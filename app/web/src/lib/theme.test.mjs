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

test("normalizeThemePreference recognizes light/dark and defaults unknown or system values to light", () => {
  assert.equal(normalizeThemePreference("light"), "light");
  assert.equal(normalizeThemePreference("dark"), "dark");
  assert.equal(normalizeThemePreference("system"), "light");
  assert.equal(normalizeThemePreference(null), "light");
  assert.equal(normalizeThemePreference(undefined), "light");
  assert.equal(normalizeThemePreference("auto"), "light");
});

test("resolveThemePreference resolves light and dark preferences", () => {
  assert.equal(resolveThemePreference("light"), "light");
  assert.equal(resolveThemePreference("dark"), "dark");
});

test("readStoredThemePreference and writeStoredThemePreference persist light/dark", () => {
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

  assert.equal(readStoredThemePreference(mockStorage), "light");

  writeStoredThemePreference("dark", mockStorage);
  assert.equal(store.get(THEME_STORAGE_KEY), "dark");
  assert.equal(readStoredThemePreference(mockStorage), "dark");

  writeStoredThemePreference("light", mockStorage);
  assert.equal(store.get(THEME_STORAGE_KEY), "light");
  assert.equal(readStoredThemePreference(mockStorage), "light");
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
