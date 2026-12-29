import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickFlowAndVersions } from "../src/cli-prompt.ts";
import type { FlowVersion } from "../src/io/read-flow-from-org.ts";

function flowVersion(versionNumber: number, developerName = "My_Flow"): FlowVersion {
  return {
    developerName,
    versionNumber,
    status: "Active",
    label: `Version ${versionNumber}`,
    lastModifiedBy: "Test User",
    lastModifiedDate: "2026-07-18",
  };
}

async function pickFromAnswer(answer: string, versions: FlowVersion[]) {
  const output = new PassThrough();
  output.resume();
  return await pickFlowAndVersions(versions, "My_Flow", Readable.from([`${answer}\n`]), output);
}

test("interactive picker resolves choices by exact version number", async () => {
  const selection = await pickFromAnswer("2 1", [flowVersion(1), flowVersion(2)]);
  assert.deepEqual(selection, { developerName: "My_Flow", fromVersion: 2, toVersion: 1 });
});

test("interactive picker rejects non-integer version choices", async () => {
  await assert.rejects(() => pickFromAnswer("1 abc", [flowVersion(1), flowVersion(2)]), {
    name: "Error",
    message: "Choose two different flow versions.",
  });
});

test("interactive picker falls back to positional choices when version numbers differ", async () => {
  const selection = await pickFromAnswer("1 2", [flowVersion(5), flowVersion(7)]);
  assert.deepEqual(selection, { developerName: "My_Flow", fromVersion: 5, toVersion: 7 });
});

test("interactive picker rejects positional choices outside the version list", async () => {
  await assert.rejects(() => pickFromAnswer("1 9", [flowVersion(5), flowVersion(7)]), {
    name: "Error",
    message: "Choose two different flow versions.",
  });
});

test("interactive picker rejects duplicate version choices", async () => {
  await assert.rejects(() => pickFromAnswer("2 2", [flowVersion(1), flowVersion(2)]), {
    name: "Error",
    message: "Choose two different flow versions.",
  });
});
