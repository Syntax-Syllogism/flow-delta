import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXPECTED_MODIFY_RESOURCES,
  FLOW_RESOURCES_HEADER,
  FLOW_SMOKE_CHECKS,
  findReportRowBySuffix,
  isPrArtifactUrl,
  parseCounts,
  parseReportTable,
  verifyFlowRowCounts,
  verifyHtmlDiff,
  verifyModifyFilterLogicArtifact,
  verifyModifyResourcesArtifact,
} from "../scripts/smoke-report.mjs";

const GITHUB_COMMENT = `<!-- FlowDelta:report -->

## 🔍 FlowDelta — 3 flows changed

| Flow | Nodes (+/-/~) | Edges (+/-) | Flow Attributes (+/-/~) | Resources (+/-/~) | Diff |
| --- | ---: | ---: | ---: | ---: | --- |
| smoke-01-add_node | +1 / −0 / ~0 | +2 / −1 | +0 / −0 / ~0 | +0 / −0 / ~0 | [View](https://artifacts.example.test/add_node.html) · [PR artifact](https://github.com/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/101) |
| smoke-10-modify_filter_logic | +0 / −0 / ~1 | +0 / −0 | +0 / −0 / ~0 | +0 / −0 / ~0 | [View](https://artifacts.example.test/modify_filter_logic.html) · [PR artifact](https://github.com/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/102) |
| smoke-11-modify_resources | +0 / −0 / ~0 | +0 / −0 | +0 / −0 / ~0 | +1 / −1 / ~7 | [View](https://artifacts.example.test/modify_resources.html) · [PR artifact](https://github.com/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/103) |
`;

const GITLAB_COMMENT = `<!-- FlowDelta:report -->

## 🔍 FlowDelta — 2 flows changed

| Flow | Nodes (+/-/~) | Edges (+/-) | Flow Attributes (+/-/~) | Resources (+/-/~) | Diff |
| --- | ---: | ---: | ---: | ---: | --- |
| smoke-10-modify_filter_logic | +0 / -0 / ~1 | +0 / -0 | +0 / -0 / ~0 | +0 / -0 / ~0 | [View](https://gitlab.com/j.p.richter/flow-delta-example/-/jobs/99/artifacts/file/flow-delta-out/smoke-10-modify_filter_logic.html) |
| smoke-11-modify_resources | +0 / -0 / ~0 | +0 / -0 | +0 / -0 / ~0 | +1 / -1 / ~7 | [View](https://gitlab.com/j.p.richter/flow-delta-example/-/jobs/99/artifacts/file/flow-delta-out/smoke-11-modify_resources.html) |
`;

test("parseCounts accepts both Unicode minus and ASCII hyphen", () => {
  assert.deepEqual(parseCounts("+1 / −2 / ~3"), { added: 1, removed: 2, modified: 3 });
  assert.deepEqual(parseCounts("+1 / -2 / ~3"), { added: 1, removed: 2, modified: 3 });
  assert.deepEqual(parseCounts("+2 / −1"), { added: 2, removed: 1 });
  assert.deepEqual(parseCounts("+2 / -1"), { added: 2, removed: 1 });
  assert.equal(parseCounts("not a count"), null);
  assert.equal(parseCounts(undefined), null);
});

test("parseReportTable parses headers, counts, View links, and optional PR artifact links", () => {
  const gh = parseReportTable(GITHUB_COMMENT);
  assert.ok(gh);
  assert.ok(gh.headers.includes(FLOW_RESOURCES_HEADER));
  assert.equal(gh.rows.length, 3);
  assert.equal(gh.rows[2].name, "smoke-11-modify_resources");
  assert.equal(gh.rows[2].viewUrl, "https://artifacts.example.test/modify_resources.html");
  assert.equal(
    gh.rows[2].prArtifactUrl,
    "https://github.com/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/103",
  );

  const gl = parseReportTable(GITLAB_COMMENT);
  assert.ok(gl);
  assert.equal(gl.rows.length, 2);
  assert.equal(gl.rows[1].prArtifactUrl, undefined);
  assert.match(gl.rows[1].viewUrl ?? "", /gitlab\.com/);
});

test("parseReportTable unescapes escaped pipes inside cell names", () => {
  const table = parseReportTable(
    [
      "| Flow | Nodes (+/-/~) | Edges (+/-) | Flow Attributes (+/-/~) | Resources (+/-/~) | Diff |",
      "| --- | ---: | ---: | ---: | ---: | --- |",
      "| smoke-01-a\\|b | +0 / −0 / ~1 | +0 / −0 | +0 / −0 / ~0 | +0 / −0 / ~0 | [View](https://example.test/ab.html) |",
    ].join("\n"),
  );
  assert.ok(table);
  assert.equal(table.rows[0].name, "smoke-01-a|b");
});

test("findReportRowBySuffix ignores smoke numeric index shifts", () => {
  const table = parseReportTable(GITHUB_COMMENT.replace("smoke-11-modify_resources", "smoke-99-modify_resources"));
  assert.ok(table);
  const row = findReportRowBySuffix(table.rows, "-modify_resources");
  assert.ok(row);
  assert.equal(row.name, "smoke-99-modify_resources");
  assert.equal(findReportRowBySuffix(table.rows, "-does_not_exist"), undefined);
});

