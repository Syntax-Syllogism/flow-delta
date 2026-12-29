import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { artifactUrl, main, upsertComment } from "../src/ci/gitlab-report.ts";
import { main as flexiMain, upsertComment as upsertFlexiComment } from "../src/ci/flexipage-gitlab-report.ts";

test("artifactUrl builds the GitLab artifact browse URL", () => {
  const url = artifactUrl(
    {
      projectUrl: "https://gitlab.example.com/group/project/",
      jobId: "123",
    },
    "flow-delta-out",
    "TA_Case_InsertAuroraTag",
  );

  assert.equal(
    url,
    "https://gitlab.example.com/group/project/-/jobs/123/artifacts/file/flow-delta-out/TA_Case_InsertAuroraTag.html",
  );
});

for (const [product, upsert] of [
  ["FlowDelta", upsertComment],
  ["FlexiPageDelta", upsertFlexiComment],
] as const) {
  test(`${product} bounds every GitLab note request with a 30 second timeout`, async (t) => {
    const timeout = t.mock.method(AbortSignal, "timeout");
    const signals: Array<AbortSignal | null | undefined> = [];
    const fetchImpl = async (input: string | URL, init: RequestInit = {}) => {
      signals.push(init.signal);
      const body = String(input).includes("/notes?") ? [] : { id: 42 };
      return new Response(JSON.stringify(body));
    };

    await upsert(
      {
        apiUrl: "https://gitlab.example.com/api/v4",
        projectId: "1",
        mergeRequestIid: "2",
        projectUrl: "https://gitlab.example.com/group/project",
        jobId: "3",
        token: "secret",
        marker: `<!-- ${product}:report -->`,
      },
      "new body",
      fetchImpl as typeof fetch,
    );

    // The /user lookup, the note listing, and the write.
    assert.equal(signals.length, 3);
    assert.ok(signals.every((signal) => signal instanceof AbortSignal));
    assert.deepEqual(
      timeout.mock.calls.map((call) => call.arguments[0]),
      [30_000, 30_000, 30_000],
    );
  });
}

for (const [product, upsert, run] of [
  ["FlowDelta", upsertComment, main],
  ["FlexiPageDelta", upsertFlexiComment, flexiMain],
] as const) {
  test(`${product} upsertComment updates an existing sticky note when present on page two`, async () => {
    const requests: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const fetchImpl = async (input: string | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      requests.push({
        url: String(input),
        method: init.method ?? "GET",
        headers,
        body: typeof init.body === "string" ? init.body : undefined,
      });

      if (String(input).endsWith("/user")) {
        return jsonResponse({ id: 42 });
      }
      if (String(input).endsWith("page=1")) {
        return jsonResponse(Array.from({ length: 100 }, (_, id) => ({ id, body: "noise" })));
      }
      if (String(input).endsWith("page=2")) {
        return jsonResponse([{ id: 7, body: `<!-- ${product}:report -->\nold`, author: { id: 42 } }]);
      }
      return jsonResponse({ id: 7 });
    };

    await upsert(
      {
        apiUrl: "https://gitlab.example.com/api/v4",
        projectId: "1",
        mergeRequestIid: "2",
        projectUrl: "https://gitlab.example.com/group/project",
        jobId: "3",
        token: "secret",
      },
      "new body",
      fetchImpl as typeof fetch,
    );

    assert.deepEqual(
      requests.map((request) => ({
        url: request.url,
        method: request.method,
        token: request.headers.get("PRIVATE-TOKEN"),
      })),
      [
        { url: "https://gitlab.example.com/api/v4/user", method: "GET", token: "secret" },
        {
          url: "https://gitlab.example.com/api/v4/projects/1/merge_requests/2/notes?per_page=100&page=1",
          method: "GET",
          token: "secret",
        },
        {
          url: "https://gitlab.example.com/api/v4/projects/1/merge_requests/2/notes?per_page=100&page=2",
          method: "GET",
          token: "secret",
        },
        {
          url: "https://gitlab.example.com/api/v4/projects/1/merge_requests/2/notes/7",
          method: "PUT",
          token: "secret",
        },
      ],
    );
    assert.equal(JSON.parse(requests[3].body ?? "{}").body, "new body");
  });

  test(`${product} upsertComment creates a sticky note when none exists`, async () => {
    const requests: Array<{ url: string; method: string }> = [];
    const fetchImpl = async (input: string | URL, init: RequestInit = {}) => {
      requests.push({
        url: String(input),
        method: init.method ?? "GET",
      });

      if (String(input).endsWith("/user")) {
        return jsonResponse({ id: 42 });
      }
      if (String(input).includes("/notes?")) {
        return jsonResponse([{ id: 7, body: "noise", author: { id: 42 } }]);
      }
      return jsonResponse({ id: 8 });
    };

    await upsert(
      {
        apiUrl: "https://gitlab.example.com/api/v4",
        projectId: "1",
        mergeRequestIid: "2",
        projectUrl: "https://gitlab.example.com/group/project",
        jobId: "3",
        token: "secret",
      },
      "new body",
      fetchImpl as typeof fetch,
    );

    assert.deepEqual(requests, [
      { url: "https://gitlab.example.com/api/v4/user", method: "GET" },
      { url: "https://gitlab.example.com/api/v4/projects/1/merge_requests/2/notes?per_page=100&page=1", method: "GET" },
      { url: "https://gitlab.example.com/api/v4/projects/1/merge_requests/2/notes", method: "POST" },
    ]);
  });

  test(`${product} clears a reverted GitLab report and skips creation for an empty report`, async (t) => {
    const inputDir = mkdtempSync(join(tmpdir(), "flow-delta-gitlab-out-"));
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
      rmSync(inputDir, { recursive: true, force: true });
    });
    for (const existing of [false, true]) {
      const writes: { method: string; url: string; body: string }[] = [];
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (init?.method) {
          writes.push({ method: init.method, url, body: JSON.parse(String(init.body)).body });
          return jsonResponse({ id: 7 });
        }
        if (url.endsWith("/user")) return jsonResponse({ id: 42 });
        return jsonResponse(existing ? [{ id: 7, body: `<!-- ${product}:report -->`, author: { id: 42 } }] : []);
      };
      await run([
        "--in",
        inputDir,
        "--api-url",
        "https://gitlab.example.com/api/v4",
        "--project-id",
        "1",
        "--mr-iid",
        "2",
        "--project-url",
        "https://gitlab.example.com/acme/project",
        "--job-id",
        "3",
        "--token",
        "secret",
        "--commit-sha",
        "123456789",
      ]);
      assert.equal(writes.length, existing ? 1 : 0);
      if (existing) {
        assert.equal(writes[0].method, "PUT");
        assert.match(writes[0].url, /notes\/7$/);
        assert.match(writes[0].body, /_No (Flow|FlexiPage) changes/);
        assert.match(writes[0].body, /1234567/);
      }
    }
  });
}

