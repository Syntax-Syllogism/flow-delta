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

const permissionError = () => Response.json({ message: "Resource not accessible by integration" }, { status: 403 });

for (const [label, failure, keepFirst] of [
  ["HTTP 403 on the first write", permissionError, false],
  ["HTTP 403 on the second write", permissionError, true],
  ["HTTP 500", () => new Response("Server error", { status: 500 }), false],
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
    const { delays, sleep } = fakeSleep();
    const result = await publishPrArtifacts(
      fixture(t),
      async () => {
        calls += 1;
        return keepFirst && calls === 1 ? Response.json({ number: 1 }) : failure();
      },
      sleep,
    );
    assert.equal(calls, keepFirst ? 2 : 1);
    assert.deepEqual(delays, []);
    assert.deepEqual(result, keepFirst ? { "first.html": `${artifactPage}/1` } : {});
    assert.equal(warn.mock.callCount(), 1);
    assert.match(
      String(warn.mock.calls[0].arguments[0]),
      new RegExp(`; stopped publishing, ${keepFirst ? 1 : 2} more not attempted$`),
    );
  });
}

function fakeSleep() {
  const delays: number[] = [];
  return { delays, sleep: async (ms: number) => void delays.push(ms) };
}

function throttled(retryAfter?: string, status = 429, body = "Artifact writes are temporarily throttled.") {
  return new Response(body, { status, headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter } });
}

const messages = (warn: { mock: { calls: { arguments: unknown[] }[] } }) =>
  warn.mock.calls.map((call) => String(call.arguments[0]));

test("retries a throttled write more than once and links every artifact", async (t) => {
  const warn = t.mock.method(console, "error", () => {});
  const { delays, sleep } = fakeSleep();
  const urls: string[] = [];
  const result = await publishPrArtifacts(
    fixture(t, ["first", "second"]),
    async (url) => {
      urls.push(String(url));
      return urls.length < 3 ? throttled("17") : Response.json({ number: urls.length }, { status: 201 });
    },
    sleep,
  );
  assert.deepEqual(delays, [17_000, 17_000]);
  assert.deepEqual(urls, [
    ...Array(3).fill(`${prApi}/artifacts/FlowDelta%20first.html`),
    `${prApi}/artifacts/FlowDelta%20second.html`,
  ]);
  assert.deepEqual(result, { "first.html": `${artifactPage}/3`, "second.html": `${artifactPage}/4` });
  assert.deepEqual(messages(warn), Array(2).fill("GitHub throttled PR artifact writes; retrying first.html in 17s"));
});

for (const stems of [["first", "second", "third"], ["only"]]) {
  test(`gives up after 3 retries of one artifact (${stems.length} stems)`, async (t) => {
    const warn = t.mock.method(console, "error", () => {});
    const { delays, sleep } = fakeSleep();
    const exitCode = process.exitCode;
    let calls = 0;
    const result = await publishPrArtifacts(
      fixture(t, stems),
      async () => {
        calls += 1;
        return throttled("1", 429, "slow down");
      },
      sleep,
    );
    assert.equal(calls, 4);
    assert.deepEqual(delays, [1_000, 1_000, 1_000]);
    assert.deepEqual(result, {});
    assert.equal(process.exitCode, exitCode);
    assert.equal(warn.mock.callCount(), 4);
    const note = stems.length > 1 ? "; stopped publishing, 2 more not attempted" : "";
    assert.equal(messages(warn)[3], `Could not publish GitHub PR artifact ${stems[0]}.html: HTTP 429 slow down${note}`);
  });
}

test("shares the wait budget across artifacts and keeps earlier links", async (t) => {
  const warn = t.mock.method(console, "error", () => {});
  const { delays, sleep } = fakeSleep();
  let calls = 0;
  const result = await publishPrArtifacts(
    fixture(t, ["first", "second", "third", "fourth"]),
    async () => {
      calls += 1;
      return calls % 2 === 1 ? throttled("60") : Response.json({ number: calls });
    },
    sleep,
  );
  assert.equal(calls, 5);
  assert.deepEqual(delays, [60_000, 60_000]);
  assert.deepEqual(result, { "first.html": `${artifactPage}/2`, "second.html": `${artifactPage}/4` });
  assert.match(messages(warn)[2], /third\.html: HTTP 429 .*; stopped publishing, 1 more not attempted$/);
});

