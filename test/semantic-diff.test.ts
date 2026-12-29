import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HTMLButtonElement, HTMLElement, SVGSVGElement } from "happy-dom";
import type { NodeType } from "../src/model/graph-model.ts";
import { buildModel } from "../src/model/build-model.ts";
import { extractFlowHeader } from "../src/model/flow-header.ts";
import { extractFlowResources } from "../src/model/flow-resources.ts";
import { NODE_TYPE_LABELS, changeSummary, nodeSummary } from "../src/model/node-summary.ts";
import { deepDiff } from "../src/diff/deep-diff.ts";
import { buildSnapshotDiff, diffModel } from "../src/diff/diff-model.ts";
import { buildFlowArtifactClientData } from "../src/render/artifact-client-data.ts";
import { cardSize, layoutDiff } from "../src/render/layout.ts";
import { CARD_GLYPHS, CARD_TYPE_TOKENS, THEME_STORAGE_KEY, renderHtml } from "../src/render/render-html.ts";
import { getSectionSchemas } from "../src/render/section-schemas.ts";
import { renderNodePanelBody } from "../src/render/snapshot-panel.ts";
import { main } from "../src/cli.ts";
import { renderDom } from "./dom-harness.ts";
import { assertChromeContract } from "./render-shell-contract.ts";
import { ROOT, SAMPLE_XML, parseXml } from "./flow-helpers.ts";

test("canonicalization removes cosmetic-only changes", async () => {
  const original = await parseXml(SAMPLE_XML);
  const mutated = structuredClone(original);

  if (mutated.start) {
    mutated.start.locationX = 999;
    mutated.start.locationY = 999;
  }
  if (mutated.assignments?.[0]) {
    mutated.assignments[0].locationX = 777;
    mutated.assignments[0].locationY = 888;
  }
  if (mutated.decisions) {
    mutated.decisions.reverse();
  }

  const diff = diffModel(buildModel(original), buildModel(mutated));
  assert.equal(diff.summary.addedNodes, 0);
  assert.equal(diff.summary.removedNodes, 0);
  assert.equal(diff.summary.modifiedNodes, 0);
  assert.equal(diff.summary.addedEdges, 0);
  assert.equal(diff.summary.removedEdges, 0);
});

test("deepDiff reports exact property paths", () => {
  assert.deepEqual(deepDiff({ a: 1 }, { a: 2 }), [{ path: "a", before: 1, after: 2 }]);
  assert.deepEqual(deepDiff({ nested: { value: "old" } }, { nested: { value: "new" } }), [
    { path: "nested.value", before: "old", after: "new" },
  ]);
  assert.deepEqual(deepDiff({ items: [1, 2] }, { items: [1, 3, 4] }), [
    { path: "items[1]", before: 2, after: 3 },
    { path: "items[2]", before: undefined, after: 4 },
  ]);
  assert.deepEqual(deepDiff({ value: { a: 1 } }, { value: "x" }), [{ path: "value", before: { a: 1 }, after: "x" }]);
});

test("diffModel classifies added, deleted, modified, and edge rewires", async () => {
  const original = await parseXml(SAMPLE_XML);

  const modifiedFlow = structuredClone(original);
  const decision = modifiedFlow.decisions?.find((node) => node.name === "Was_Tag_Definition_c_found");
  assert.ok(decision);
  assert.equal(decision.rules[0].conditions[0].rightValue.booleanValue, "true");
  decision.rules[0].conditions[0].rightValue.booleanValue = "false";

  const rewireFlow = structuredClone(original);
  const assignment = rewireFlow.assignments?.find((node) => node.name === "Populate_Tag");
  assert.ok(assignment);
  const connector = assignment.connector;
  assert.ok(connector);
  connector.targetReference = "Add_No_Tag_Definition_Found_Error";

  const baseDiff = diffModel(buildModel(original), buildModel(structuredClone(original)));
  assert.equal(baseDiff.summary.modifiedNodes, 0);

  const modifiedDiff = diffModel(buildModel(original), buildModel(modifiedFlow));
  const modifiedNode = modifiedDiff.nodes.find((node) => node.id === "Was_Tag_Definition_c_found");
  assert.equal(modifiedNode?.status, "modified");
  assert.ok(modifiedNode?.changes?.some((change) => change.path === "rules[0].conditions[0].rightValue.booleanValue"));

  const rewiredDiff = diffModel(buildModel(original), buildModel(rewireFlow));
  assert.equal(rewiredDiff.summary.addedEdges, 1);
  assert.ok(rewiredDiff.edges.some((edge) => edge.source === "Populate_Tag" && edge.status === "deleted"));
  assert.ok(rewiredDiff.edges.some((edge) => edge.source === "Insert_Tag" && edge.status === "deleted"));
  assert.equal(rewiredDiff.nodes.find((node) => node.id === "Populate_Tag")?.status, "unchanged");

  const added = diffModel(
    {
      flowName: "x",
      label: "x",
      nodes: [{ id: "A", type: "start", label: "A", properties: {} }],
      edges: [],
    },
    {
      flowName: "x",
      label: "x",
      nodes: [
        { id: "A", type: "start", label: "A", properties: {} },
        { id: "B", type: "decision", label: "B", properties: {} },
      ],
      edges: [],
    },
  );
  assert.equal(added.summary.addedNodes, 1);
  const addedNode = added.nodes.find((node) => node.id === "B");
  assert.equal(addedNode?.status, "added");
  assert.deepEqual(addedNode?.after, {});
  assert.equal(addedNode?.before, undefined);

  const deleted = diffModel(
    {
      flowName: "x",
      label: "x",
      nodes: [
        { id: "A", type: "start", label: "A", properties: {} },
        { id: "B", type: "decision", label: "B", properties: {} },
      ],
      edges: [],
    },
    {
      flowName: "x",
      label: "x",
      nodes: [{ id: "A", type: "start", label: "A", properties: {} }],
      edges: [],
    },
  );
  assert.equal(deleted.summary.removedNodes, 1);
  const deletedNode = deleted.nodes.find((node) => node.id === "B");
  assert.equal(deletedNode?.status, "deleted");
  assert.deepEqual(deletedNode?.before, {});
  assert.equal(deletedNode?.after, undefined);
});

test("edge ids distinguish normal and fault connectors", () => {
  const graph = {
    flowName: "x",
    label: "x",
    nodes: [
      { id: "A", type: "start" as const, label: "A", properties: {} },
      { id: "B", type: "actionCall" as const, label: "B", properties: {} },
    ],
    edges: [
      { id: "A->B#normal#", source: "A", target: "B", kind: "normal" as const },
      { id: "A->B#fault#", source: "A", target: "B", kind: "fault" as const },
    ],
  };
  const diff = diffModel(graph, graph);
  assert.equal(diff.edges.length, 2);
  assert.equal(diff.edges.filter((edge) => edge.status === "unchanged").length, 2);
});

test("diffModel reports ordered flow-level attribute changes in the summary", () => {
  const before = model({ id: "A", type: "start", label: "A", properties: {} });
  const after = model({ id: "A", type: "start", label: "A", properties: {} });
  before.header = { status: "Active", apiVersion: "58.0", runInMode: "DefaultMode" };
  after.header = { status: "Draft", apiVersion: "59.0", runInMode: "SystemModeWithoutSharing" };

  const diff = diffModel(before, after);

  assert.equal(diff.summary.changedFlowAttributes, 3);
  assert.deepEqual(
    diff.flowChanges?.map((change) => change.path),
    ["status", "runInMode", "apiVersion"],
  );
  assert.deepEqual(
    diff.flowChanges?.find((change) => change.path === "status"),
    {
      path: "status",
      before: "Active",
      after: "Draft",
    },
  );
});

test("diffModel skips flow-level changes when one side has no header", () => {
  const before = model({ id: "A", type: "start", label: "A", properties: {} });
  before.header = { status: "Active" };
  const after = {
    flowName: "(unknown)",
    label: "(unknown)",
    nodes: [],
    edges: [],
  } as Parameters<typeof diffModel>[0];

  const diff = diffModel(before, after);

  assert.equal(diff.summary.changedFlowAttributes, 0);
  assert.equal(diff.flowChanges, undefined);
});

test("diffModel includes a stable zero flow-attribute summary on unchanged flows", () => {
  const before = model({ id: "A", type: "start", label: "A", properties: {} });
  const after = model({ id: "A", type: "start", label: "A", properties: {} });
  before.header = { status: "Active" };
  after.header = { status: "Active" };

  const diff = diffModel(before, after);

  assert.equal(diff.summary.changedFlowAttributes, 0);
  assert.equal(diff.flowChanges, undefined);
});

test("buildModel connects reachable nodes without normal exits to END", async () => {
  const model = buildModel(await parseXml(SAMPLE_XML));
  const terminalSources = model.edges
    .filter((edge) => edge.target === "END")
    .map((edge) => edge.source)
    .sort();

  assert.deepEqual(terminalSources, [
    "Add_Issue_Inserting_Tag_Record_Error",
    "Add_No_Tag_Definition_Found_Error",
    "Insert_Tag",
  ]);
});

