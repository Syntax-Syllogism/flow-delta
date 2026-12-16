import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { publishPrArtifacts } from "../src/ci/github-pr-artifacts.ts";

const env = {
  apiUrl: "https://api.github.example/",
  serverUrl: "https://github.example/",
  owner: "acme",
  repo: "reports",
  prNumber: "42",
  runId: "9",
  token: "secret",
  commitSha: "merge-sha",
};
const prApi = "https://api.github.example/repos/acme/reports/pulls/42";
const artifactPage = "https://github.example/acme/reports/pull/42/artifacts";
const html = "<!doctype html><h1>Diff</h1>";

function fixture(t: TestContext, stems = ["first", "second", "third"]) {
  const inputDir = mkdtempSync(join(tmpdir(), "pr-artifacts-"));
  t.after(() => rmSync(inputDir, { recursive: true, force: true }));
  for (const stem of stems) writeFileSync(join(inputDir, `${stem}.html`), html);
  return { env, inputDir, label: "FlowDelta", stems, headSha: "event-head-sha" };
}

test("publishes HTML under stable names with a distinct namespace per product", async (t) => {
  const input = fixture(t, ["same-stem"]);
  const names: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    names.push(String(url));
    assert.equal(init?.method, "PUT");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer secret");
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(String(init.body)), {
      type: "embedded_html",
      body: html,
      commit_oid: "event-head-sha",
    });
    const number = names.length < 3 ? 17 : 18;
    return Response.json({ number }, { status: names.length === 2 ? 200 : 201 });
  };
  const flow = { "same-stem.html": `${artifactPage}/17` };
  assert.deepEqual(await publishPrArtifacts(input, fetchImpl), flow);
  assert.deepEqual(await publishPrArtifacts(input, fetchImpl), flow);
  assert.deepEqual(await publishPrArtifacts({ ...input, label: "FlexiPageDelta" }, fetchImpl), {
    "same-stem.html": `${artifactPage}/18`,
  });
  assert.deepEqual(names, [
    `${prApi}/artifacts/FlowDelta%20same-stem.html`,
    `${prApi}/artifacts/FlowDelta%20same-stem.html`,
    `${prApi}/artifacts/FlexiPageDelta%20same-stem.html`,
  ]);
});

for (const headLookupWorks of [true, false]) {
  test(`uses the API head when available (lookup succeeds: ${headLookupWorks})`, async (t) => {
    const input = fixture(t, ["first"]);
    const warn = t.mock.method(console, "error", () => {});
    const urls: string[] = [];
    const result = await publishPrArtifacts({ ...input, headSha: undefined }, async (url, init) => {
      urls.push(String(url));
      if (String(url) === prApi) {
        return headLookupWorks
          ? Response.json({ head: { sha: "api-head-sha" } })
          : new Response("No access", { status: 403 });
      }
      assert.deepEqual(JSON.parse(String(init?.body)), {
        type: "embedded_html",
        body: html,
        ...(headLookupWorks ? { commit_oid: "api-head-sha" } : {}),
      });
      return Response.json({ number: 17 });
    });
    assert.deepEqual(urls, [prApi, `${prApi}/artifacts/FlowDelta%20first.html`]);
    assert.deepEqual(result, { "first.html": `${artifactPage}/17` });
    assert.equal(warn.mock.callCount(), headLookupWorks ? 0 : 1);
  });
}

for (const status of [409, 413, 422]) {
  test(`skips one artifact after HTTP ${status} and continues`, async (t) => {
    const warn = t.mock.method(console, "error", () => {});
    let calls = 0;
    const detail = "x".repeat(220);
    const result = await publishPrArtifacts(fixture(t), async () => {
      calls += 1;
      return calls === 2 ? new Response(detail, { status }) : Response.json({ number: calls });
    });
    assert.equal(calls, 3);
    assert.deepEqual(result, { "first.html": `${artifactPage}/1`, "third.html": `${artifactPage}/3` });
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0].arguments[0]), new RegExp(`second.html: HTTP ${status} x{200}$`));
  });
}

for (const [label, failure, keepFirst] of [
  ["HTTP 403 on the first write", () => new Response("No access", { status: 403 }), false],
  ["HTTP 403 on the second write", () => new Response("No access", { status: 403 }), true],
  [
    "a network error",
    () => {
      throw new Error("offline");
    },
    false,
  ],
  ["an invalid artifact number", () => Response.json({ number: "1" }), false],
] as const) {
  test(`stops publishing after ${label}`, async (t) => {
    const warn = t.mock.method(console, "error", () => {});
    let calls = 0;
    const result = await publishPrArtifacts(fixture(t), async () => {
      calls += 1;
      return keepFirst && calls === 1 ? Response.json({ number: 1 }) : failure();
    });
    assert.equal(calls, keepFirst ? 2 : 1);
    assert.deepEqual(result, keepFirst ? { "first.html": `${artifactPage}/1` } : {});
    assert.equal(warn.mock.callCount(), 1);
  });
}

for (const retrySucceeds of [true, false]) {
  test(`waits for Retry-After and retries one write (retry succeeds: ${retrySucceeds})`, async (t) => {
    const warn = t.mock.method(console, "error", () => {});
    const input = fixture(t, ["first", "second"]);
    const requests: string[] = [];
    let throttledAt = 0;
    const result = await publishPrArtifacts(input, async (url) => {
      requests.push(String(url));
      if (requests.length === 1) {
        throttledAt = performance.now();
        return new Response(null, { status: 429, headers: { "Retry-After": retrySucceeds ? "1" : "0" } });
      }
      if (!retrySucceeds) return new Response(null, { status: 429 });
      if (requests.length === 2) assert.ok(performance.now() - throttledAt >= 900);
      return Response.json({ number: requests.length }, { status: 201 });
    });
    assert.deepEqual(requests, [
      `${prApi}/artifacts/FlowDelta%20first.html`,
      `${prApi}/artifacts/FlowDelta%20first.html`,
      ...(retrySucceeds ? [`${prApi}/artifacts/FlowDelta%20second.html`] : []),
    ]);
    assert.deepEqual(
      result,
      retrySucceeds ? { "first.html": `${artifactPage}/2`, "second.html": `${artifactPage}/3` } : {},
    );
    assert.equal(warn.mock.callCount(), retrySucceeds ? 0 : 1);
  });
}

test("skips missing HTML and issues no API requests when there are no stems", async (t) => {
  const warn = t.mock.method(console, "error", () => {});
  const input = fixture(t, ["present"]);
  const fetchImpl = t.mock.fn(async () => Response.json({ number: 1 }));
  assert.deepEqual(await publishPrArtifacts({ ...input, stems: ["missing", "present"] }, fetchImpl), {
    "present.html": `${artifactPage}/1`,
  });
  assert.match(String(warn.mock.calls[0].arguments[0]), /missing.html/);
  assert.deepEqual(await publishPrArtifacts({ ...input, stems: [], headSha: undefined }, fetchImpl), {});
  assert.equal(fetchImpl.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 1);
});