for (const [label, response, expected] of [
  ["no Retry-After", () => throttled(), 60_000],
  ["an unparseable Retry-After", () => throttled("soon"), 60_000],
  ["a fractional Retry-After", () => throttled("1.5"), 60_000],
  ["a negative Retry-After", () => throttled("-1"), 60_000],
  [
    "the impossible Retry-After date Mon, 30 Feb 2026 12:00:00 GMT",
    () => throttled("Mon, 30 Feb 2026 12:00:00 GMT"),
    60_000,
  ],
  [
    "the impossible Retry-After date Monday, 30-Feb-26 12:00:00 GMT",
    () => throttled("Monday, 30-Feb-26 12:00:00 GMT"),
    60_000,
  ],
  ["the impossible Retry-After date Mon Feb 30 12:00:00 2026", () => throttled("Mon Feb 30 12:00:00 2026"), 60_000],
  [
    "the impossible Retry-After date Thu, 24 Dec 2026 24:00:00 GMT",
    () => throttled("Thu, 24 Dec 2026 24:00:00 GMT"),
    60_000,
  ],
  ["a Retry-After over the cap", () => throttled("600"), 60_000],
  ["a far future Retry-After date", () => throttled(new Date(Date.now() + 600_000).toUTCString()), 60_000],
  ["Retry-After: 0", () => throttled("0"), 1_000],
  ["a past Retry-After date", () => throttled(new Date(Date.now() - 60_000).toUTCString()), 1_000],
  ["a 403 with Retry-After", () => throttled("5", 403, "Forbidden"), 5_000],
  [
    "a 403 secondary rate limit without Retry-After",
    () => throttled(undefined, 403, '{"message":"You have exceeded a secondary rate limit."}'),
    60_000,
  ],
] as const) {
  test(`waits ${expected}ms and retries after ${label}`, async (t) => {
    t.mock.method(console, "error", () => {});
    const { delays, sleep } = fakeSleep();
    let calls = 0;
    const result = await publishPrArtifacts(
      fixture(t, ["first"]),
      async () => {
        calls += 1;
        return calls === 1 ? response() : Response.json({ number: 1 });
      },
      sleep,
    );
    assert.deepEqual(delays, [expected]);
    assert.deepEqual(result, { "first.html": `${artifactPage}/1` });
  });
}

for (const date of ["Thu, 24 Dec 2026 12:00:30 GMT", "Thursday, 24-Dec-26 12:00:30 GMT", "Thu Dec 24 12:00:30 2026"]) {
  test(`waits until the future Retry-After date ${date}`, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T12:00:00Z") });
    const { delays, sleep } = fakeSleep();
    let calls = 0;
    await publishPrArtifacts(
      fixture(t, ["first"]),
      async () => {
        calls += 1;
        return calls === 1 ? throttled(date) : Response.json({ number: 1 });
      },
      sleep,
    );
    assert.deepEqual(delays, [30_000]);
  });
}

// `Date.parse` reads these seconds as `12:00:00`, which would retry after 1s. The clock is pinned to that instant.
for (const date of ["Thu, 24 Dec 2026 12:00:99 GMT", "Thursday, 24-Dec-26 12:00:99 GMT", "Thu Dec 24 12:00:99 2026"]) {
  test(`waits 60000ms after the Retry-After date with impossible seconds ${date}`, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T12:00:00Z") });
    const { delays, sleep } = fakeSleep();
    let calls = 0;
    await publishPrArtifacts(
      fixture(t, ["first"]),
      async () => {
        calls += 1;
        return calls === 1 ? throttled(date) : Response.json({ number: 1 });
      },
      sleep,
    );
    assert.deepEqual(delays, [60_000]);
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