test("renderHtml emits a self-contained document with node ids and status classes", async () => {
  const diff = diffModel(buildModel(await parseXml(SAMPLE_XML)), buildModel(await parseXml(SAMPLE_XML)));
  const layout = await layoutDiff(diff);
  const html = renderHtml(layout);
  assertChromeContract(html);

  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<html/i);
  assert.match(html, /class="node unchanged type-/);
  assert.match(html, /class="legend"/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(html, /:root\[data-theme=(?:"dark"|dark)\]/);
  assert.match(html, /\.panel-resizer\.dragging::before/);
  assert.match(html, /<script type="application\/json" id="flow-artifact-data">/);
  assert.match(html, /id="panel-resizer"/);
  assert.match(html, /id="panel-toggle"/);
  assert.match(html, /id="panel-reopen"/);
  assert.match(html, /detailHtml/);
  assert.doesNotMatch(html, /function renderNodePanelBody\(/);
  assert.doesNotMatch(html, /snapshotPanelClientScript/);
  assert.match(html, /change-kind/);
  assert.ok(!html.includes("http://"));
  assert.ok(!html.includes("https://"));
  for (const node of layout.nodes) {
    assert.ok(html.includes(node.id));
  }
});

test("snapshot diffs render present nodes, inventory, facts, and provenance", async () => {
  const snapshot = buildSnapshotDiff(
    {
      flowName: "Snapshot_Flow",
      label: "Snapshot Flow",
      header: {
        status: "Active",
        processType: "AutoLaunchedFlow",
        apiVersion: "60.0",
        runInMode: "SystemModeWithoutSharing",
      },
      nodes: [
        { id: "START", type: "start", label: "Start", properties: { triggerType: "Record" } },
        { id: "SCREEN", type: "screen", label: "Review", properties: { allowBack: "true" } },
        { id: "DECISION", type: "decision", label: "Approved?", properties: { rules: [] } },
      ],
      edges: [
        { id: "START->SCREEN", source: "START", target: "SCREEN", kind: "normal" },
        { id: "SCREEN->DECISION", source: "SCREEN", target: "DECISION", kind: "normal" },
      ],
    },
    {
      flowName: "Snapshot_Flow",
      label: "Snapshot Flow",
      status: "Active",
      processType: "AutoLaunchedFlow",
      apiVersion: "60.0",
      runInMode: "SystemModeWithoutSharing",
      source: "File /flows/Snapshot_Flow.flow-meta.xml",
      generatedAt: "2026-09-01T12:00:00.000Z",
      toolVersion: "0.8.1",
    },
  );
  assert.ok(snapshot.nodes.every((node) => node.status === "present" && node.after));
  assert.ok(snapshot.edges.every((edge) => edge.status === "present"));
  const html = renderHtml(await layoutDiff(snapshot));

  assert.match(html, /data-mode="snapshot"/);
  assert.match(html, /snapshot-inventory/);
  assert.match(html, /3 elements/);
  assert.match(html, /snapshot-type-legend/);
  assert.doesNotMatch(html, /\.node\.present[^{}\n]* rect\s*\{/);
  assert.match(html, /class="node present type-screen"/);
  assert.match(html, /<svg[^>]+aria-label="Flow snapshot"/);
  assert.match(html, /Flow facts/);
  assert.match(html, /Snapshot Flow/);
  assert.match(html, /File \/flows\/Snapshot_Flow/);
  assert.match(html, /Generated 2026-09-01T12:00:00\.000Z/);
  assert.doesNotMatch(html, /data-view-mode="(all|after|before|changes)"/);
  assert.doesNotMatch(html, / -> /);

  const dom = await renderDom(html);
  try {
    const node = dom.document.querySelector('[data-node-id="SCREEN"]') as HTMLElement;
    node.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(dom.document.getElementById("panel-badge")?.textContent, "Screen");
    assert.match(node.getAttribute("style") ?? "", /--type-screen-fill/);
    assert.ok(node.querySelector(".card-tile:not(.mono)"));
    assert.equal(node.querySelector(".card-badge"), null);
    assert.equal(node.querySelector(".card-cap")?.textContent, "0 components");
    assert.match(dom.document.getElementById("panel-body")?.innerHTML ?? "", /Allow Back/);
  } finally {
    dom.close();
  }
});

test("renderHtml emits a flow-level banner for deactivation changes only", async () => {
  const before = model({ id: "A", type: "start", label: "A", properties: {} });
  const after = model({ id: "A", type: "start", label: "A", properties: {} });
  before.header = { status: "Active", apiVersion: "58.0" };
  after.header = { status: "Draft", apiVersion: "59.0" };

  const html = renderHtml(await layoutDiff(diffModel(before, after)));

  assert.match(html, /id="flow-tab" class="flow-tab deactivated"/);
  assert.match(html, /Deactivated \(Active -> Draft\)/);
  assert.match(html, /Api Version/);
  assert.match(html, /\.flow-change-value \{\s+min-width: 0;\s+max-height: 180px;\s+overflow: auto;\s+\}/);
  assert.match(html, /val del/);
  assert.match(html, /val ins/);
  assert.ok(!html.includes("http://"));
  assert.ok(!html.includes("https://"));

  const unchangedHtml = renderHtml(
    await layoutDiff(
      diffModel(
        model({ id: "A", type: "start", label: "A", properties: {} }),
        model({ id: "A", type: "start", label: "A", properties: {} }),
      ),
    ),
  );
  assert.ok(!unchangedHtml.includes('id="flow-tab"'));
});

test("renderHtml emits an apiVersion-only banner without activation callout", async () => {
  const before = model({ id: "A", type: "start", label: "A", properties: {} });
  const after = model({ id: "A", type: "start", label: "A", properties: {} });
  before.header = { apiVersion: "58.0" };
  after.header = { apiVersion: "59.0" };

  const html = renderHtml(await layoutDiff(diffModel(before, after)));

  assert.match(html, /id="flow-tab" class="flow-tab neutral"/);
  assert.match(html, /Api Version/);
  assert.match(html, /58\.0/);
  assert.match(html, /59\.0/);
  assert.doesNotMatch(html, /<div class="flow-banner-callout/);
});

test("renderHtml closes the flow popover when a node is selected, not just on generic outside clicks", async () => {
  const before = model({ id: "A", type: "start", label: "A", properties: {} });
  const after = model({ id: "A", type: "start", label: "A", properties: {} });
  before.header = { status: "Active", apiVersion: "58.0" };
  after.header = { status: "Draft", apiVersion: "59.0" };

  const html = renderHtml(await layoutDiff(diffModel(before, after)));

  const dom = await renderDom(html);
  try {
    const tab = dom.document.getElementById("flow-tab") as HTMLButtonElement;
    const popover = dom.document.getElementById("flow-popover") as HTMLElement;
    tab.click();
    assert.equal(popover.hidden, false);
    const node = dom.document.querySelector(".node");
    assert.ok(node);
    node.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(popover.hidden, true);
    assert.equal(tab.getAttribute("aria-expanded"), "false");
  } finally {
    dom.close();
  }
});

test("section schemas name high-impact node property groups", () => {
  const screen = getSectionSchemas("screen");
  assert.equal(screen[0].name, "Screen Settings");
  assert.equal(screen.length, 1);

  const start = getSectionSchemas("start");
  assert.deepEqual(
    start.map((schema) => schema.name),
    ["Trigger", "Entry Conditions", "Scheduled Paths"],
  );

  const decision = getSectionSchemas("decision");
  assert.equal(decision[0].name, "Outcomes");
  assert.deepEqual(decision[0].paths, ["rules"]);
  assert.equal(decision[0].render, "grouped-table");
  assert.equal(decision[0].innerArray, "conditions");
  assert.deepEqual(
    decision[0].innerColumns?.map((c) => c.label),
    ["Resource", "Operator", "Value"],
  );

  const create = getSectionSchemas("recordCreate");
  assert.equal(create[0].name, "Field Mappings");
  assert.equal(create[0].render, "table");
  assert.deepEqual(
    create[0].columns?.map((c) => c.path),
    ["field", "value"],
  );

  assert.equal(getSectionSchemas("recordUpdate")[0].name, "Field Mappings");
  assert.equal(getSectionSchemas("recordLookup")[0].name, "Filters");
  assert.equal(getSectionSchemas("assignment")[0].name, "Assignment Items");

  const params = getSectionSchemas("actionCall");
  assert.equal(params[0].name, "Parameters");
  assert.deepEqual(params[0].paths, ["inputParameters", "outputParameters"]);

  assert.equal(getSectionSchemas("subflow")[0].name, "Parameters");
  assert.equal(getSectionSchemas("customError")[0].name, "Error Messages");
  assert.equal(getSectionSchemas("transform")[0].name, "Value Mappings");
  assert.equal(getSectionSchemas("collectionProcessor")[0].name, "Collection Settings");
  assert.equal(getSectionSchemas("orchestratedStage")[0].name, "Stage Settings");
  assert.equal(getSectionSchemas("orchestratedStage").length, 1);
  assert.deepEqual(getSectionSchemas("unknown"), []);
});

test("renderHtml embeds pre-rendered node details and generic grouping fallback", async () => {
  const diff = await diffFixture("modify_decision");
  const html = renderHtml(await layoutDiff(diff));
  const data = extractData(html);

  assert.ok(data.nodes.some((node: { detailHtml: string }) => node.detailHtml.includes("Outcomes")));
  assert.doesNotMatch(html, /sectionSchemas/);
  assert.doesNotMatch(html, /function renderSections\(/);
  assert.doesNotMatch(html, /function renderGroupedTable\(/);
  assert.match(html, /snapshot-section/);
});

test("buildFlowArtifactClientData keeps semantic records separate from view geometry", async () => {
  const diff = await diffFixture("add_node");
  const data = buildFlowArtifactClientData(await layoutDiff(diff));

  assert.equal(data.nodes.length, diff.nodes.length);
  assert.equal(new Set(data.nodes.map((node) => node.id)).size, diff.nodes.length);
  assert.ok(data.nodes.every((node) => node.detailHtml.length > 0));
  assert.ok(
    data.nodes.every(
      (node) => !Object.hasOwn(node, "before") && !Object.hasOwn(node, "after") && !Object.hasOwn(node, "changes"),
    ),
  );
  assert.ok(data.edges.every((edge) => !Object.hasOwn(edge, "label") && !Object.hasOwn(edge, "kind")));
  assert.ok(!Object.hasOwn(data, "diff"));
  assert.ok(!Object.hasOwn(data, "sectionSchemas"));
  assert.ok(data.layouts.union);
  assert.ok(data.layouts.after);
  assert.ok(data.layouts.before);

  const expectedNodeIds = {
    union: new Set(data.nodes.map((node) => node.id)),
    after: new Set(data.nodes.filter((node) => node.status !== "deleted").map((node) => node.id)),
    before: new Set(data.nodes.filter((node) => node.status !== "added").map((node) => node.id)),
  };

  for (const name of ["union", "after", "before"] as const) {
    const expectedIds = expectedNodeIds[name];
    const layoutView = data.layouts[name];
    assert.ok(
      layoutView.nodes.every((node) => expectedIds.has(node.id)),
      `${name} nodes`,
    );
    assert.ok(
      layoutView.edges.every((edge) => {
        const source = data.edges.find((candidate) => candidate.id === edge.id)?.source;
        const target = data.edges.find((candidate) => candidate.id === edge.id)?.target;
        return source !== undefined && target !== undefined && expectedIds.has(source) && expectedIds.has(target);
      }),
      `${name} edges`,
    );
    assert.ok(
      layoutView.nodes.every((node) => Object.keys(node).sort().join(",") === "height,id,width,x,y"),
      `${name} node geometry`,
    );
    assert.ok(
      layoutView.edges.every((edge) => Object.keys(edge).sort().join(",") === "id,sections"),
      `${name} edge geometry`,
    );
  }
});

test("renderHtml client script executes against the rendered artifact DOM harness", async () => {
  const diff = await diffFixture("rewire_connector");
  const html = renderHtml(await layoutDiff(diff));
  const dom = await renderDom(html);
  try {
    const filterButtons = Array.from(dom.document.querySelectorAll(".filters button")) as HTMLButtonElement[];
    assert.equal(filterButtons[0].getAttribute("aria-pressed"), "true");
    assert.equal(filterButtons[1].getAttribute("aria-pressed"), "false");
    assert.equal(filterButtons[2].getAttribute("aria-pressed"), "false");
    assert.equal(filterButtons[3].getAttribute("aria-pressed"), "false");
    assert.ok(dom.document.querySelector(".node")?.getAttribute("transform"));

    for (const viewMode of ["after", "before", "changes"]) {
      filterButtons.find((button) => button.dataset.viewMode === viewMode)?.click();
      for (const button of filterButtons) {
        const expected = button.dataset.viewMode === viewMode;
        assert.equal(button.getAttribute("aria-pressed"), expected ? "true" : "false");
      }
    }

    for (const theme of ["light", "dark", "system"]) {
      const button = dom.document.querySelector(
        `.theme-toggle button[data-theme-choice="${theme}"]`,
      ) as HTMLButtonElement | null;
      assert.ok(button);
      button.click();
      assert.equal(dom.document.documentElement.dataset.theme, theme);
      assert.equal(dom.window.localStorage.getItem(THEME_STORAGE_KEY), theme);
      for (const themeButton of Array.from(
        dom.document.querySelectorAll(".theme-toggle button"),
      ) as HTMLButtonElement[]) {
        const expected = themeButton.dataset.themeChoice === theme;
        assert.equal(themeButton.getAttribute("aria-pressed"), expected ? "true" : "false");
      }
    }
    assert.deepEqual(dom.errors, []);
  } finally {
    dom.close();
  }
});

test("renderHtml clears the detail panel when a filter hides every node", async () => {
  const html = renderHtml(await layoutDiff(await diffFixture("noop_save")));
  const dom = await renderDom(html);
  try {
    const changes = dom.document.querySelector('[data-view-mode="changes"]') as HTMLButtonElement | null;
    assert.ok(changes);
    changes.click();
    assert.equal(dom.document.getElementById("panel-title")?.textContent, "No visible nodes");
    assert.equal(dom.document.querySelector("#panel-body .empty")?.textContent, "This view has no visible nodes.");
    assert.deepEqual(dom.errors, []);
  } finally {
    dom.close();
  }
});

test("the PR artifact bootstrap restores Flow mode and activates the filters", async () => {
  const html = renderHtml(await layoutDiff(await diffFixture("noop_save")));
  const normal = await renderDom(html);
  try {
    const scripts = Array.from(normal.document.querySelectorAll("script[data-fd]"));
    assert.equal(scripts.length, 2);
    assert.equal(normal.document.querySelector("#flow-artifact-data")?.hasAttribute("data-fd"), false);
    assert.match(scripts[0].textContent ?? "", /^window\.__fdRan=1;/);
    const image = normal.document.querySelector('img[onerror][src="data:,"]');
    assert.ok(image);
    image.dispatchEvent(new normal.window.Event("error"));
    // Replacing either script would run it again and remove its data-fd marker.
    assert.equal(normal.document.querySelectorAll("script[data-fd]").length, 2);
    assert.deepEqual(normal.errors, []);
  } finally {
    normal.close();
  }

  const preview = await renderDom(html, {}, "pr-preview");
  try {
    assert.equal(preview.document.documentElement.dataset.mode, "diff");
    assert.equal(preview.document.documentElement.dataset.view, "outline");
    const changes = preview.document.querySelector('[data-view-mode="changes"]') as HTMLButtonElement;
    changes.click();
    assert.equal(preview.document.getElementById("panel-title")?.textContent, "No visible nodes");
    assert.deepEqual(preview.errors, []);
  } finally {
    preview.close();
  }
});

test("renderHtml activates an initially unselected node from the keyboard", async () => {
  const html = renderHtml(await layoutDiff(await diffFixture("rewire_connector")));
  const dom = await renderDom(html);
  try {
    const initiallySelected = dom.document.querySelector(".node.selected") as HTMLElement | null;
    assert.ok(initiallySelected);
    const node = Array.from(dom.document.querySelectorAll(".node")).find(
      (candidate) => candidate !== initiallySelected,
    ) as HTMLElement | undefined;
    assert.ok(node);
    const initialPanelTitle = dom.document.getElementById("panel-title")?.textContent;

    assert.equal(node.getAttribute("role"), "button");
    assert.equal(node.getAttribute("tabindex"), "0");
    node.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    assert.equal(node.classList.contains("selected"), true);
    assert.equal(initiallySelected.classList.contains("selected"), false);
    assert.notEqual(dom.document.getElementById("panel-title")?.textContent, initialPanelTitle);
    assert.deepEqual(dom.errors, []);
  } finally {
    dom.close();
  }
});

test("renderHtml resolves stored themes before interaction and rejects poisoned storage", async () => {
  const html = renderHtml(await layoutDiff(await diffFixture("noop_save")));
  const seeded = await renderDom(html, { [THEME_STORAGE_KEY]: "dark" });
  try {
    assert.equal(seeded.document.documentElement.dataset.theme, "dark");
    assert.equal(
      (seeded.document.querySelector('[data-theme-choice="dark"]') as HTMLButtonElement | null)?.getAttribute(
        "aria-pressed",
      ),
      "true",
    );
  } finally {
    seeded.close();
  }

  const poisoned = await renderDom(html, { [THEME_STORAGE_KEY]: "purple" });
  try {
    assert.equal(poisoned.document.documentElement.dataset.theme, "system");
    assert.equal(poisoned.window.localStorage.getItem(THEME_STORAGE_KEY), "purple");
  } finally {
    poisoned.close();
  }
});

test("renderHtml refits the viewport to each filter's visible bounds", async () => {
  const html = renderHtml(await layoutDiff(await diffFixture("add_node")));
  const dom = await renderDom(html);
  try {
    const svg = dom.document.getElementById("flow-svg") as SVGSVGElement;
    // Before and Changes only shrink this fixture. All and After can share bounds.
    const origin = () => `${svg.viewBox.baseVal.x} ${svg.viewBox.baseVal.y}`;
    const origins = new Map<string, string>();
    for (const mode of ["all", "after", "before", "changes"]) {
      (dom.document.querySelector(`.filters button[data-view-mode="${mode}"]`) as HTMLButtonElement | null)?.click();
      origins.set(mode, origin());
    }
    assert.notEqual(origins.get("before"), origins.get("all"));
    assert.notEqual(origins.get("changes"), origins.get("before"));
    assert.notEqual(origins.get("changes"), origins.get("after"));
    (dom.document.querySelector('.filters button[data-view-mode="all"]') as HTMLButtonElement).click();
    assert.equal(origin(), origins.get("all"));
  } finally {
    dom.close();
  }
});

test("decision panel renders per-outcome group with a conditions table and unwrapped values", async () => {
  const diff = await diffFixture("modify_decision");
  const panel = await renderPanel(diff, "Includes_Jawn");

  // Grouped under the outcome, not a flat path-keyed table.
  assert.match(panel, /class="outcome-group"/);
  assert.match(panel, /class="change-table"/);
  // Conditions columns are semantic, not raw metadata paths.
  assert.match(panel, /<th>Resource<\/th>/);
  assert.match(panel, /<th>Operator<\/th>/);
  assert.match(panel, /<th>Value<\/th>/);
  // The removed condition shows its values struck through (git-diff grammar), unwrapped.
  assert.match(panel, /row-removed/);
  assert.match(panel, /class="val del">\$Record\.CreatedById/);
  assert.match(panel, /class="val del">IsNull/);
  // Typed wrapper unwrapped to the scalar — no JSON blob.
  assert.ok(!panel.includes("booleanValue"), "rightValue wrapper should be unwrapped");
});

test("assignment panel renders an added item as one badged table row", async () => {
  const diff = await diffFixture("modify_assignment");
  const panel = await renderPanel(diff, "Jawn_that_Jawn");

  assert.match(panel, /Assignment Items/);
  assert.match(panel, /<th>Variable<\/th>/);
  // Whole-item add is one row with an Added badge, not three sub-field rows.
  assert.match(panel, /row-added/);
  assert.equal([...panel.matchAll(/class="change-kind added"/g)].length, 1);
  // elementReference unwrapped to {!ref} merge syntax.
  assert.match(panel, /\{!AddJawnToName\}/);
  assert.ok(!panel.includes("elementReference"), "value wrapper should be unwrapped");
});

test("snapshot panel renders full added screen contents with generic recursion", () => {
  const html = renderNodePanelBody(
    {
      status: "added",
      after: {
        fields: {
          name: "MainRegion",
          fieldType: "RegionContainer",
          fields: {
            name: "LeftColumn",
            fieldType: "Region",
            fields: {
              name: "WelcomeText",
              fieldType: "DisplayText",
              fieldText: "<p>Hello reviewer</p>",
            },
          },
        },
        showFooter: { booleanValue: "true" },
      },
    },
    [],
  );

  assert.match(html, /snapshot-section added/);
  assert.match(html, /<summary>Field/);
  assert.match(html, /MainRegion/);
  assert.match(html, /LeftColumn/);
  assert.match(html, /WelcomeText/);
  assert.match(html, /Hello reviewer/);
  assert.match(html, /val one-sided'>true/);
  assert.ok(!html.includes("This node was added"));
});

test("snapshot panel renders present node properties as neutral one-sided values", () => {
  const html = renderNodePanelBody({
    status: "present",
    after: { object: "Account", label: "Current" },
  });

  assert.match(html, /snapshot-section present/);
  assert.match(html, /open/);
  assert.match(html, /class='val one-sided'>Account/);
  assert.match(html, /class='val one-sided'>Current/);
  assert.doesNotMatch(html, /No property changes/);
});

test("snapshot panel renders deleted node contents symmetrically", () => {
  const html = renderNodePanelBody(
    {
      status: "deleted",
      before: {
        object: "Account",
        filters: [{ field: "Name", operator: "EqualTo", value: { stringValue: "Acme" } }],
      },
    },
    getSectionSchemas("recordLookup"),
  );

  assert.match(html, /snapshot-section deleted/);
  assert.match(html, /Filters/);
  assert.match(html, /Name/);
  assert.match(html, /EqualTo/);
  assert.match(html, /Acme/);
  assert.ok(!html.includes("This node was removed"));
});

test("snapshot panel bounds long string blobs without truncating them", () => {
  const longText = "Long rich text ".repeat(30);
  const html = renderNodePanelBody(
    {
      status: "added",
      after: {
        fieldText: longText,
      },
    },
    [],
  );

  assert.match(html, /<pre>/);
  assert.match(html, /Long rich text Long rich text/);
  assert.ok(html.includes(longText.trim()));
});

test("snapshot panel treats known schema-less single-child collections as lists", () => {
  const html = renderNodePanelBody(
    {
      status: "added",
      after: {
        customErrorMessages: {
          name: "MissingAccount",
          errorMessage: "Account is required",
        },
      },
    },
    [],
  );

  assert.match(html, /Custom error message/);
  assert.match(html, /snapshot-card added/);
  assert.match(html, /MissingAccount/);
  assert.match(html, /Account is required/);
});

test('fixture "add_screen" renders the added screen\'s nested contents end-to-end', async () => {
  const diff = await diffFixture("add_screen");
  const node = diff.nodes.find((n) => n.id === "Configure_Options");
  assert.equal(node?.status, "added", "screen should be classified added");
  assert.equal(node?.type, "screen");
  assert.equal(node?.before, undefined);
  assert.ok(node?.after, "added screen should carry its after snapshot");

  // Render straight from the real parsed/diffed snapshot — this is the path the
  // synthetic unit tests bypass, so it exercises real xml2js output.
  const html = renderNodePanelBody(node as never, getSectionSchemas("screen"));

  // Generic recursion walks RegionContainer -> Region -> component.
  assert.match(html, /RegionContainer/);
  assert.match(html, /Region/);
  assert.match(html, /Transfer_Notes/);
  assert.match(html, /Keep the Account Team/);
  // The single-column container's `fields` deserializes as an OBJECT (xml2js
  // single-child) and must still render as a member, not vanish.
  assert.match(html, /Single_Column_Section_Column1/);
  // Region width inputParameters render as a Name/Value table.
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /<th>Value<\/th>/);
  // Big HTML fieldText is shown in full; its card title is the stripped text.
  assert.match(html, /Choose how the records should be transferred/);
  // Top-level scalar screen settings are grouped into one compact typed section,
  // not separate one-row collapsible sections.
  assert.match(html, /<summary>Screen Settings <span class='section-count'>\(5\)<\/span><\/summary>/);
  assert.match(html, /<th>Allow Back<\/th><td><span class='val one-sided'>true<\/span><\/td>/);
  assert.match(html, /<th>Allow Finish<\/th><td><span class='val one-sided'>false<\/span><\/td>/);
  assert.match(html, /<summary>Field <span class='section-count'>/);
  assert.doesNotMatch(html, /snapshot-card-title'>Item 1<\/div>[\s\S]*RegionContainer/);
  assert.doesNotMatch(html, /<summary>Allow Back <span class='section-count'>/);
  assert.doesNotMatch(html, /<summary>Allow Finish <span class='section-count'>/);
  // Neutral one-sided accent, not saturated green; no placeholder.
  assert.match(html, /val one-sided/);
  assert.ok(!html.includes("This node was added"));
});

test("addendum A schemas render common schema-less node types with named sections", () => {
  const startHtml = renderNodePanelBody(
    {
      status: "added",
      after: {
        object: "Account",
        recordTriggerType: "CreateAndUpdate",
        filterLogic: "and",
        filters: [{ field: "Name", operator: "IsNull", value: { booleanValue: "false" } }],
        scheduledPaths: {
          name: "Follow_Up",
          label: "Follow Up",
          offsetNumber: "1",
          offsetUnit: "Days",
          timeSource: "Record",
        },
      },
    },
    getSectionSchemas("start"),
  );

  assert.match(startHtml, /Trigger/);
  assert.match(startHtml, /Entry Conditions/);
  assert.match(startHtml, /Scheduled Paths/);
  assert.match(startHtml, /<th>Time Source<\/th>/);
  assert.match(startHtml, /Follow Up/);

  const subflowHtml = renderNodePanelBody(
    {
      status: "added",
      after: {
        flowName: "Child_Flow",
        inputAssignments: [{ name: "recordId", value: { elementReference: "Record.Id" } }],
        outputAssignments: [{ name: "result", assignToReference: "childResult" }],
      },
    },
    getSectionSchemas("subflow"),
  );

  assert.match(subflowHtml, /Parameters/);
  assert.match(subflowHtml, /<th>Assign To<\/th>/);
  assert.match(subflowHtml, /\{!Record\.Id\}/);

  const customErrorHtml = renderNodePanelBody(
    {
      status: "added",
      after: {
        customErrorMessages: { name: "MissingAccount", errorMessage: "Account is required" },
      },
    },
    getSectionSchemas("customError"),
  );

  assert.match(customErrorHtml, /Error Messages/);
  assert.match(customErrorHtml, /<th>Message<\/th>/);
  assert.match(customErrorHtml, /Account is required/);

  const transformHtml = renderNodePanelBody(
    {
      status: "added",
      after: {
        transformValues: [
          { name: "MapName", sourceDataType: "String", targetDataType: "String", value: { stringValue: "Acme" } },
        ],
        dataTypeMappings: { name: "AmountMapping", sourceDataType: "Currency", targetDataType: "Number" },
      },
    },
    getSectionSchemas("transform"),
  );

  assert.match(transformHtml, /Value Mappings/);
  assert.match(transformHtml, /Data Type Mappings/);
  assert.match(transformHtml, /<th>Source Type<\/th>/);

  const collectionHtml = renderNodePanelBody(
    {
      status: "added",
      after: {
        collectionReference: "records",
        operation: "Filter",
        filters: [{ field: "Status", operator: "EqualTo", value: { stringValue: "Open" } }],
        sortOptions: { field: "CreatedDate", sortOrder: "Desc" },
      },
    },
    getSectionSchemas("collectionProcessor"),
  );

  assert.match(collectionHtml, /Collection Settings/);
  assert.match(collectionHtml, /Sort Options/);
  assert.match(collectionHtml, /CreatedDate/);

  const stageHtml = renderNodePanelBody(
    {
      status: "added",
      after: {
        stageLabel: "Review",
        stageOrder: "1",
        stageSteps: { name: "Approve", label: "Approve Request" },
      },
    },
    getSectionSchemas("orchestratedStage"),
  );

  assert.match(stageHtml, /Stage Settings/);
  assert.match(stageHtml, /Stage Steps/);
  assert.match(stageHtml, /snapshot-card added/);
  assert.doesNotMatch(stageHtml, /snapshot-card-title'>Item 1<\/div>[\s\S]*Approve Request/);
  assert.match(stageHtml, /Approve Request/);
});

test('fixture "delete_node" renders the deleted node\'s prior contents symmetrically', async () => {
  const diff = await diffFixture("delete_node");
  const node = diff.nodes.find((n) => n.id === "Get_Accounts");
  assert.equal(node?.status, "deleted");
  assert.equal(node?.type, "recordLookup");
  assert.equal(node?.after, undefined);
  assert.ok(node?.before, "deleted node should carry its before snapshot");

  const html = renderNodePanelBody(node as never, getSectionSchemas("recordLookup"));

  assert.match(html, /snapshot-section deleted/);
  // The schema Filters table renders the prior filter row.
  assert.match(html, /Filters/);
  assert.match(html, /Name/);
  assert.match(html, /NotEqualTo/);
  assert.match(html, /Test Account/);
  assert.match(html, /Account/);
  assert.ok(!html.includes("This node was removed"));
});

async function renderPanel(diff: ReturnType<typeof diffModel>, nodeId: string) {
  const html = renderHtml(await layoutDiff(diff));
  const dom = await renderDom(html);
  try {
    const row = dom.document.querySelector(`.node[data-node-id="${nodeId}"]`) as HTMLElement | null;
    assert.ok(row, `expected node ${nodeId}`);
    row.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    return dom.document.getElementById("panel-body")?.innerHTML ?? "";
  } finally {
    dom.close();
  }
}

function model(node: { id: string; type: string; label: string; properties: Record<string, unknown> }) {
  return {
    flowName: "F",
    label: "F",
    nodes: [{ id: node.id, type: node.type, label: node.label, properties: node.properties }],
    edges: [],
  } as Parameters<typeof diffModel>[0];
}

test("modified table row keeps unchanged sibling columns as context (Finding 2)", async () => {
  const condition = { leftValueReference: "isWin", operator: "EqualTo", rightValue: { booleanValue: "true" } };
  const before = model({
    id: "D",
    type: "decision",
    label: "D",
    properties: { rules: [{ label: "R1", conditions: [condition] }] },
  });
  const after = model({
    id: "D",
    type: "decision",
    label: "D",
    properties: { rules: [{ label: "R1", conditions: [{ ...condition, operator: "NotEqualTo" }] }] },
  });
  const panel = await renderPanel(diffModel(before, after), "D");

  // Only the operator changed, but the row still shows Resource and Value for context.
  assert.match(panel, /class="val del">EqualTo/);
  assert.match(panel, /class="val ins">NotEqualTo/);
  assert.match(panel, /class="val faint">isWin/, "unchanged Resource shown as context");
  assert.match(panel, /class="val faint">true/, "unchanged Value shown as context (unwrapped)");
});

test("wholly added outcome shows one group badge, no per-row Change column (Finding 3)", async () => {
  const ruleA = {
    label: "R1",
    conditions: [{ leftValueReference: "a", operator: "EqualTo", rightValue: { booleanValue: "true" } }],
  };
  const ruleB = {
    label: "R2",
    conditionLogic: "and",
    conditions: [{ leftValueReference: "b", operator: "IsNull", rightValue: { booleanValue: "false" } }],
  };
  const before = model({ id: "D", type: "decision", label: "D", properties: { rules: [ruleA] } });
  const after = model({ id: "D", type: "decision", label: "D", properties: { rules: [ruleA, ruleB] } });
  const panel = await renderPanel(diffModel(before, after), "D");

  // Exactly one Added badge (the group header) — not one per scalar/condition row.
  assert.equal([...panel.matchAll(/class="change-kind added"/g)].length, 1);
  // The wholly-added group's inner table drops the redundant Change column.
  assert.ok(!panel.includes("<th>Change</th>"), "uniform-kind group omits the Change column");
  assert.match(panel, /class="group-label">R2/);
});

test("scalar-only generic change renders in the Settings table", async () => {
  const before = model({
    id: "C",
    type: "recordCreate",
    label: "C",
    properties: { object: "Account", inputAssignments: [] },
  });
  const after = model({
    id: "C",
    type: "recordCreate",
    label: "C",
    properties: { object: "Contact", inputAssignments: [] },
  });
  const panel = await renderPanel(diffModel(before, after), "C");

  assert.match(panel, /<summary>Settings <span class="section-count">\(1\)<\/span><\/summary>/);
  assert.match(panel, /<th>Object<\/th>/);
  assert.match(panel, /class="val del">Account/);
  assert.match(panel, /class="val ins">Contact/);
  assert.ok(!panel.includes("change-table"), "a flat scalar must not be forced into a schema change table");
});

test("filter table unwraps numberValue and unknown node types fall back without error", async () => {
  const before = model({ id: "L", type: "recordLookup", label: "L", properties: { object: "ApexLog", filters: [] } });
  const after = model({
    id: "L",
    type: "recordLookup",
    label: "L",
    properties: {
      object: "ApexLog",
      filters: [{ field: "LogLength", operator: "GreaterThan", value: { numberValue: "99.0" } }],
    },
  });
  const lookupPanel = await renderPanel(diffModel(before, after), "L");
  assert.match(lookupPanel, /<th>Filters<\/th>|Filters/);
  assert.match(lookupPanel, /class="val ins">99\.0/, "numberValue unwrapped");
  assert.ok(!lookupPanel.includes("numberValue"));

  const ub = model({ id: "U", type: "unknown", label: "U", properties: { foo: "x", items: ["a"] } });
  const ua = model({ id: "U", type: "unknown", label: "U", properties: { foo: "y", items: ["a", "b"] } });
  const unknownPanel = await renderPanel(diffModel(ub, ua), "U");
  assert.match(unknownPanel, /detail-section/, "unknown type still renders grouped sections");
  assert.match(unknownPanel, /<summary>Settings <span class="section-count">\(1\)<\/span><\/summary>/);
  assert.match(unknownPanel, /<th>Foo<\/th>/);
});

test("element captions describe each supported node type", () => {
  const cases: Record<NodeType, [Record<string, unknown>, string]> = {
    start: [
      { object: "Tag_Definition__c", triggerType: "RecordBeforeSave", recordTriggerType: "CreateAndUpdate" },
      "Tag_Definition__c · Before save · Create/Update",
    ],
    end: [{}, "End"],
    decision: [{ rules: { label: "Accepted" } }, "1 outcome + default"],
    assignment: [{ assignmentItems: [{}, {}] }, "2 assignments"],
    loop: [{ collectionReference: "Accounts" }, "Each in {!Accounts}"],
    recordLookup: [
      { object: "Account", getFirstRecordOnly: "true", filters: [{}, {}] },
      "Account · first record · 2 filters",
    ],
    recordCreate: [{ object: "Account" }, "Account"],
    recordUpdate: [{ inputReference: "Accounts", inputAssignments: {} }, "{!Accounts} · 1 field"],
    recordDelete: [{ inputReference: "Accounts" }, "{!Accounts}"],
    screen: [{ fields: { name: "Review" } }, "1 component"],
    subflow: [{ flowName: "Review_Record" }, "Runs Review_Record"],
    actionCall: [{ actionType: "apex", actionName: "TriggerActionFlowAddError" }, "apex · TriggerActionFlowAddError"],
    apexPluginCall: [{ actionName: "Plugin" }, "Plugin"],
    wait: [{ waitEvents: { label: "Resume" } }, "1 event"],
    step: [{}, "Step"],
    orchestratedStage: [{}, "Orchestrated Stage"],
    transform: [{}, "Transform"],
    collectionProcessor: [
      { collectionProcessorType: "SortCollectionProcessor", collectionReference: "Accounts" },
      "Sort {!Accounts}",
    ],
    customError: [{ customErrorMessages: { errorMessage: { stringValue: "Try again" } } }, '"Try again"'],
    recordRollback: [{}, "Roll Back"],
    unknown: [{}, "Unknown"],
  };
  for (const type of Object.keys(cases) as NodeType[]) {
    const [props, expected] = cases[type];
    assert.equal(nodeSummary(type, props), expected, type);
    assert.match(CARD_GLYPHS[type], /^<(path|rect|circle) /);
    assert.match(
      CARD_TYPE_TOKENS[type],
      /^(start|end|screen|decision|record|loop|subflow|assignment|action|wait|neutral)$/,
    );
  }
  assert.equal(nodeSummary("start", {}, { processType: "Flow" }), "Screen flow");
  assert.equal(nodeSummary("start", {}, { processType: "AutoLaunchedFlow" }), "Autolaunched flow");
  assert.equal(nodeSummary("recordLookup", { object: "Account", filters: {} }), "Account · all records · 1 filter");
  assert.equal(
    nodeSummary("customError", { customErrorMessages: { errorMessage: { $: { "xsi:nil": "true" } } } }),
    "No message set",
  );
  assert.equal(nodeSummary("customError", { customErrorMessages: [{}, {}] }), "2 messages");
});

test("element change captions group paths by leaf and direction", () => {
  const changes = [
    { path: "rules[0].conditions[1]", before: undefined, after: {} },
    { path: "filters[1]", before: {}, after: undefined },
    { path: "filters[2]", before: {}, after: undefined },
    { path: "inputAssignments[0]", before: {}, after: { field: "Name" } },
    { path: "inputAssignments[1]", before: {}, after: { field: "Id" } },
  ];
  assert.equal(changeSummary({ changes }), "+1 condition · −2 filters · +1 more");
  assert.equal(changeSummary({ changes: changes.slice(3) }), "2 fields changed");
  assert.equal(changeSummary({}), "Changed");
});

test("element card dimensions clamp text and keep End compact", () => {
  const node = {
    id: "node",
    status: "unchanged",
    label: "Short",
    type: "assignment",
    summary: "1 assignment",
  } as const;
  assert.deepEqual(cardSize(node), { width: 180, height: 60 });
  assert.deepEqual(cardSize({ ...node, summary: "Caption".repeat(40) }), { width: 320, height: 60 });
  assert.deepEqual(cardSize({ ...node, type: "end" }), { width: 128, height: 44 });
  const start = { ...node, type: "start", summary: "Start" } as const;
  assert.deepEqual(cardSize({ ...start, label: "FLOW_START" }), cardSize({ ...start, label: "Start" }));
});

test("element cards retain the node contract and display full text in tooltips", async () => {
  const before = buildModel(await parseXml(SAMPLE_XML));
  const after = structuredClone(before);
  const start = after.nodes.find((node) => node.type === "start")!;
  start.label = "FLOW_START";
  start.properties = { object: "Account", triggerType: "RecordAfterSave", recordTriggerType: "Update" };
  const originalStart = before.nodes.find((node) => node.id === start.id)!;
  Object.assign(originalStart, structuredClone(start));
  const longLabel = "W".repeat(90) + " <Review>";
  before.nodes.push({ id: "gone", type: "recordDelete", label: "Delete", properties: { inputReference: "Records" } });
  after.nodes.push({ id: "new", type: "subflow", label: longLabel, properties: { flowName: "Review" } });
  for (const [model, fields] of [
    [before, []],
    [after, [{}]],
  ] as const) {
    model.nodes.push({ id: "changed", type: "screen", label: "Review", properties: { fields } });
  }
  const diff = diffModel(before, after);
  assert.ok(diff.nodes.every((node) => node.summary));
  assert.equal(diff.nodes.find((node) => node.id === "changed")?.summary, "+1 field");
  assert.equal(diff.nodes.find((node) => node.id === start.id)?.after, undefined);

  const layout = await layoutDiff(diff);
  const dom = await renderDom(renderHtml(layout));
  try {
    for (const node of layout.nodes) {
      const card = dom.document.querySelector(`[data-node-id="${node.id}"]`)!;
      assert.equal(card.getAttribute("role"), "button");
      assert.equal(card.getAttribute("tabindex"), "0");
      assert.ok(card.classList.contains(node.status));
      assert.ok(card.classList.contains(`type-${node.type}`));
      assert.ok(card.querySelector(".card-tile.mono"));
      assert.ok(card.querySelector(".card-glyph"));
      for (const selector of [".card-label", ".card-cap"]) {
        const y = Number(card.querySelector(selector)?.getAttribute("y"));
        assert.ok(y > 0 && y < node.height);
      }
      assert.match(card.querySelector("title")?.textContent ?? "", new RegExp(NODE_TYPE_LABELS[node.type]));
      assert.equal(
        card.querySelector(".card-badge")?.textContent,
        node.status === "unchanged" ? undefined : node.status.toUpperCase(),
      );
    }
    const startCard = dom.document.querySelector(`[data-node-id="${start.id}"]`)!;
    startCard.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(startCard.querySelector(".card-label")?.textContent, "Start");
    assert.equal(startCard.querySelector(".card-cap")?.textContent, "Account · After save · Update");
    assert.equal(dom.document.getElementById("panel-title")?.textContent, "Start");
    assert.equal(dom.document.querySelector(".panel-node-summary")?.textContent, "Account · After save · Update");
    const added = dom.document.querySelector('[data-node-id="new"]')!;
    assert.match(added.querySelector(".card-label")?.textContent ?? "", /…$/);
    assert.equal(added.querySelector("title")?.textContent?.includes(longLabel), true);
    for (const [id, caption] of [
      ["new", "Runs Review"],
      ["gone", "{!Records}"],
    ]) {
      dom.document
        .querySelector(`[data-node-id="${id}"]`)!
        .dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      assert.equal(dom.document.querySelector("#panel-body > :first-child")?.textContent, caption);
    }
    dom.document
      .querySelector('[data-view-mode="changes"]')!
      .dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(startCard.getAttribute("style")?.includes("display: none"), true);
  } finally {
    dom.close();
  }
});

test("CLI as-built file mode writes a snapshot artifact", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-snapshot-out-"));
  await main([
    "--as-built",
    "--file",
    join(ROOT, "fixtures", "parse", "sample.flow-meta.xml"),
    "--out",
    outDir,
    "--json",
  ]);

  const html = readFileSync(
    join(
      outDir,
      readdirSync(outDir).find((name) => name.endsWith(".html"))!,
    ),
    "utf8",
  );
  const snapshot = JSON.parse(
    readFileSync(
      join(
        outDir,
        readdirSync(outDir).find((name) => name.endsWith(".diff.json"))!,
      ),
      "utf8",
    ),
  );
  assert.equal(snapshot.mode, "snapshot");
  assert.ok(snapshot.nodes.every((node: { status: string }) => node.status === "present"));
  assert.match(html, /data-mode="snapshot"/);
  assert.doesNotMatch(html, /data-view-mode="all"/);
});

test("CLI as-built mode rejects diff flags clearly", async () => {
  const previousExitCode = process.exitCode;
  const errors: string[] = [];
  const originalConsoleError = console.error;
  process.exitCode = undefined;
  console.error = (message?: unknown) => errors.push(String(message));
  try {
    await main(["--as-built", "--file", SAMPLE_XML, "--old", "before.flow-meta.xml"]);
  } finally {
    console.error = originalConsoleError;
    process.exitCode = previousExitCode;
  }
  assert.deepEqual(errors, ["--as-built cannot be combined with --old; choose snapshot input or diff mode."]);
});

test("CLI file mode writes diff.json and html artifacts", async () => {
  const inputDir = mkdtempSync(join(tmpdir(), "flow-delta-files-"));
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-out-"));
  const oldPath = join(inputDir, "old.flow-meta.xml");
  const newPath = join(inputDir, "new.flow-meta.xml");
  writeFileSync(oldPath, SAMPLE_XML, "utf8");
  writeFileSync(
    newPath,
    SAMPLE_XML.replace("<booleanValue>true</booleanValue>", "<booleanValue>false</booleanValue>"),
    "utf8",
  );

  const logs: string[] = [];
  const originalConsoleLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(" "));
  try {
    await main(["--old", oldPath, "--new", newPath, "--out", outDir, "--json"]);
  } finally {
    console.log = originalConsoleLog;
  }

  const files = readdirSync(outDir);
  const diffFiles = files.filter((name) => name.endsWith(".diff.json"));
  const htmlFiles = files.filter((name) => name.endsWith(".html"));
  assert.equal(diffFiles.length, 1);
  assert.equal(htmlFiles.length, 1);
  assert.deepEqual(logs, [
    "TA | Case | InsertAuroraTag: nodes 0 added, 0 deleted, 1 modified; edges 0 added, 0 deleted",
    `Artifacts written to ${outDir}`,
  ]);

  const diffJson = JSON.parse(readFileSync(join(outDir, diffFiles[0]), "utf8"));
  const expected = diffModel(
    buildModel(await parseXml(SAMPLE_XML)),
    buildModel(
      await parseXml(SAMPLE_XML.replace("<booleanValue>true</booleanValue>", "<booleanValue>false</booleanValue>")),
    ),
  );
  assert.ok(diffJson.nodes.every((node: { summary?: string }) => node.summary));
  assert.deepEqual(diffJson, JSON.parse(JSON.stringify(expected)));
});

test("CLI file mode reports flow-level attribute-only changes", async () => {
  const inputDir = mkdtempSync(join(tmpdir(), "flow-delta-header-files-"));
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-header-out-"));
  const oldPath = join(inputDir, "old.flow-meta.xml");
  const newPath = join(inputDir, "new.flow-meta.xml");
  writeFileSync(oldPath, SAMPLE_XML, "utf8");
  writeFileSync(newPath, SAMPLE_XML.replace("<status>Active</status>", "<status>Draft</status>"), "utf8");

  const logs: string[] = [];
  const originalConsoleLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(" "));
  try {
    await main(["--old", oldPath, "--new", newPath, "--out", outDir, "--json"]);
  } finally {
    console.log = originalConsoleLog;
  }

  assert.equal(logs.length, 2);
  assert.match(logs[0], /flow attributes: 1 changed \(status\)$/);
  assert.equal(logs[1], `Artifacts written to ${outDir}`);
  const diffFile = readdirSync(outDir).find((name) => name.endsWith(".diff.json"));
  assert.ok(diffFile);
  const diffJson = JSON.parse(readFileSync(join(outDir, diffFile), "utf8"));
  assert.equal(diffJson.summary.modifiedNodes, 0);
  assert.equal(diffJson.summary.changedFlowAttributes, 1);
  assert.deepEqual(diffJson.flowChanges, [{ path: "status", before: "Active", after: "Draft" }]);
});

test("reordering unordered filter arrays does not produce a diff", async () => {
  const original = await parseXml(SAMPLE_XML);
  const reordered = structuredClone(original);
  const filters = reordered.recordLookups?.[0]?.filters;
  assert.ok(filters && filters.length === 2);
  filters.reverse();

  const diff = diffModel(buildModel(original), buildModel(reordered));
  assert.equal(diff.summary.modifiedNodes, 0);
});

// --- Real Salesforce before/after fixtures (fixtures/diff/<name>/) ---------
// Each pair was retrieved from a real org. Summary expectations below were
// captured from the validated CLI output; they regression-lock the diff engine
// against real metadata, not just synthetic mutations. See
// docs/testing.md (scenario matrix).

interface ExpectedSummary {
  addedNodes: number;
  removedNodes: number;
  modifiedNodes: number;
  addedEdges: number;
  removedEdges: number;
  changedFlowAttributes?: number;
  addedResources?: number;
  removedResources?: number;
  modifiedResources?: number;
}

const DIFF_CASES: Array<{ name: string; expected: ExpectedSummary }> = [
  { name: "noop_save", expected: { addedNodes: 0, removedNodes: 0, modifiedNodes: 0, addedEdges: 0, removedEdges: 0 } },
  { name: "add_node", expected: { addedNodes: 1, removedNodes: 0, modifiedNodes: 0, addedEdges: 2, removedEdges: 1 } },
  // Added screen: start retargets to the new screen (1 added node), and because
  // locationX/Y + connectors are stripped from properties, no existing node is
  // marked modified — the rewire shows up purely as edges.
  {
    name: "add_screen",
    expected: { addedNodes: 1, removedNodes: 0, modifiedNodes: 0, addedEdges: 2, removedEdges: 1 },
  },
  {
    name: "delete_node",
    expected: { addedNodes: 0, removedNodes: 1, modifiedNodes: 0, addedEdges: 1, removedEdges: 2 },
  },
  {
    name: "modify_assignment",
    expected: { addedNodes: 0, removedNodes: 0, modifiedNodes: 1, addedEdges: 0, removedEdges: 0 },
  },
  {
    name: "modify_decision",
    expected: { addedNodes: 0, removedNodes: 0, modifiedNodes: 1, addedEdges: 0, removedEdges: 0 },
  },
  {
    name: "modify_filter_logic",
    expected: { addedNodes: 0, removedNodes: 0, modifiedNodes: 1, addedEdges: 0, removedEdges: 0 },
  },
  {
    name: "rewire_connector",
    expected: { addedNodes: 0, removedNodes: 0, modifiedNodes: 0, addedEdges: 3, removedEdges: 3 },
  },
  // fault_path bundles two real changes: the fault path (added customError node
  // + fault edge) AND a re-added decision condition, plus an added ErrorMessage
  // text template. We assert it as-is.
  {
    name: "fault_path",
    expected: { addedNodes: 1, removedNodes: 0, modifiedNodes: 1, addedEdges: 2, removedEdges: 0, addedResources: 1 },
  },
  {
    name: "modify_resources",
    expected: {
      addedNodes: 0,
      removedNodes: 0,
      modifiedNodes: 0,
      addedEdges: 0,
      removedEdges: 0,
      addedResources: 1,
      removedResources: 1,
      modifiedResources: 7,
    },
  },
  {
    name: "deactivate_flow",
    expected: {
      addedNodes: 0,
      removedNodes: 0,
      modifiedNodes: 0,
      addedEdges: 0,
      removedEdges: 0,
      changedFlowAttributes: 1,
    },
  },
  {
    name: "bump_api_version",
    expected: {
      addedNodes: 0,
      removedNodes: 0,
      modifiedNodes: 0,
      addedEdges: 0,
      removedEdges: 0,
      changedFlowAttributes: 2,
    },
  },
];

async function diffFixture(name: string) {
  const dir = join(ROOT, "fixtures", "diff", name);
  const beforeXml = readFileSync(join(dir, "before.flow-meta.xml"), "utf8");
  const afterXml = readFileSync(join(dir, "after.flow-meta.xml"), "utf8");
  const oldModel = buildModel(await parseXml(beforeXml));
  const newModel = buildModel(await parseXml(afterXml));
  oldModel.header = await extractFlowHeader(beforeXml);
  newModel.header = await extractFlowHeader(afterXml);
  oldModel.resources = await extractFlowResources(beforeXml);
  newModel.resources = await extractFlowResources(afterXml);
  return diffModel(oldModel, newModel);
}

function extractData(html: string) {
  const match = html.match(/<script type="application\/json" id="flow-artifact-data">(.*?)<\/script>/s);
  assert.ok(match, "expected embedded DATA payload");
  return JSON.parse(match[1]);
}

for (const { name, expected } of DIFF_CASES) {
  test(`diff fixture "${name}" matches expected summary`, async () => {
    const { summary } = await diffFixture(name);
    assert.equal(summary.addedNodes, expected.addedNodes, "addedNodes");
    assert.equal(summary.removedNodes, expected.removedNodes, "removedNodes");
    assert.equal(summary.modifiedNodes, expected.modifiedNodes, "modifiedNodes");
    assert.equal(summary.addedEdges, expected.addedEdges, "addedEdges");
    assert.equal(summary.removedEdges, expected.removedEdges, "removedEdges");
    assert.equal(summary.changedFlowAttributes, expected.changedFlowAttributes ?? 0, "changedFlowAttributes");
    assert.equal(summary.addedResources, expected.addedResources ?? 0, "addedResources");
    assert.equal(summary.removedResources, expected.removedResources ?? 0, "removedResources");
    assert.equal(summary.modifiedResources, expected.modifiedResources ?? 0, "modifiedResources");
  });
}

test('diff fixture "deactivate_flow" reports a header-only deactivation', async () => {
  const diff = await diffFixture("deactivate_flow");
  assert.equal(diff.summary.changedFlowAttributes, 1);
  assert.deepEqual(diff.flowChanges, [{ path: "status", before: "Active", after: "Draft" }]);
  assert.ok(
    diff.nodes.every((node) => node.status === "unchanged"),
    "all nodes unchanged",
  );
  assert.ok(
    diff.edges.every((edge) => edge.status === "unchanged"),
    "all edges unchanged",
  );
});

test('diff fixture "bump_api_version" reports header-only API/run-mode changes', async () => {
  const diff = await diffFixture("bump_api_version");
  assert.equal(diff.summary.changedFlowAttributes, 2);
  assert.deepEqual(
    diff.flowChanges?.map((change) => change.path),
    ["runInMode", "apiVersion"],
  );
  assert.ok(
    diff.nodes.every((node) => node.status === "unchanged"),
    "all nodes unchanged",
  );
  assert.ok(
    diff.edges.every((edge) => edge.status === "unchanged"),
    "all edges unchanged",
  );
});

test('diff fixture "noop_save" is a pure no-op (every node and edge unchanged)', async () => {
  const diff = await diffFixture("noop_save");
  assert.ok(diff.nodes.length > 0, "expected the flow to have nodes");
  assert.ok(
    diff.nodes.every((node) => node.status === "unchanged"),
    "all nodes unchanged",
  );
  assert.ok(
    diff.edges.every((edge) => edge.status === "unchanged"),
    "all edges unchanged",
  );
});

test('diff fixture "modify_decision" reports the exact condition path', async () => {
  const diff = await diffFixture("modify_decision");
  const node = diff.nodes.find((n) => n.id === "Includes_Jawn");
  assert.equal(node?.status, "modified");
  assert.ok(
    node?.changes?.some((c) => c.path === "rules[0].conditions[1]"),
    "expected a delta at rules[0].conditions[1]",
  );
});

test('diff fixture "modify_assignment" reports the assignmentItems path', async () => {
  const diff = await diffFixture("modify_assignment");
  const node = diff.nodes.find((n) => n.id === "Jawn_that_Jawn");
  assert.equal(node?.status, "modified");
  assert.ok(
    node?.changes?.some((c) => c.path === "assignmentItems[1]"),
    "expected a delta at assignmentItems[1]",
  );
});

test('diff fixture "rewire_connector" changes only edges, not nodes', async () => {
  const diff = await diffFixture("rewire_connector");
  assert.ok(
    diff.nodes.every((node) => node.status === "unchanged"),
    "all nodes unchanged",
  );
  assert.equal(diff.summary.addedEdges, 3);
  assert.equal(diff.summary.removedEdges, 3);
});

test('rendered "rewire_connector" distinguishes added and deleted edges', async () => {
  const diff = await diffFixture("rewire_connector");
  const html = renderHtml(await layoutDiff(diff));

  assert.equal([...html.matchAll(/class="edge normal added"/g)].length, 3);
  assert.equal([...html.matchAll(/class="edge normal deleted"/g)].length, 3);
  assert.match(html, /data-view-mode="changes"/);
});

test('diff fixture "fault_path" adds a kind=fault edge into the error node', async () => {
  const diff = await diffFixture("fault_path");
  assert.ok(
    diff.nodes.some((n) => n.id === "Error_on_Get_Children" && n.status === "added"),
    "expected the custom error node to be added",
  );
  const faultEdge = diff.edges.find((e) => e.kind === "fault" && e.status === "added");
  assert.ok(faultEdge, "expected an added fault edge");
  assert.equal(faultEdge?.target, "Error_on_Get_Children");
});

test("diffs wait events, record and stage faults, downstream links, and same-type scheduled paths", async () => {
  const diff = await diffFixture("complete_connectors");
  function hasEdge(source: string, target: string, kind: string, status: string) {
    return diff.edges.some(
      (edge) => edge.source === source && edge.target === target && edge.kind === kind && edge.status === status,
    );
  }
  for (const [source, kind] of [
    ["Wait", "normal"],
    ["Stage", "fault"],
    ["Create", "fault"],
    ["Get", "fault"],
  ]) {
    assert.ok(hasEdge(source, "Handler_A", kind, "deleted"), source);
    assert.ok(hasEdge(source, "Handler_B", kind, "added"), source);
  }
  assert.ok(hasEdge("Handler_A", "Finish_A", "normal", "deleted"));
  assert.ok(hasEdge("Handler_B", "Finish_B", "normal", "added"));
  const scheduled = diff.edges.filter(({ id }) => id.includes("#scheduled:"));
  assert.equal(new Set(scheduled.map(({ id }) => id)).size, 3);
  assert.ok(scheduled.some(({ id, status }) => id.endsWith(":First_Schedule") && status === "unchanged"));
  assert.ok(scheduled.some(({ id, status }) => id.endsWith(":Second_Schedule") && status === "deleted"));
  assert.ok(scheduled.some(({ id, status }) => id.endsWith(":Second_Schedule") && status === "added"));
});

test("renderHtml renders Resources tab and popover with escaped markup and mutually exclusive toggle", async () => {
  const diff = await diffFixture("modify_resources");
  diff.flowChanges = [{ path: "status", before: "Active", after: "Draft" }];
  diff.summary.changedFlowAttributes = 1;
  const html = renderHtml(await layoutDiff(diff));
  assert.match(html, /id="flow-tab"/);
  assert.match(html, /id="resources-tab"/);
  assert.match(html, /\+1\/−1\/~7 resources/);
  assert.doesNotMatch(html, /<script>alert\("xss"\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.ok(!html.includes("http://"));
  assert.ok(!html.includes("https://"));

  const dom = await renderDom(html);
  try {
    const overlay = dom.document.querySelector(".canvas-overlay") as HTMLElement;
    const tabs = overlay?.querySelector(".canvas-tabs") as HTMLElement;
    const flowTab = dom.document.getElementById("flow-tab") as HTMLButtonElement;
    const flowPopover = dom.document.getElementById("flow-popover") as HTMLElement;
    const resTab = dom.document.getElementById("resources-tab") as HTMLButtonElement;
    const resPopover = dom.document.getElementById("resources-popover") as HTMLElement;

    assert.ok(overlay);
    assert.ok(tabs);
    assert.ok(tabs.contains(flowTab));
    assert.ok(tabs.contains(resTab));
    assert.ok(overlay.contains(flowPopover));
    assert.ok(overlay.contains(resPopover));
    assert.ok(!tabs.contains(flowPopover));
    assert.ok(!tabs.contains(resPopover));

    flowTab.click();
    assert.equal(flowPopover.hidden, false);
    assert.equal(resPopover.hidden, true);

    resTab.click();
    assert.equal(resPopover.hidden, false);
    assert.equal(flowPopover.hidden, true);
    assert.equal(flowTab.getAttribute("aria-expanded"), "false");

    dom.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(resPopover.hidden, true);
    assert.equal(resTab.getAttribute("aria-expanded"), "false");

    resTab.click();
    const node = dom.document.querySelector(".node");
    assert.ok(node);
    node.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(resPopover.hidden, true);

    resTab.click();
    dom.document.body.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(resPopover.hidden, true);
    assert.deepEqual(dom.errors, []);
  } finally {
    dom.close();
  }

  const unchanged = renderHtml(
    await layoutDiff(
      diffModel(
        model({ id: "A", type: "start", label: "A", properties: {} }),
        model({ id: "A", type: "start", label: "A", properties: {} }),
      ),
    ),
  );
  assert.ok(!unchanged.includes('id="resources-tab"'));
  assert.ok(!unchanged.includes("resources</span>"));
});

test("element filters keep document order for numbered filterLogic and sort for and/or", async () => {
  const filterA =
    "<filters><field>A</field><operator>EqualTo</operator><value><stringValue>1</stringValue></value></filters>";
  const filterB =
    "<filters><field>B</field><operator>EqualTo</operator><value><stringValue>2</stringValue></value></filters>";
  const elementXml = (logic: string | undefined, body: string) =>
    `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
      <start>
        <locationX>0</locationX>
        <locationY>0</locationY>
        <connector><targetReference>Get_Thing</targetReference></connector>
      </start>
      <recordLookups>
        <name>Get_Thing</name>
        <object>Thing__c</object>
        <storeOutputAutomatically>true</storeOutputAutomatically>
        ${logic === undefined ? "" : `<filterLogic>${logic}</filterLogic>`}
        ${body}
      </recordLookups>
    </Flow>`;
  const diffFor = async (logic: string | undefined, beforeBody: string, afterBody: string) =>
    diffModel(
      buildModel(await parseXml(elementXml(logic, beforeBody))),
      buildModel(await parseXml(elementXml(logic, afterBody))),
    );

  // Order is irrelevant for bare and/or (and an absent filterLogic defaults to and), so a reorder is silent.
  for (const logic of [undefined, "and", "AND", "or"]) {
    const diff = await diffFor(logic, filterA + filterB, filterB + filterA);
    assert.equal(diff.summary.modifiedNodes, 0, `filters reorder with filterLogic=${String(logic)} is ignored`);
    assert.equal(diff.nodes.find((n) => n.id === "Get_Thing")?.status, "unchanged");
  }

  // A numbered filterLogic refers to filters by position, so a reorder is a real change.
  for (const logic of ["1 AND 2", "2 AND 1", "1 OR 2", "(1 AND 2) OR 3"]) {
    const diff = await diffFor(logic, filterA + filterB, filterB + filterA);
    assert.equal(diff.summary.modifiedNodes, 1, `filters reorder with filterLogic=${logic} is reported`);
    const node = diff.nodes.find((n) => n.id === "Get_Thing");
    assert.equal(node?.status, "modified");
    assert.deepEqual(
      node?.changes?.map((c) => c.path),
      ["filters[0].field", "filters[0].value.stringValue", "filters[1].field", "filters[1].value.stringValue"],
    );
  }

  // Growing a numbered filter list reports the added entry at its own path, not a replaced array.
  const grown = await diffFor("1 AND 2", filterA, filterA + filterB);
  assert.deepEqual(
    grown.nodes.find((n) => n.id === "Get_Thing")?.changes?.map((c) => c.path),
    ["filters[1]"],
  );

  // Changing only filterLogic is reported on its own.
  const logicChanged = diffModel(
    buildModel(await parseXml(elementXml("and", filterA + filterB))),
    buildModel(await parseXml(elementXml("1 AND 2", filterA + filterB))),
  );
  assert.deepEqual(
    logicChanged.nodes.find((n) => n.id === "Get_Thing")?.changes?.map((c) => c.path),
    ["filterLogic"],
  );
});

test('diff fixture "modify_filter_logic" reports reordered filters under numbered filterLogic', async () => {
  const diff = await diffFixture("modify_filter_logic");
  assert.equal(diff.summary.modifiedNodes, 1);
  assert.equal(diff.summary.addedNodes, 0);
  assert.equal(diff.summary.removedNodes, 0);
  assert.equal(diff.summary.addedEdges, 0);
  assert.equal(diff.summary.removedEdges, 0);
  assert.equal(diff.summary.changedFlowAttributes, 0);
  assert.equal(diff.summary.addedResources, 0);
  assert.equal(diff.summary.removedResources, 0);
  assert.equal(diff.summary.modifiedResources, 0);

  const modified = diff.nodes.filter((n) => n.status === "modified");
  assert.equal(modified.length, 1);
  assert.equal(modified[0].id, "Get_Account");
  assert.equal(modified[0].type, "recordLookup");
  assert.deepEqual(
    modified[0].changes?.map((c) => c.path),
    ["filters[0].field", "filters[0].value.stringValue", "filters[1].field", "filters[1].value.stringValue"],
  );
});
