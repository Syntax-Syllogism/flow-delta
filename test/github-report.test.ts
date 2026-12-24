import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { artifactUrl, main, upsertComment } from "../src/ci/github-report.ts";
import { main as flexiMain, upsertComment as upsertFlexiComment } from "../src/ci/flexipage-github-report.ts";

test("artifactUrl builds the run-artifacts page URL", () => {
  const url = artifactUrl({
    serverUrl: "https://github.com/",
    owner: "acme",
    repo: "flow-lens",
    runId: "123",
  });

  assert.equal(url, "https://github.com/acme/flow-lens/actions/runs/123");
});

for (const [product, upsert] of [
  ["FlowDelta", upsertComment],
  ["FlexiPageDelta", upsertFlexiComment],
] as const) {
  test(`${product} upsertComment PATCHes an existing sticky comment when present on page two`, async () => {
    const requests: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const fetchImpl = async (input: string | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      requests.push({
        url: String(input),
        method: init.method ?? "GET",
        headers,
        body: typeof init.body === "string" ? init.body : undefined,
      });

      if (String(input).endsWith("page=1")) {
        return jsonResponse(Array.from({ length: 100 }, (_, id) => ({ id, body: "noise" })));
      }
      if (String(input).endsWith("page=2")) {
        return jsonResponse([{ id: 7, body: `<!-- ${product}:report -->\nold` }]);
      }
      return jsonResponse({ id: 7 });
    };

    await upsert(
      {
        apiUrl: "https://api.github.com",
        owner: "acme",
        repo: "flow-lens",
        prNumber: "2",
        serverUrl: "https://github.com",
        runId: "3",
        token: "secret",
      },
      "new body",
      fetchImpl as typeof fetch,
    );

    assert.deepEqual(
      requests.map((request) => ({
        url: request.url,
        method: request.method,
        auth: request.headers.get("Authorization"),
      })),
      [
        {
          url: "https://api.github.com/repos/acme/flow-lens/issues/2/comments?per_page=100&page=1",
          method: "GET",
          auth: "Bearer secret",
        },
        {
          url: "https://api.github.com/repos/acme/flow-lens/issues/2/comments?per_page=100&page=2",
          method: "GET",
          auth: "Bearer secret",
        },
        {
          url: "https://api.github.com/repos/acme/flow-lens/issues/comments/7",
          method: "PATCH",
          auth: "Bearer secret",
        },
      ],
    );
    assert.equal(JSON.parse(requests[2].body ?? "{}").body, "new body");
    assert.ok(!requests.some((request) => request.url.endsWith("/user")));
  });

  test(`${product} upsertComment POSTs a new sticky comment when none exists`, async () => {
    const requests: Array<{ url: string; method: string }> = [];
    const fetchImpl = async (input: string | URL, init: RequestInit = {}) => {
      requests.push({
        url: String(input),
        method: init.method ?? "GET",
      });

      if (String(input).includes("/issues/2/comments?")) {
        return jsonResponse([{ id: 7, body: "noise" }]);
      }
      return jsonResponse({ id: 8 });
    };

    await upsert(
      {
        apiUrl: "https://api.github.com",
        owner: "acme",
        repo: "flow-lens",
        prNumber: "2",
        serverUrl: "https://github.com",
        runId: "3",
        token: "secret",
      },
      "new body",
      fetchImpl as typeof fetch,
    );

    assert.deepEqual(requests, [
      { url: "https://api.github.com/repos/acme/flow-lens/issues/2/comments?per_page=100&page=1", method: "GET" },
      { url: "https://api.github.com/repos/acme/flow-lens/issues/2/comments", method: "POST" },
    ]);
  });
}

