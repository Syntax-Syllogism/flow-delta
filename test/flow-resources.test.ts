import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFlowHeader } from "../src/model/flow-header.ts";
import { compareResources, extractFlowResources } from "../src/model/flow-resources.ts";
import { diffModel } from "../src/diff/diff-model.ts";
import { main } from "../src/cli.ts";
import { buildFullModel } from "../src/cli/artifacts.ts";
import { Parser } from "xml2js";
import { ROOT, SAMPLE_XML } from "./flow-helpers.ts";
import { git } from "./git-helpers.ts";

test("extractFlowHeader returns curated root scalar attributes only", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <apiVersion>59.0</apiVersion>
  <description>Line one</description>
  <interviewLabel>Header {!$Flow.CurrentDateTime}</interviewLabel>
  <isTemplate>false</isTemplate>
  <processMetadataValues><name>BuilderType</name></processMetadataValues>
  <processType>AutoLaunchedFlow</processType>
  <runInMode>SystemModeWithoutSharing</runInMode>
  <status>Active</status>
  <triggerOrder>10</triggerOrder>
</Flow>`;

  assert.deepEqual(await extractFlowHeader(xml), {
    status: "Active",
    processType: "AutoLaunchedFlow",
    runInMode: "SystemModeWithoutSharing",
    apiVersion: "59.0",
    triggerOrder: "10",
    description: "Line one",
    interviewLabel: "Header {!$Flow.CurrentDateTime}",
    isTemplate: "false",
  });
});

test("extractFlowHeader omits missing keys and tolerates malformed XML", async () => {
  assert.deepEqual(await extractFlowHeader("<Flow><status>Draft</status></Flow>"), { status: "Draft" });
  assert.deepEqual(await extractFlowHeader("<Flow><description><nested>value</nested></description></Flow>"), {});
  assert.deepEqual(await extractFlowHeader("<Package><types /></Package>"), {});
  assert.deepEqual(await extractFlowHeader("<not xml"), {});
});

test("extractFlowResources extracts all seven kinds, preserves description, and throws on malformed XML", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <formulas>
    <name>F1</name>
    <description>Formula desc</description>
    <dataType>Date</dataType>
    <expression>TODAY() + 7</expression>
  </formulas>
  <constants>
    <name>C1</name>
    <dataType>Number</dataType>
    <value><numberValue>10</numberValue></value>
  </constants>
  <variables>
    <name>V1</name>
    <dataType>String</dataType>
    <isOutput>false</isOutput>
  </variables>
  <choices>
    <name>Ch1</name>
    <choiceText>Yes</choiceText>
  </choices>
  <textTemplates>
    <name>T1</name>
    <text>&lt;p&gt;Hi&lt;/p&gt;</text>
  </textTemplates>
  <dynamicChoiceSets>
    <name>D1</name>
    <object>Account</object>
    <filters><field>Name</field><operator>EqualTo</operator><value><stringValue>A</stringValue></value></filters>
    <outputAssignments><assignToReference>V1</assignToReference><field>Id</field></outputAssignments>
    <processMetadataValues><name>k</name><value><stringValue>v</stringValue></value></processMetadataValues>
  </dynamicChoiceSets>
  <stages>
    <name>S1</name>
    <label>Stage One</label>
    <stageOrder>1</stageOrder>
  </stages>
</Flow>`;

  const resources = await extractFlowResources(xml);
  assert.deepEqual(
    resources.map((r) => [r.kind, r.name]),
    [
      ["formula", "F1"],
      ["constant", "C1"],
      ["variable", "V1"],
      ["choice", "Ch1"],
      ["textTemplate", "T1"],
      ["dynamicChoiceSet", "D1"],
      ["stage", "S1"],
    ],
  );
  assert.equal("name" in resources[0].properties, false);
  assert.equal(resources[0].properties.description, "Formula desc");
  const d1 = resources.find((r) => r.name === "D1")!;
  assert.equal(Array.isArray(d1.properties.filters), true);
  assert.equal(Array.isArray(d1.properties.outputAssignments), true);
  assert.equal(Array.isArray(d1.properties.processMetadataValues), true);
  assert.equal(resources.find((r) => r.name === "S1")?.properties.label, "Stage One");

  assert.deepEqual(await extractFlowResources("<Package><types /></Package>"), []);
  await assert.rejects(() => extractFlowResources("<not xml"));
});

