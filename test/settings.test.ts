import { test } from "node:test";
import assert from "node:assert/strict";
import {
  THEME_STORAGE_KEY,
  VIEW_STORAGE_KEY,
  readSetting,
  resolveTheme,
  writeSetting,
} from "../src/render/browser/settings.ts";

function installStorage(storage: Pick<Storage, "getItem" | "setItem">): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage as unknown as Storage,
  });
  return () => {
    if (original) {
      Object.defineProperty(globalThis, "localStorage", original);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  };
}

test("writeSetting stores values under the requested keys", () => {
  const values = new Map<string, string>();
  const restore = installStorage({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
  try {
    writeSetting(THEME_STORAGE_KEY, "dark");
    writeSetting(VIEW_STORAGE_KEY, "changes");
    assert.deepEqual(
      [...values],
      [
        [THEME_STORAGE_KEY, "dark"],
        [VIEW_STORAGE_KEY, "changes"],
      ],
    );
  } finally {
    restore();
  }
});

test("writeSetting ignores storage failures", () => {
  const restore = installStorage({
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError: storage is disabled");
    },
  });
  try {
    assert.doesNotThrow(() => writeSetting(THEME_STORAGE_KEY, "light"));
  } finally {
    restore();
  }
});

test("readSetting returns stored values and null for missing keys", () => {
  const values = new Map<string, string>([[THEME_STORAGE_KEY, "light"]]);
  const restore = installStorage({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
  try {
    assert.equal(readSetting(THEME_STORAGE_KEY), "light");
    assert.equal(readSetting(VIEW_STORAGE_KEY), null);
  } finally {
    restore();
  }
});

test("readSetting returns null when reading storage throws", () => {
  const requestedKeys: string[] = [];
  const restore = installStorage({
    getItem: (key) => {
      requestedKeys.push(key);
      throw new Error("SecurityError: storage is blocked");
    },
    setItem: () => undefined,
  });
  try {
    assert.equal(readSetting(THEME_STORAGE_KEY), null);
    assert.deepEqual(requestedKeys, [THEME_STORAGE_KEY]);
  } finally {
    restore();
  }
});

test("resolveTheme returns a known theme", () => {
  assert.equal(resolveTheme("dark"), "dark");
  assert.equal(resolveTheme("light"), "light");
});

test("resolveTheme falls back to system for unknown or missing values", () => {
  assert.equal(resolveTheme("system"), "system");
  assert.equal(resolveTheme("purple"), "system");
  assert.equal(resolveTheme(""), "system");
  assert.equal(resolveTheme(null), "system");
  assert.equal(resolveTheme(undefined), "system");
});
