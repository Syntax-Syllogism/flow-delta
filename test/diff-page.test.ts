import { test } from "node:test";
import assert from "node:assert/strict";
import { diffPage } from "../src/flexipage/diff-page.ts";
import type { PageHeader, PageModel } from "../src/flexipage/page-model.ts";

function pageModel(header: PageHeader): PageModel {
  return { pageName: "Contact Record Page", header, regions: [] };
}

test("page header changes are sorted in header order", () => {
  const diff = diffPage(
    pageModel({ masterLabel: "Old Label", template: "oldTemplate", description: "Old description" }),
    pageModel({ masterLabel: "New Label", template: "newTemplate", description: "New description" }),
  );
  assert.deepEqual(diff.pageChanges, [
    { path: "masterLabel", before: "Old Label", after: "New Label" },
    { path: "template", before: "oldTemplate", after: "newTemplate" },
    { path: "description", before: "Old description", after: "New description" },
  ]);
  assert.equal(diff.summary.changedPageAttributes, 3);
});

test("unknown page header fields sort after known fields", () => {
  const oldHeader = { masterLabel: "Old Label", custom: "before" } as unknown as PageHeader;
  const newHeader = { masterLabel: "New Label", custom: "after" } as unknown as PageHeader;
  const diff = diffPage(pageModel(oldHeader), pageModel(newHeader));
  assert.deepEqual(diff.pageChanges, [
    { path: "masterLabel", before: "Old Label", after: "New Label" },
    { path: "custom", before: "before", after: "after" },
  ]);
  assert.equal(diff.summary.changedPageAttributes, 2);
});
