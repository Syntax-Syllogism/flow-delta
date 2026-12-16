import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("release version sync updates the single install used by each CI example", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flow-delta-example-version-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "examples"));
  const path = join(root, "scripts", "sync-example-version.mjs");
  copyFileSync(new URL("../scripts/sync-example-version.mjs", import.meta.url), path);
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "3.42.5" }));
  const examples = ["github-actions.yml", "gitlab-ci.yml"];
  for (const file of examples) {
    copyFileSync(new URL(`../examples/${file}`, import.meta.url), join(root, "examples", file));
  }

  execFileSync(process.execPath, [path]);

  for (const file of examples) {
    const example = readFileSync(join(root, "examples", file), "utf8");
    assert.deepEqual(example.match(/@syntax-syllogism\/flow-delta@[^\s]+/g), ["@syntax-syllogism/flow-delta@^3.42"]);
    for (const bin of ["flow-delta", "flexipage-delta"]) {
      const platform = file === "gitlab-ci.yml" ? "gitlab" : "github";
      assert.ok(example.includes(`./node_modules/.bin/${bin} `), file);
      assert.ok(example.includes(`./node_modules/.bin/${bin}-${platform} `), file);
    }
  }
});
