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

test("decision branches render rule conditions, one default, repeated defaults and fallback labels", () => {
  const model: GraphModel = {
    flowName: "Decision Branches",
    label: "Decision Branches",
    nodes: [
      { id: "START", label: "Start", type: "start", properties: {} },
      {
        id: "DECIDE",
        label: "Decide",
        type: "decision",
        properties: {
          defaultConnectorLabel: "Fallback",
          rules: [
            {
              label: "Premium",
              conditionLogic: "and",
              conditions: [
                { leftValueReference: "Status", operator: "EqualTo", rightValue: { stringValue: "Gold" } },
                { leftValueReference: "Tier", operator: "NotEqualTo", rightValue: { stringValue: "Basic" } },
              ],
            },
          ],
        },
      },
      { id: "A", label: "A", type: "screen", properties: {} },
      { id: "B", label: "B", type: "screen", properties: {} },
      { id: "C", label: "C", type: "screen", properties: {} },
      { id: "D", label: "D", type: "screen", properties: {} },
    ],
    edges: [
      { id: "START->DECIDE", source: "START", target: "DECIDE", kind: "normal" },
      { id: "DECIDE->A", source: "DECIDE", target: "A", kind: "normal", label: "Premium" },
      { id: "DECIDE->B", source: "DECIDE", target: "B", kind: "normal", label: "Fallback" },
      { id: "DECIDE->C", source: "DECIDE", target: "C", kind: "normal", label: "Fallback" },
      { id: "DECIDE->D", source: "DECIDE", target: "D", kind: "normal" },
    ],
  };
  assert.deepEqual(buildOutline(model), [
    { depth: 0, text: "Trigger: Start" },
    { depth: 0, text: "1. Decide — Decision: 1 outcome + default" },
    { depth: 1, text: 'If Premium (Status EqualTo "Gold" and Tier NotEqualTo "Basic"):' },
    { depth: 2, text: "2. A — Screen: 0 components" },
    { depth: 1, text: "Otherwise (Fallback):" },
    { depth: 2, text: "3. B — Screen: 0 components" },
    { depth: 1, text: "If Fallback:" },
    { depth: 2, text: "4. C — Screen: 0 components" },
    { depth: 1, text: "If outcome:" },
    { depth: 2, text: "5. D — Screen: 0 components" },
  ]);
});

test("loop and wait branches render collection, after-last and otherwise headings", () => {
  const loopModel: GraphModel = {
    flowName: "Loop Branches",
    label: "Loop Branches",
    nodes: [
      { id: "START", label: "Start", type: "start", properties: {} },
      { id: "LOOP", label: "Loop", type: "loop", properties: { collectionReference: "Accounts" } },
      { id: "BARE", label: "Bare loop", type: "loop", properties: {} },
      { id: "A", label: "A", type: "screen", properties: {} },
      { id: "B", label: "B", type: "screen", properties: {} },
      { id: "C", label: "C", type: "screen", properties: {} },
    ],
    edges: [
      { id: "START->LOOP", source: "START", target: "LOOP", kind: "normal" },
      { id: "LOOP->A", source: "LOOP", target: "A", kind: "normal", label: "for each" },
      { id: "LOOP->B", source: "LOOP", target: "B", kind: "normal", label: "after all" },
      { id: "LOOP->BARE", source: "LOOP", target: "BARE", kind: "normal", label: "again" },
      { id: "BARE->C", source: "BARE", target: "C", kind: "normal", label: "for each" },
    ],
  };
  assert.deepEqual(buildOutline(loopModel), [
    { depth: 0, text: "Trigger: Start" },
    { depth: 0, text: "1. Loop — Loop: Each in {!Accounts}" },
    { depth: 1, text: "For each item in Accounts:" },
    { depth: 2, text: "2. A — Screen: 0 components" },
    { depth: 1, text: "After last item:" },
    { depth: 2, text: "3. B — Screen: 0 components" },
    { depth: 1, text: "again:" },
    { depth: 2, text: "4. Bare loop — Loop" },
    { depth: 3, text: "For each item:" },
    { depth: 4, text: "5. C — Screen: 0 components" },
  ]);

  const waitModel: GraphModel = {
    flowName: "Wait Branches",
    label: "Wait Branches",
    nodes: [
      { id: "START", label: "Start", type: "start", properties: {} },
      { id: "WAIT", label: "Wait", type: "wait", properties: {} },
      { id: "A", label: "A", type: "screen", properties: {} },
      { id: "B", label: "B", type: "screen", properties: {} },
    ],
    edges: [
      { id: "START->WAIT", source: "START", target: "WAIT", kind: "normal" },
      { id: "WAIT->A", source: "WAIT", target: "A", kind: "normal", label: "Approved" },
      { id: "WAIT->B", source: "WAIT", target: "B", kind: "normal" },
    ],
  };
  assert.deepEqual(buildOutline(waitModel), [
    { depth: 0, text: "Trigger: Start" },
    { depth: 0, text: "1. Wait — Wait: 0 events" },
    { depth: 1, text: "Otherwise (Approved):" },
    { depth: 2, text: "2. A — Screen: 0 components" },
    { depth: 1, text: "Otherwise:" },
    { depth: 2, text: "3. B — Screen: 0 components" },
  ]);
});