test("sample GitLab job preserves shell line continuations", () => {
  const config = readFileSync(join(process.cwd(), "examples", "gitlab-ci.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(config, /script:\n    - \|\n(?:      #.*\n)*      \.\/node_modules\/\.bin\/flow-delta \\\n/);
  assert.match(config, /    - \|\n      \.\/node_modules\/\.bin\/flexipage-delta \\\n/);
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

test("FlowDelta posts and preserves a GitLab note for a resource-only diff", async (t) => {
  const inputDir = mkdtempSync(join(tmpdir(), "flow-delta-gitlab-resource-"));
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    rmSync(inputDir, { recursive: true, force: true });
  });
  writeFileSync(
    join(inputDir, "resource.diff.json"),
    JSON.stringify({
      flowName: "Resource Flow",
      summary: {
        addedNodes: 0,
        removedNodes: 0,
        modifiedNodes: 0,
        addedEdges: 0,
        removedEdges: 0,
        changedFlowAttributes: 0,
        addedResources: 1,
        removedResources: 0,
        modifiedResources: 2,
      },
    }),
  );
  for (const existing of [false, true]) {
    const writes: { method: string; body: string }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (init?.method) {
        writes.push({ method: init.method, body: JSON.parse(String(init.body)).body });
        return jsonResponse({ id: 7 });
      }
      if (url.endsWith("/user")) return jsonResponse({ id: 42 });
      return jsonResponse(existing ? [{ id: 7, body: "<!-- FlowDelta:report -->\nold", author: { id: 42 } }] : []);
    };
    await main([
      "--in",
      inputDir,
      "--api-url",
      "https://gitlab.example.com/api/v4",
      "--project-id",
      "1",
      "--mr-iid",
      "2",
      "--project-url",
      "https://gitlab.example.com/acme/project",
      "--job-id",
      "3",
      "--token",
      "secret",
    ]);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, existing ? "PUT" : "POST");
    assert.doesNotMatch(writes[0].body, /No Flow changes/);
    assert.match(
      writes[0].body,
      /\| Flow \| Nodes \(\+\/-\/~\) \| Edges \(\+\/-\) \| Flow Attributes \(\+\/-\/~\) \| Resources \(\+\/-\/~\) \| Diff \|/,
    );
    assert.match(
      writes[0].body,
      /Resource Flow \| \+0 \/ −0 \/ ~0 \| \+0 \/ −0 \| \+0 \/ −0 \/ ~0 \| \+1 \/ −0 \/ ~2 \| \[View\]/,
    );
  }
});

test("Gitlab reporters expose setup help before attempting to post a comment", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Setup help must not call the Gitlab API");
  });
  await main(["agents", "install", "--help"]);
  await flexiMain(["agents", "install", "--help"]);
  assert.match(String(log.mock.calls[0].arguments[0]), /Usage: flow-delta-gitlab agents install/);
  assert.match(String(log.mock.calls[1].arguments[0]), /Usage: flexipage-delta-gitlab agents install/);
  assert.equal(fetch.mock.callCount(), 0);
});