test("sample GitHub workflow grants pull-requests write and uploads the artifact", () => {
  const config = readFileSync(join(process.cwd(), "examples", "github-actions.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(config, /on: pull_request/);
  assert.match(config, /pull-requests: write/);
  assert.match(config, /actions\/upload-artifact@v4/);
  assert.match(config, /flow-delta-github --in flow-delta-out/);
});

test("sample GitHub workflow pins a package version that ships every binary it calls", () => {
  const config = readFileSync(join(process.cwd(), "examples", "github-actions.yml"), "utf8");
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
    version: string;
    bin: Record<string, string>;
  };
  const minor = pkg.version.split(".").slice(0, 2).join(".");
  assert.equal(/@syntax-syllogism\/flow-delta@\^(\d+\.\d+)\b/.exec(config)?.[1], minor);
  for (const bin of config.matchAll(/node_modules\/\.bin\/([\w-]+)/g)) {
    assert.ok(bin[1] in pkg.bin, `workflow calls ${bin[1]}, which package.json does not ship`);
  }
});

test("main() resolves the PR number and head SHA from GITHUB_EVENT_PATH and publishes before commenting", async () => {
  const inputDir = writeFixtureDir({
    "flow.diff.json": diffFixture({ addedNodes: 1 }),
  });
  writeFileSync(join(inputDir, "flow.html"), "<h1>Flow</h1>");
  const eventPath = writeEventFile({ pull_request: { number: 42, head: { sha: "event-head" } } });
  const requests: Array<{ url: string; method: string }> = [];

  await withEnv(
    {
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: "acme/flow-lens",
      GITHUB_RUN_ID: "9",
      GITHUB_TOKEN: "secret",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_API_URL: "https://api.github.com",
      GITHUB_SHA: "merge-sha",
    },
    () =>
      withFetch(
        async (input, init = {}) => {
          requests.push({ url: String(input), method: init.method ?? "GET" });
          if (init.method === "PUT") {
            assert.deepEqual(JSON.parse(String(init.body)), {
              type: "embedded_html",
              body: "<h1>Flow</h1>",
              commit_oid: "event-head",
            });
            return jsonResponse({ number: 1 }, 201);
          }
          if (String(input).includes("/comments?")) {
            return jsonResponse([]);
          }
          const { body } = JSON.parse(String(init.body));
          assert.match(body, /\[View\]\(https:\/\/github.com\/acme\/flow-lens\/pull\/42\/artifacts\/1\)/);
          assert.match(body, /Commit: `merge-s`/);
          return jsonResponse({ id: 1 });
        },
        () => runMain(["--in", inputDir]),
      ),
  );

  assert.deepEqual(requests, [
    { url: "https://api.github.com/repos/acme/flow-lens/pulls/42/artifacts/FlowDelta%20flow.html", method: "PUT" },
    { url: "https://api.github.com/repos/acme/flow-lens/issues/42/comments?per_page=100&page=1", method: "GET" },
    { url: "https://api.github.com/repos/acme/flow-lens/issues/42/comments", method: "POST" },
  ]);
});

for (const eventNumber of [undefined, 42]) {
  test(`main() looks up the head for --pr when the event number is ${eventNumber}`, async () => {
    const inputDir = writeFixtureDir({
      "flow.diff.json": diffFixture({ addedNodes: 1 }),
    });
    writeFileSync(join(inputDir, "flow.html"), "<h1>Flow</h1>");
    const requests: Array<{ url: string }> = [];

    await withEnv(
      {
        GITHUB_EVENT_PATH:
          eventNumber === undefined
            ? undefined
            : writeEventFile({ pull_request: { number: eventNumber, head: { sha: "other-head" } } }),
        GITHUB_REPOSITORY: "acme/flow-lens",
        GITHUB_RUN_ID: "9",
        GITHUB_TOKEN: "secret",
      },
      () =>
        withFetch(
          async (input, init) => {
            requests.push({ url: String(input) });
            if (String(input).endsWith("/pulls/7")) {
              return jsonResponse({ head: { sha: "target-head" } });
            }
            if (init?.method === "PUT") {
              assert.equal(JSON.parse(String(init.body)).commit_oid, "target-head");
              return jsonResponse({ number: 1 });
            }
            if (String(input).includes("/comments?")) {
              return jsonResponse([]);
            }
            return jsonResponse({ id: 1 });
          },
          () => runMain(["--in", inputDir, "--pr", "7"]),
        ),
    );

    assert.ok(requests.some((request) => request.url.includes("/issues/7/comments")));
    assert.match(requests[0].url, /\/pulls\/7$/);
    assert.match(requests[1].url, /\/pulls\/7\/artifacts\//);
  });
}

test("main() no-ops when no PR number can be resolved", async () => {
  const inputDir = writeFixtureDir({
    "flow.diff.json": diffFixture({ addedNodes: 1 }),
  });
  let fetchCalls = 0;

  await withEnv(
    {
      GITHUB_EVENT_PATH: undefined,
      GITHUB_REPOSITORY: "acme/flow-lens",
      GITHUB_RUN_ID: "9",
      GITHUB_TOKEN: "secret",
    },
    () =>
      withFetch(
        async () => {
          fetchCalls += 1;
          return jsonResponse({});
        },
        () => runMain(["--in", inputDir]),
      ),
  );

  assert.equal(fetchCalls, 0);
});

for (const [product, run] of [
  ["FlowDelta", main],
  ["FlexiPageDelta", flexiMain],
] as const) {
  test(`${product} clears a reverted GitHub report and skips creation for an empty report`, async () => {
    const inputDir = writeFixtureDir(
      product === "FlowDelta"
        ? { "flow.diff.json": diffFixture({}) }
        : {
            "page.diff.json": {
              pageName: "Unchanged Page",
              summary: {
                addedComponents: 0,
                removedComponents: 0,
                modifiedComponents: 0,
                addedRegions: 0,
                removedRegions: 0,
                modifiedRegions: 0,
                changedPageAttributes: 0,
              },
            },
          },
    );
    for (const existing of [false, true]) {
      const requests: { method: string; url: string; body?: string }[] = [];
      await withFetch(
        async (input, init) => {
          requests.push({ method: init?.method ?? "GET", url: String(input), body: init?.body as string });
          if (init?.method) return jsonResponse({ id: 7 });
          return jsonResponse(existing ? [{ id: 7, body: `<!-- ${product}:report -->` }] : []);
        },
        () =>
          run([
            "--in",
            inputDir,
            "--pr",
            "42",
            "--repo",
            "acme/flow-lens",
            "--run-id",
            "9",
            "--token",
            "secret",
            "--commit-sha",
            "123456789",
          ]),
      );
      assert.deepEqual(
        requests.map(({ method }) => method),
        existing ? ["GET", "PATCH"] : ["GET"],
      );
      if (existing) {
        assert.match(requests[1].url, /issues\/comments\/7$/);
        const { body } = JSON.parse(requests[1].body!);
        assert.match(body, /_No (Flow|FlexiPage) changes/);
        assert.match(body, /1234567/);
      }
    }
  });
}

test("main() posts a comment for an attribute-only diff (no node/edge changes)", async () => {
  const inputDir = writeFixtureDir({
    "flow.diff.json": diffFixture({ changedFlowAttributes: 1 }, [{ path: "status", before: "Active", after: "Draft" }]),
  });
  const eventPath = writeEventFile({ pull_request: { number: 42, head: { sha: "event-head" } } });
  const requests: Array<{ url: string; method: string; body?: string }> = [];

  await withEnv(
    {
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: "acme/flow-lens",
      GITHUB_RUN_ID: "9",
      GITHUB_TOKEN: "secret",
    },
    () =>
      withFetch(
        async (input, init = {}) => {
          requests.push({
            url: String(input),
            method: init.method ?? "GET",
            body: typeof init.body === "string" ? init.body : undefined,
          });
          if (String(input).includes("/comments?")) {
            return jsonResponse([]);
          }
          return jsonResponse({ id: 1 });
        },
        () => runMain(["--in", inputDir]),
      ),
  );

  const posted = requests.find((request) => request.method === "POST");
  assert.ok(posted);
  assert.match(JSON.parse(posted?.body ?? "{}").body, /\+0 \/ −0 \/ ~1 \| \+0 \/ −0 \/ ~0 \| \[View\]/);
});

test("main() posts and preserves a GitHub comment for a resource-only diff", async () => {
  const inputDir = writeFixtureDir({
    "resource.diff.json": diffFixture({ addedResources: 1, removedResources: 2, modifiedResources: 3 }),
  });
  const eventPath = writeEventFile({ pull_request: { number: 42, head: { sha: "event-head" } } });
  for (const existing of [false, true]) {
    const requests: Array<{ url: string; method: string; body?: string }> = [];
    await withEnv(
      {
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_REPOSITORY: "acme/flow-lens",
        GITHUB_RUN_ID: "9",
        GITHUB_TOKEN: "secret",
      },
      () =>
        withFetch(
          async (input, init = {}) => {
            requests.push({
              url: String(input),
              method: init.method ?? "GET",
              body: typeof init.body === "string" ? init.body : undefined,
            });
            if (String(input).includes("/comments?")) {
              return jsonResponse(existing ? [{ id: 7, body: "<!-- FlowDelta:report -->\nold" }] : []);
            }
            return jsonResponse({ id: 7 });
          },
          () => runMain(["--in", inputDir]),
        ),
    );
    const write = requests.find((request) => request.method === (existing ? "PATCH" : "POST"));
    assert.ok(write);
    const body = JSON.parse(write.body ?? "{}").body as string;
    assert.doesNotMatch(body, /No Flow changes/);
    assert.match(body, /\+0 \/ −0 \/ ~0 \| \+0 \/ −0 \| \+0 \/ −0 \/ ~0 \| \+1 \/ −2 \/ ~3 \| \[View\]/);
  }
});

for (const [product, run] of [
  ["FlowDelta", main],
  ["FlexiPageDelta", flexiMain],
] as const) {
  for (const [manifest, published] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const) {
    test(`${product} comment links (manifest: ${manifest}, published: ${published})`, async (t) => {
      const flow = product === "FlowDelta";
      const inputDir = writeFixtureDir({
        "same.diff.json": flow
          ? diffFixture({ addedNodes: 1 })
          : {
              pageName: "Test Page",
              summary: {
                addedComponents: 1,
                removedComponents: 0,
                modifiedComponents: 0,
                addedRegions: 0,
                removedRegions: 0,
                modifiedRegions: 0,
                changedPageAttributes: 0,
              },
            },
      });
      const hostUrl = "https://worker.example/same.html";
      const runUrl = "https://github.com/acme/flow-lens/actions/runs/9";
      const prUrl = "https://github.com/acme/flow-lens/pull/42/artifacts/3";
      const urlsPath = join(inputDir, "urls.json");
      writeFileSync(urlsPath, JSON.stringify(manifest ? { "same.html": hostUrl } : {}));
      writeFileSync(join(inputDir, "same.html"), "<h1>Diff</h1>");
      const eventPath = writeEventFile({ pull_request: { number: 42, head: { sha: "event-head" } } });
      const warn = t.mock.method(console, "error", () => {});
      let comment: string | undefined;
      const methods: string[] = [];
      await withEnv({ GITHUB_EVENT_PATH: eventPath }, () =>
        withFetch(
          async (url, init) => {
            methods.push(init?.method ?? "GET");
            if (init?.method === "PUT") {
              assert.ok(String(url).endsWith(`/artifacts/${product}%20same.html`));
              return published ? jsonResponse({ number: 3 }, 201) : jsonResponse({ message: "No access" }, 403);
            }
            if (init?.method === "POST") {
              comment = JSON.parse(String(init.body)).body;
              return jsonResponse({ id: 1 });
            }
            return jsonResponse([]);
          },
          () =>
            runMain(
              [
                "--in",
                inputDir,
                "--artifact-urls",
                urlsPath,
                "--repo",
                "acme/flow-lens",
                "--run-id",
                "9",
                "--token",
                "secret",
                "--server-url",
                "https://github.com",
                "--api-url",
                "https://api.github.com",
                "--commit-sha",
                "123456789",
              ],
              run,
            ),
        ),
      );

      const viewUrl = manifest ? hostUrl : published ? prUrl : runUrl;
      const links = `[View](${viewUrl})${manifest && published ? ` · [PR artifact](${prUrl})` : ""}`;
      const columns = flow
        ? "| Flow | Nodes (+/-/~) | Edges (+/-) | Flow Attributes (+/-/~) | Resources (+/-/~) | Diff |"
        : "| Page | Components (+/–/~) | Regions (+/–/~) | Page Attributes (+/-/~) | Diff |";
      const row = flow
        ? "| Test Flow | +1 / −0 / ~0 | +0 / −0 | +0 / −0 / ~0"
        : "| Test Page | +1 / −0 / ~0 | +0 / −0 / ~0";
      assert.deepEqual(methods, ["PUT", "GET", "POST"]);
      assert.equal(warn.mock.callCount(), published ? 0 : 1);
      assert.equal(
        comment,
        [
          `<!-- ${product}:report -->`,
          "",
          `## 🔍 ${product} — 1 ${flow ? "flow" : "page"} changed`,
          "",
          columns,
          flow ? "| --- | ---: | ---: | ---: | ---: | --- |" : "| --- | ---: | ---: | ---: | --- |",
          `${row} | +0 / −0 / ~0 | ${links} |`,
          "",
          "Commit: \`1234567\`",
          ...(published && !manifest
            ? ["", `Can't open a diff? [Download the renders from the workflow run](${runUrl}).`]
            : []),
        ].join("\n"),
      );
    });
  }
}

test("a rejected Flow artifact leaves the other links and the sticky comment intact", async (t) => {
  const inputDir = writeFixtureDir(
    Object.fromEntries(
      ["first", "second", "third"].map((stem) => [
        `${stem}.diff.json`,
        { ...diffFixture({ addedNodes: 1 }), flowName: stem },
      ]),
    ),
  );
  for (const stem of ["first", "second", "third"]) writeFileSync(join(inputDir, `${stem}.html`), stem);
  const eventPath = writeEventFile({ pull_request: { number: 42, head: { sha: "event-head" } } });
  const warn = t.mock.method(console, "error", () => {});
  let comment = "";
  await withEnv({ GITHUB_EVENT_PATH: eventPath }, () =>
    withFetch(
      async (url, init) => {
        if (init?.method === "PUT") {
          if (String(url).endsWith("second.html")) return jsonResponse({ message: "Too large" }, 422);
          return jsonResponse({ number: String(url).endsWith("first.html") ? 1 : 3 }, 201);
        }
        if (init?.method === "PATCH") {
          comment = JSON.parse(String(init.body)).body;
          return jsonResponse({ id: 1 });
        }
        return jsonResponse([{ id: 1, body: "<!-- FlowDelta:report -->" }]);
      },
      () =>
        runMain([
          "--in",
          inputDir,
          "--repo",
          "acme/flow-lens",
          "--run-id",
          "9",
          "--token",
          "secret",
          "--server-url",
          "https://github.com",
        ]),
    ),
  );
  assert.match(comment, /\| first \| .*\/pull\/42\/artifacts\/1\)/);
  assert.match(comment, /\| second \| .*\/actions\/runs\/9\)/);
  assert.match(comment, /\| third \| .*\/pull\/42\/artifacts\/3\)/);
  assert.match(comment, /Download the renders from the workflow run/);
  assert.equal(warn.mock.callCount(), 1);
});

function writeFixtureDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "flow-delta-github-out-"));
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(dir, name), JSON.stringify(contents), "utf8");
  }
  return dir;
}

function diffFixture(
  summaryOverrides: Partial<{
    addedNodes: number;
    removedNodes: number;
    modifiedNodes: number;
    addedEdges: number;
    removedEdges: number;
    changedFlowAttributes: number;
    addedResources: number;
    removedResources: number;
    modifiedResources: number;
  }>,
  flowChanges?: Array<{ path: string; before: unknown; after: unknown }>,
) {
  return {
    flowName: "Test Flow",
    summary: {
      addedNodes: 0,
      removedNodes: 0,
      modifiedNodes: 0,
      unchangedNodes: 0,
      addedEdges: 0,
      removedEdges: 0,
      changedFlowAttributes: 0,
      addedResources: 0,
      removedResources: 0,
      modifiedResources: 0,
      ...summaryOverrides,
    },
    ...(flowChanges ? { flowChanges } : {}),
    nodes: [],
    edges: [],
  };
}

function writeEventFile(event: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "flow-delta-github-event-"));
  const path = join(dir, "event.json");
  writeFileSync(path, JSON.stringify(event), "utf8");
  return path;
}

async function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(overrides)) {
    previous.set(key, process.env[key]);
  }
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function runMain(args: string[], run = main): Promise<void> {
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await run(args);
    assert.notEqual(process.exitCode, 1, "main() reported a reporter error");
  } finally {
    process.exitCode = previousExitCode;
  }
}

async function withFetch(
  mock: (input: string | URL, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = mock as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

test("Github reporters expose setup help before attempting to post a comment", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Setup help must not call the Github API");
  });
  await main(["agents", "install", "--help"]);
  await flexiMain(["agents", "install", "--help"]);
  assert.match(String(log.mock.calls[0].arguments[0]), /Usage: flow-delta-github agents install/);
  assert.match(String(log.mock.calls[1].arguments[0]), /Usage: flexipage-delta-github agents install/);
  assert.equal(fetch.mock.callCount(), 0);
});