test("unlabelled branches use immediate and next path headings only when multiple routes exist", () => {
  const multipleStartPaths: GraphModel = {
    flowName: "Multiple Start Paths",
    label: "Multiple Start Paths",
    nodes: [
      { id: "START", label: "Start", type: "start", properties: {} },
      { id: "A", label: "A", type: "screen", properties: {} },
      { id: "B", label: "B", type: "screen", properties: {} },
    ],
    edges: [
      { id: "START->A", source: "START", target: "A", kind: "normal" },
      { id: "START->B", source: "START", target: "B", kind: "normal" },
    ],
  };
  assert.deepEqual(buildOutline(multipleStartPaths), [
    { depth: 0, text: "Trigger: Start" },
    { depth: 0, text: "Immediate path:" },
    { depth: 1, text: "1. A — Screen: 0 components" },
    { depth: 0, text: "Immediate path:" },
    { depth: 1, text: "2. B — Screen: 0 components" },
  ]);

  const screenModel: GraphModel = {
    flowName: "Screen Paths",
    label: "Screen Paths",
    nodes: [
      { id: "START", label: "Start", type: "start", properties: {} },
      { id: "SCREEN", label: "Screen", type: "screen", properties: {} },
      { id: "A", label: "A", type: "screen", properties: {} },
      { id: "B", label: "B", type: "screen", properties: {} },
      { id: "C", label: "C", type: "screen", properties: {} },
      { id: "D", label: "D", type: "screen", properties: {} },
    ],
    edges: [
      { id: "START->SCREEN", source: "START", target: "SCREEN", kind: "normal" },
      { id: "SCREEN->A", source: "SCREEN", target: "A", kind: "normal" },
      { id: "SCREEN->B", source: "SCREEN", target: "B", kind: "normal" },
      { id: "SCREEN->C", source: "SCREEN", target: "C", kind: "normal", label: "Named" },
      { id: "A->D", source: "A", target: "D", kind: "normal" },
    ],
  };
  assert.deepEqual(buildOutline(screenModel), [
    { depth: 0, text: "Trigger: Start" },
    { depth: 0, text: "1. Screen — Screen: 0 components" },
    { depth: 1, text: "Next path:" },
    { depth: 2, text: "2. A — Screen: 0 components" },
    { depth: 2, text: "3. D — Screen: 0 components" },
    { depth: 1, text: "Next path:" },
    { depth: 2, text: "4. B — Screen: 0 components" },
    { depth: 1, text: "Named:" },
    { depth: 2, text: "5. C — Screen: 0 components" },
  ]);
});