test("diffModel detects add, remove, and modify for all seven resource kinds with exact paths", async () => {
  const cases: Array<{
    kind: string;
    collection: string;
    name: string;
    beforeBody: string;
    afterBody: string;
    expectedPaths: string[];
  }> = [
    {
      kind: "formula",
      collection: "formulas",
      name: "DueDate",
      beforeBody: "<dataType>Date</dataType><expression>TODAY() + 7</expression>",
      afterBody: "<dataType>Date</dataType><expression>TODAY() + 30</expression>",
      expectedPaths: ["expression"],
    },
    {
      kind: "constant",
      collection: "constants",
      name: "Limit",
      beforeBody: "<dataType>Number</dataType><value><numberValue>10</numberValue></value>",
      afterBody: "<dataType>Number</dataType><value><numberValue>99</numberValue></value>",
      expectedPaths: ["value.numberValue"],
    },
    {
      kind: "variable",
      collection: "variables",
      name: "OutVar",
      beforeBody: "<dataType>String</dataType><isOutput>false</isOutput>",
      afterBody: "<dataType>String</dataType><isOutput>true</isOutput>",
      expectedPaths: ["isOutput"],
    },
    {
      kind: "choice",
      collection: "choices",
      name: "YesOpt",
      beforeBody: "<choiceText>Yes</choiceText><dataType>String</dataType>",
      afterBody: "<choiceText>No</choiceText><dataType>String</dataType>",
      expectedPaths: ["choiceText"],
    },
    {
      kind: "textTemplate",
      collection: "textTemplates",
      name: "EmailBody",
      beforeBody: "<text>Hello</text>",
      afterBody: "<text>Goodbye</text>",
      expectedPaths: ["text"],
    },
    {
      kind: "dynamicChoiceSet",
      collection: "dynamicChoiceSets",
      name: "Accounts",
      beforeBody:
        "<object>Account</object><filters><field>Industry</field><operator>EqualTo</operator><value><stringValue>Tech</stringValue></value></filters>",
      afterBody:
        "<object>Account</object><filters><field>Industry</field><operator>EqualTo</operator><value><stringValue>Finance</stringValue></value></filters>",
      expectedPaths: ["filters[0].value.stringValue"],
    },
    {
      kind: "stage",
      collection: "stages",
      name: "Review",
      beforeBody: "<label>Draft</label><stageOrder>1</stageOrder>",
      afterBody: "<label>Final</label><stageOrder>1</stageOrder>",
      expectedPaths: ["label"],
    },
  ];

  const wrap = (inner: string) => `<Flow>${inner}</Flow>`;
  for (const c of cases) {
    const base = { flowName: "F", label: "F", nodes: [], edges: [] };
    const beforeXml = wrap(`<${c.collection}><name>${c.name}</name>${c.beforeBody}</${c.collection}>`);
    const afterXml = wrap(`<${c.collection}><name>${c.name}</name>${c.afterBody}</${c.collection}>`);
    const emptyRes = await extractFlowResources(wrap(""));
    const beforeRes = await extractFlowResources(beforeXml);
    const afterRes = await extractFlowResources(afterXml);

    const mod = diffModel({ ...base, resources: beforeRes }, { ...base, resources: afterRes });
    assert.equal(mod.summary.modifiedResources, 1, `${c.kind} modify count`);
    assert.deepEqual(
      mod.resourceChanges?.[0].changes?.map((ch) => ch.path),
      c.expectedPaths,
      `${c.kind} modify paths`,
    );

    const add = diffModel({ ...base, resources: emptyRes }, { ...base, resources: afterRes });
    assert.equal(add.summary.addedResources, 1, `${c.kind} add count`);
    assert.equal(add.resourceChanges?.[0].status, "added");
    assert.ok(add.resourceChanges?.[0].after);
    assert.equal(add.resourceChanges?.[0].before, undefined);

    const del = diffModel({ ...base, resources: beforeRes }, { ...base, resources: emptyRes });
    assert.equal(del.summary.removedResources, 1, `${c.kind} remove count`);
    assert.equal(del.resourceChanges?.[0].status, "deleted");
    assert.ok(del.resourceChanges?.[0].before);
    assert.equal(del.resourceChanges?.[0].after, undefined);
  }
});