test("verifyFlowRowCounts accepts exact matches and reports mismatches and missing columns", () => {
  const table = parseReportTable(GITHUB_COMMENT);
  assert.ok(table);
  for (const check of FLOW_SMOKE_CHECKS) {
    const row = findReportRowBySuffix(table.rows, check.suffix);
    assert.ok(row, `expected row ${check.suffix}`);
    assert.deepEqual(verifyFlowRowCounts(row, check.expected), []);
  }

  const wrongCounts = parseReportTable(GITHUB_COMMENT.replace("+1 / −1 / ~7", "+1 / −0 / ~7"));
  assert.ok(wrongCounts);
  const wrongRow = findReportRowBySuffix(wrongCounts.rows, "-modify_resources");
  assert.ok(wrongRow);
  const errors = verifyFlowRowCounts(wrongRow, FLOW_SMOKE_CHECKS[1].expected);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Resources \(\+\/-\/~\)/);
  assert.match(errors[0], /expected \+1 \/ −1 \/ ~7, got \+1 \/ −0 \/ ~7/);

  const extraModifiedOnEdges = parseReportTable(
    GITHUB_COMMENT.replace("+0 / −0 | +0 / −0 / ~0 | +1 / −1 / ~7", "+0 / −0 / ~1 | +0 / −0 / ~0 | +1 / −1 / ~7"),
  );
  assert.ok(extraModifiedOnEdges);
  const extraRow = findReportRowBySuffix(extraModifiedOnEdges.rows, "-modify_resources");
  assert.ok(extraRow);
  assert.match(verifyFlowRowCounts(extraRow, FLOW_SMOKE_CHECKS[1].expected)[0], /Edges \(\+\/-\)/);

  const missingResourcesCol = parseReportTable(
    [
      "| Flow | Nodes (+/-/~) | Edges (+/-) | Flow Attributes (+/-/~) | Diff |",
      "| --- | ---: | ---: | ---: | --- |",
      "| smoke-11-modify_resources | +0 / −0 / ~0 | +0 / −0 | +0 / −0 / ~0 | [View](https://example.test/res.html) |",
    ].join("\n"),
  );
  assert.ok(missingResourcesCol);
  assert.ok(!missingResourcesCol.headers.includes(FLOW_RESOURCES_HEADER));
  const missingRow = findReportRowBySuffix(missingResourcesCol.rows, "-modify_resources");
  assert.ok(missingRow);
  const missingErrors = verifyFlowRowCounts(missingRow, FLOW_SMOKE_CHECKS[1].expected);
  assert.match(missingErrors[0], /missing column "Resources \(\+\/-\/~\)"/);
});

test("isPrArtifactUrl validates GitHub PR artifact URLs against the review context", () => {
  const expected = {
    origin: "https://github.com",
    repo: "Syntax-Syllogism/flow-delta-example",
    pullNumber: 20,
  };
  assert.equal(
    isPrArtifactUrl("https://github.com/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/12345", expected),
    true,
  );
  assert.equal(
    isPrArtifactUrl("https://evil.example/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/12345", expected),
    false,
  );
  assert.equal(isPrArtifactUrl("https://github.com/other/repo/pull/20/artifacts/12345", expected), false);
  assert.equal(
    isPrArtifactUrl("https://github.com/Syntax-Syllogism/flow-delta-example/pull/21/artifacts/12345", expected),
    false,
  );
  assert.equal(
    isPrArtifactUrl("https://github.com/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/12345?extra=1", expected),
    false,
  );
  assert.equal(
    isPrArtifactUrl("https://github.com/Syntax-Syllogism/flow-delta-example/actions/runs/99", expected),
    false,
  );
  assert.equal(
    isPrArtifactUrl("http://github.com/Syntax-Syllogism/flow-delta-example/pull/20/artifacts/12345", expected),
    false,
  );
  assert.equal(isPrArtifactUrl("not-a-url", expected), false);
  assert.equal(isPrArtifactUrl(undefined, expected), false);
});

test("artifact verifiers check diff header, filter-logic node, and resources tab/popover", () => {
  assert.deepEqual(
    verifyHtmlDiff('<body data-mode="diff"><h1>FlexiPageDelta — Page</h1></body>', "FlexiPageDelta"),
    [],
  );
  assert.equal(verifyHtmlDiff("<html></html>", "FlexiPageDelta").length, 1);

  const filterHtml =
    '<body data-mode="diff"><h1>FlowDelta — smoke-10-modify_filter_logic</h1><g class="node modified type-recordLookup"></g><script>{"status":"modified"}</script></body>';
  assert.deepEqual(verifyModifyFilterLogicArtifact(filterHtml), []);
  assert.match(
    verifyModifyFilterLogicArtifact('<body data-mode="diff"><h1>FlowDelta — x</h1></body>')[0],
    /type-recordLookup/,
  );

  const popoverEntries = EXPECTED_MODIFY_RESOURCES.map(
    (name) =>
      `<div class="resource-entry modified"><div class="resource-entry-head"><span class="resource-name">${name}</span></div></div>`,
  ).join("");
  const resHtml = [
    '<body data-mode="diff"><h1>FlowDelta — smoke-11-modify_resources</h1>',
    '<button id="resources-tab">Resources (9)</button>',
    `<div id="resources-popover"><div class="flow-popover-body">${popoverEntries}</div></div>`,
    "</body>",
  ].join("");
  assert.deepEqual(verifyModifyResourcesArtifact(resHtml), []);

  const missingTab = verifyModifyResourcesArtifact(resHtml.replace('id="resources-tab"', ""));
  assert.match(missingTab[0], /resources-tab/);

  const missingName = verifyModifyResourcesArtifact(
    resHtml.replace('<span class="resource-name">AddedConst</span>', ""),
  );
  assert.match(missingName[0], /AddedConst/);

  const embeddedOnly = verifyModifyResourcesArtifact(
    `${resHtml.replace('<span class="resource-name">DueDate</span>', "")}<script>const data = "DueDate";</script>`,
  );
  assert.match(embeddedOnly[0], /DueDate/);
});
