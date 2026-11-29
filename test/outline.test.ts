import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildModel } from "../src/model/build-model.ts";
import { extractFlowHeader } from "../src/model/flow-header.ts";
import type { GraphModel } from "../src/model/graph-model.ts";
import { buildOutline, parseOutlineFlow, renderOutlineMarkdown, withOutlineConnectors } from "../src/render/outline.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixtures = join(root, "fixtures");
const goldens = join(root, "test", "goldens", "outline");
const extension = ".flow-meta.xml";
const parseFixtures = readdirSync(join(fixtures, "parse")).filter((file) => file.endsWith(extension));
const diffFixtures = readdirSync(join(fixtures, "diff"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name);
const cases = [
  ...parseFixtures
    .filter((file) => file !== "missing_transition_node.flow-meta.xml")
    .map((file) => ({ name: file.slice(0, -extension.length), path: join("parse", file) })),
  ...diffFixtures.map((name) => ({ name, path: join("diff", name, "before.flow-meta.xml") })),
  { name: "fault_path_after", path: join("diff", "fault_path", "after.flow-meta.xml") },
];

async function fixtureOutline(path: string) {
  const xml = readFileSync(join(fixtures, path), "utf8");
  const parsed = await parseOutlineFlow(xml);
  const model = buildModel(parsed);
  model.header = await extractFlowHeader(xml);
  const outlineModel = withOutlineConnectors(model, parsed);
  const meta = { label: model.label, ...model.header, source: path, generatedAt: "", toolVersion: "test" };
  return renderOutlineMarkdown(outlineModel, meta) + "\n";
}

for (const { name, path } of cases) {
  test(`outline golden for ${name}`, async () => {
    const result = await fixtureOutline(path);
    assert.equal(result, readFileSync(join(goldens, `${name}.md`), "utf8"));
    assert.equal(await fixtureOutline(path), result);
  });
}

test("loop, wait, fault and merge branches stay beneath their owners", async () => {
  const outline = await fixtureOutline("parse/loop_wait.flow-meta.xml");
  assert.match(
    outline,
    /^  For each item in Accounts:\n    2\. Assign Name — Assignment: CurrentAccount.Name = "Reviewed"\n    → go to Loop Accounts \(#1\)$/m,
  );
  assert.match(outline, /^  After last item:\n    3\. Wait for Approval — Wait: 2 events$/m);
  assert.match(
    outline,
    /^      When Approved:\n        4\. Save Approval — Assignment: 0 assignments\n        5\. Finish — Assignment: 0 assignments$/m,
  );
  assert.match(outline, /^      When Expired:\n        → go to Finish \(#5\)$/m);
  assert.match(outline, /^      Otherwise \(No approval needed\):\n        → go to Finish \(#5\)$/m);
  assert.match(outline, /^      On error:\n        6\. Log Error — Action: apex · LogError$/m);
  assert.match(outline, /^Unreachable elements:\n  7\. Unused —/m);
  assert.equal(outline.match(/^\s*\d+\. Finish —/gm)?.length, 1);
});

test("cycles, missing starts, faults and repeated async path types are explicit", async () => {
  assert.match(await fixtureOutline("parse/circular_transition.flow-meta.xml"), /→ go to myLoop \(#1\)/);
  assert.match(await fixtureOutline("parse/no_start_node.flow-meta.xml"), /^\(no start element\)$/m);
  assert.match(await fixtureOutline("diff/fault_path/after.flow-meta.xml"), /On error:/);
  const asyncPaths = await fixtureOutline("parse/multiple_async_paths.flow-meta.xml");
  assert.match(asyncPaths, /^AsyncAfterCommit:\n  \d+\. async update 1 —/m);
  assert.match(asyncPaths, /^AsyncAfterCommit:\n  \d+\. async update 2 —/m);
  assert.match(
    await fixtureOutline("parse/non_async_scheduled_path.flow-meta.xml"),
    /RecordField\)?:\n  \d+\. scheduled update —/,
  );
});

test("multiple start nodes walk in model order and a startless graph lists its real elements", () => {
  const model: GraphModel = {
    flowName: "Multiple Starts",
    label: "Multiple Starts",
    nodes: [
      { id: "B", label: "First Start", type: "start", properties: { object: "Account" } },
      { id: "A", label: "Second Start", type: "start", properties: { object: "Contact" } },
      { id: "C", label: "Shared", type: "screen", properties: {} },
      { id: "END", label: "End", type: "end", properties: {} },
    ],
    edges: [
      { id: "B-C", source: "B", target: "C", kind: "normal" },
      { id: "A-C", source: "A", target: "C", kind: "normal" },
      { id: "C-END", source: "C", target: "END", kind: "normal" },
    ],
  };
  assert.deepEqual(buildOutline(model), [
    { depth: 0, text: "Trigger: Account" },
    { depth: 0, text: "1. Shared — Screen: 0 components" },
    { depth: 0, text: "Trigger: Contact" },
    { depth: 0, text: "→ go to Shared (#1)" },
  ]);
  assert.deepEqual(buildOutline({ ...model, nodes: model.nodes.slice(2) }), [
    { depth: 0, text: "(no start element)" },
    { depth: 0, text: "1. Shared — Screen: 0 components" },
  ]);
});

test("a broken connector still fails parsing", async () => {
  await assert.rejects(fixtureOutline("parse/missing_transition_node.flow-meta.xml"), /Could not find connected node/);
});