test("resource canonicalization ignores XML reorder, normalizes singleton filters, and respects numbered filterLogic", async () => {
  const beforeXml = `<Flow>
    <formulas><name>F1</name><expression>1</expression></formulas>
    <variables><name>V1</name><dataType>String</dataType></variables>
    <variables><name>V2</name><dataType>Number</dataType></variables>
    <dynamicChoiceSets>
      <name>D_and</name>
      <filterLogic>and</filterLogic>
      <filters><field>A</field><operator>EqualTo</operator><value><stringValue>1</stringValue></value></filters>
      <filters><field>B</field><operator>EqualTo</operator><value><stringValue>2</stringValue></value></filters>
    </dynamicChoiceSets>
    <dynamicChoiceSets>
      <name>D_num</name>
      <filterLogic>1 AND 2</filterLogic>
      <filters><field>A</field><operator>EqualTo</operator><value><stringValue>1</stringValue></value></filters>
      <filters><field>B</field><operator>EqualTo</operator><value><stringValue>2</stringValue></value></filters>
    </dynamicChoiceSets>
    <dynamicChoiceSets>
      <name>D_grow</name>
      <filters><field>A</field><operator>EqualTo</operator><value><stringValue>1</stringValue></value></filters>
    </dynamicChoiceSets>
  </Flow>`;
  const afterXml = `<Flow>
    <variables><name>V2</name><dataType>Number</dataType></variables>
    <variables><name>V1</name><dataType>String</dataType></variables>
    <formulas><name>F1</name><expression>1</expression></formulas>
    <dynamicChoiceSets>
      <name>D_and</name>
      <filterLogic>and</filterLogic>
      <filters><field>B</field><operator>EqualTo</operator><value><stringValue>2</stringValue></value></filters>
      <filters><field>A</field><operator>EqualTo</operator><value><stringValue>1</stringValue></value></filters>
    </dynamicChoiceSets>
    <dynamicChoiceSets>
      <name>D_num</name>
      <filterLogic>1 AND 2</filterLogic>
      <filters><field>B</field><operator>EqualTo</operator><value><stringValue>2</stringValue></value></filters>
      <filters><field>A</field><operator>EqualTo</operator><value><stringValue>1</stringValue></value></filters>
    </dynamicChoiceSets>
    <dynamicChoiceSets>
      <name>D_grow</name>
      <filters><field>A</field><operator>EqualTo</operator><value><stringValue>1</stringValue></value></filters>
      <filters><field>B</field><operator>EqualTo</operator><value><stringValue>2</stringValue></value></filters>
    </dynamicChoiceSets>
  </Flow>`;

  const base = { flowName: "F", label: "F", nodes: [], edges: [] };
  const diff = diffModel(
    { ...base, resources: await extractFlowResources(beforeXml) },
    { ...base, resources: await extractFlowResources(afterXml) },
  );
  assert.deepEqual(
    diff.resourceChanges?.map((r) => [r.kind, r.name, r.changes?.map((c) => c.path)]),
    [
      ["dynamicChoiceSet", "D_grow", ["filters[1]"]],
      [
        "dynamicChoiceSet",
        "D_num",
        ["filters[0].field", "filters[0].value.stringValue", "filters[1].field", "filters[1].value.stringValue"],
      ],
    ],
  );
});

test("renamed resource reports deleted plus added, and missing resources field reports none", async () => {
  const base = { flowName: "F", label: "F", nodes: [], edges: [] };
  const oldRes = await extractFlowResources(
    "<Flow><formulas><name>OldName</name><expression>1</expression></formulas></Flow>",
  );
  const newRes = await extractFlowResources(
    "<Flow><formulas><name>NewName</name><expression>1</expression></formulas></Flow>",
  );
  const renamed = diffModel({ ...base, resources: oldRes }, { ...base, resources: newRes });
  assert.equal(renamed.summary.addedResources, 1);
  assert.equal(renamed.summary.removedResources, 1);
  assert.equal(renamed.summary.modifiedResources, 0);
  assert.deepEqual(
    renamed.resourceChanges?.map((r) => [r.name, r.status]),
    [
      ["NewName", "added"],
      ["OldName", "deleted"],
    ],
  );

  const missingSide = diffModel({ ...base, resources: oldRes }, base);
  assert.equal(missingSide.summary.removedResources, 0);
  assert.equal(missingSide.resourceChanges, undefined);
});

test("CLI file mode prints resource summary suffix and git mode lists resources on whole-flow add and delete", async () => {
  const inputDir = mkdtempSync(join(tmpdir(), "flow-delta-res-cli-"));
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-res-out-"));
  const oldPath = join(inputDir, "old.flow-meta.xml");
  const newPath = join(inputDir, "new.flow-meta.xml");
  writeFileSync(oldPath, SAMPLE_XML, "utf8");
  writeFileSync(
    newPath,
    SAMPLE_XML.replace(
      "</Flow>",
      "<formulas><name>DueDate</name><expression>TODAY() + 7</expression></formulas></Flow>",
    ),
    "utf8",
  );
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(" "));
  try {
    await main(["--old", oldPath, "--new", newPath, "--out", outDir, "--json"]);
  } finally {
    console.log = origLog;
  }
  assert.match(logs[0], /; resources: 1 changed \(formula DueDate\)$/);

  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-res-git-"));
  const gitOut = mkdtempSync(join(tmpdir(), "flow-delta-res-git-out-"));
  const rel = "flows/res.flow-meta.xml";
  mkdirSync(dirname(join(repoDir, rel)), { recursive: true });
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "test"]);
  writeFileSync(join(repoDir, "README.md"), "init\n", "utf8");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "empty"]);
  const emptySha = git(repoDir, ["rev-parse", "HEAD"]);

  writeFileSync(join(repoDir, rel), readFileSync(join(ROOT, "fixtures/diff/modify_resources/before.flow-meta.xml")));
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "add flow"]);
  const withFlowSha = git(repoDir, ["rev-parse", "HEAD"]);

  await main(["--from", emptySha, "--to", withFlowSha, "--repo", repoDir, "--path", rel, "--out", gitOut, "--json"]);
  const addedDiff = JSON.parse(
    readFileSync(
      join(
        gitOut,
        readdirSync(gitOut).find((f) => f.endsWith(".diff.json"))!,
      ),
      "utf8",
    ),
  );
  assert.equal(addedDiff.summary.addedResources, 8);
  assert.equal(addedDiff.summary.removedResources, 0);

  const delOut = mkdtempSync(join(tmpdir(), "flow-delta-res-git-del-out-"));
  await main(["--from", withFlowSha, "--to", emptySha, "--repo", repoDir, "--path", rel, "--out", delOut, "--json"]);
  const deletedDiff = JSON.parse(
    readFileSync(
      join(
        delOut,
        readdirSync(delOut).find((f) => f.endsWith(".diff.json"))!,
      ),
      "utf8",
    ),
  );
  assert.equal(deletedDiff.summary.removedResources, 8);
  assert.equal(deletedDiff.summary.addedResources, 0);
});

test("a nameless resource fails the whole Flow", async () => {
  await assert.rejects(
    () => extractFlowResources("<Flow><formulas><expression>1</expression></formulas></Flow>"),
    /Flow resource in formulas is missing a name\./,
  );
});

test("compareResources orders by kind, then by name", () => {
  const resources = [
    { kind: "stage", name: "A" },
    { kind: "formula", name: "B" },
    { kind: "formula", name: "A" },
    { kind: "constant", name: "Z" },
  ] as const;
  assert.deepEqual(
    [...resources].sort(compareResources).map(({ kind, name }) => `${kind} ${name}`),
    ["formula A", "formula B", "constant Z", "stage A"],
  );
});

test("buildFullModel parses once with xml2js for both header and resources", async (t) => {
  const parse = t.mock.method(Parser.prototype, "parseStringPromise");
  const model = await buildFullModel(
    readFileSync(join(ROOT, "fixtures/diff/modify_resources/before.flow-meta.xml"), "utf8"),
  );
  assert.equal(parse.mock.callCount(), 1);
  assert.ok(model.header?.status);
  assert.equal(model.resources?.length, 8);
});
