import { salesforceProcessArgs } from "../src/io/read-flow-from-org.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import {
  listFlowVersions,
  orgCliPreference,
  retrieveFlowVersions,
  retrieveSingleFlowVersion,
  SfCliError,
  versionQuery,
  type SfdRunner,
} from "../src/io/read-flow-from-org.ts";

const flowName = "My_Flow";
const flowsDir = join("force-app", "main", "default", "flows");
const token = "00D000000000001!fake-access-token";
const queryResponse = JSON.stringify({
  status: 0,
  result: {
    done: true,
    totalSize: 2,
    records: [2, 1].map((VersionNumber) => ({
      Definition: { DeveloperName: flowName },
      VersionNumber,
      MasterLabel: `Flow ${VersionNumber}`,
      LastModifiedBy: { Name: "Ada Lovelace" },
    })),
  },
});

const unexpectedSf: SfdRunner = () => assert.fail("sf should not be called");

function flowXml(version: number): Buffer {
  return Buffer.from(
    `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><label>Résumé v${version}</label></Flow>\r\n`,
  );
}

function writeFlow(cwd: string, name: string, xml: Buffer | string): string {
  const path = join(cwd, flowsDir, `${name}.flow-meta.xml`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, xml);
  return path;
}

test("accepts the documented lowercase preferences and warns on other values", (t) => {
  const stderr = t.mock.method(console, "error", () => undefined);
  assert.equal(orgCliPreference({}), "auto");
  for (const cli of ["auto", "sf", "sfd"] as const) {
    assert.equal(orgCliPreference({ FLOW_DELTA_SF_CLI: cli }), cli);
  }
  assert.equal(stderr.mock.callCount(), 0);
  for (const invalid of ["SFD", "bogus", ""]) {
    assert.equal(orgCliPreference({ FLOW_DELTA_SF_CLI: invalid }), "auto");
  }
  assert.deepEqual(
    stderr.mock.calls.map(({ arguments: args }) => args),
    Array.from({ length: 3 }, () => ["FLOW_DELTA_SF_CLI must be auto, sf or sfd; using auto."]),
  );
});

test("sfd queries use the sf mapping, request all pages, and filter named flows", () => {
  const queries: string[][] = [];
  for (const name of [undefined, flowName]) {
    const expected = listFlowVersions("dev", name, () => queryResponse);
    const actual = listFlowVersions("dev", name, undefined, {
      cli: "auto",
      sf: unexpectedSf,
      sfd: (args) => {
        queries.push(args);
        return queryResponse;
      },
    });
    assert.deepEqual(actual, expected);
  }
  assert.deepEqual(
    queries,
    [undefined, flowName].map((name) => [
      "query",
      versionQuery(name),
      "--tooling",
      "--no-limit",
      "--sf-json",
      "-o",
      "dev",
    ]),
  );
});

test("sfd retrieves preserve sf paths and bytes for one or two versions", (t) => {
  for (const versions of [[2], [2, 1]]) {
    const sf = retrieveFlowVersions("dev", flowName, versions, {}, (_args, cwd) =>
      JSON.stringify({
        status: 0,
        result: {
          files: versions.map((version) => ({
            fullName: `${flowName}-${version}`,
            filePath: writeFlow(cwd!, version === 2 ? flowName : `${flowName}-${version}`, flowXml(version)),
          })),
        },
      }),
    );
    t.after(sf.cleanup);

    const calls: Array<{ args: string[]; cwd: string }> = [];
    const sfd: SfdRunner = (args, cwd) => {
      calls.push({ args, cwd: cwd! });
      assert.ok(existsSync(join(cwd!, "sfdx-project.json")));
      const version = Number(args[2].split("-").at(-1));
      const path = writeFlow(cwd!, flowName, flowXml(version));
      const file = version === 2 ? { path } : { filePath: relative(cwd!, path) };
      return JSON.stringify({ status: 0, result: { files: [{ fullName: flowName, ...file }] } });
    };
    const deps = { cli: "auto" as const, sf: unexpectedSf, sfd };
    const actual =
      versions.length === 1
        ? retrieveSingleFlowVersion("dev", flowName, 2, { keep: true }, undefined, deps)
        : retrieveFlowVersions("dev", flowName, versions, { keep: true }, undefined, deps);
    t.after(actual.cleanup);

    assert.deepEqual(
      calls,
      versions.map((version) => ({
        args: ["retrieve", "-m", `Flow:${flowName}-${version}`, "--json", "-o", "dev"],
        cwd: join(actual.workDir, `v${version}`),
      })),
    );
    assert.deepEqual(readdirSync(actual.workDir).sort(), ["force-app", "sfdx-project.json"]);
    assert.deepEqual(
      actual.versions.map(({ versionNumber, path }) => [
        versionNumber,
        relative(actual.workDir, path),
        readFileSync(path),
      ]),
      sf.versions.map(({ versionNumber, path }) => [versionNumber, relative(sf.workDir, path), readFileSync(path)]),
    );
  }
});

const queryFailures: Array<{ name: string; sfd: SfdRunner; message: RegExp }> = [
  {
    name: "missing binary",
    sfd: () => {
      throw Object.assign(new Error(), { code: "ENOENT" });
    },
    message: /was not found on PATH/,
  },
  {
    name: "timeout",
    sfd: () => {
      throw Object.assign(new Error(), { code: "ETIMEDOUT" });
    },
    message: /timed out after two minutes/,
  },
  {
    name: "daemon failure",
    sfd: () => {
      throw new Error(token);
    },
    message: /could not complete the Salesforce request/,
  },
  {
    name: "failed envelope",
    sfd: () => JSON.stringify({ status: 1, name: "NamedOrgNotFoundError", message: token }),
    message: /reported a failed request: NamedOrgNotFoundError/,
  },
  { name: "invalid JSON", sfd: () => `invalid JSON ${token}`, message: /unexpected response.*invalid JSON/ },
  { name: "malformed envelope", sfd: () => '{"records":[]}', message: /unexpected response/ },
  {
    name: "incomplete query",
    sfd: () => '{"status":0,"result":{"records":[],"done":false}}',
    message: /incomplete Flow versions/,
  },
];

for (const { name, sfd, message } of queryFailures) {
  test(`auto falls back and forced sfd reports ${name}`, (t) => {
    const stderr = t.mock.method(console, "error", () => undefined);
    const stdout = t.mock.method(console, "log", () => undefined);
    const expected = listFlowVersions("dev", flowName, () => queryResponse);
    let sfCalls = 0;
    const sf = () => {
      sfCalls++;
      return queryResponse;
    };
    assert.deepEqual(listFlowVersions("dev", flowName, undefined, { cli: "auto", sfd, sf }), expected);
    assert.equal(sfCalls, 1);
    assert.equal(stderr.mock.callCount(), 0);
    assert.equal(stdout.mock.callCount(), 0);
    assert.throws(
      () => listFlowVersions("dev", flowName, undefined, { cli: "sfd", sfd, sf }),
      (error) => {
        assert.ok(error instanceof SfCliError);
        assert.match(error.message, message);
        assert.ok(!error.message.includes(token));
        return true;
      },
    );
    assert.equal(sfCalls, 1);
  });
}

test("sf-only mode skips sfd for queries and retrieves", (t) => {
  const sfd = t.mock.fn(() => "");
  const deps = { cli: "sf" as const, sfd, sf: () => queryResponse };
  assert.equal(listFlowVersions("dev", flowName, undefined, deps).length, 2);
  const retrieved = retrieveSingleFlowVersion("dev", flowName, 2, {}, undefined, {
    ...deps,
    sf: () => JSON.stringify({ files: [{ filePath: join(flowsDir, `${flowName}.flow-meta.xml`) }] }),
  });
  t.after(retrieved.cleanup);
  assert.equal(sfd.mock.callCount(), 0);
});

test("debug fallback reports a safe reason and preserves the sf error", (t) => {
  const stderr = t.mock.method(console, "error", () => undefined);
  const stdout = t.mock.method(console, "log", () => undefined);
  const previous = process.env.FLOW_DELTA_DEBUG;
  process.env.FLOW_DELTA_DEBUG = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.FLOW_DELTA_DEBUG;
    else process.env.FLOW_DELTA_DEBUG = previous;
  });
  const sf = () => '{"status":1,"message":"not authenticated"}';
  const sfd = () => JSON.stringify({ status: 1, name: token, message: token });
  assert.throws(
    () => listFlowVersions("dev", flowName, undefined, { cli: "sf", sf, sfd }),
    (expected) => {
      assert.throws(() => listFlowVersions("dev", flowName, undefined, { cli: "auto", sf, sfd }), expected as Error);
      return true;
    },
  );
  assert.deepEqual(
    stderr.mock.calls.map(({ arguments: args }) => args),
    [["sfd failed (sfd reported a failed request); falling back to sf"]],
  );
  assert.equal(stdout.mock.callCount(), 0);
});

test("the sfd JSON runner never writes token-bearing JSON to output", (t) => {
  const stderr = t.mock.method(console, "error", () => undefined);
  const stdout = t.mock.method(console, "log", () => undefined);
  const sfd = () => JSON.stringify({ status: 0, result: { accessToken: token, records: [] } });
  assert.deepEqual(listFlowVersions("dev", undefined, undefined, { cli: "sfd", sf: unexpectedSf, sfd }), []);
  assert.equal(stderr.mock.callCount(), 0);
  assert.equal(stdout.mock.callCount(), 0);
});

test("forced sfd with keep preserves the temporary project after a retrieve failure", (t) => {
  let workDir = "";
  let partialPath = "";
  const sfd: SfdRunner = (_args, cwd) => {
    workDir = dirname(cwd!);
    t.after(() => rmSync(workDir, { recursive: true, force: true }));
    partialPath = writeFlow(cwd!, flowName, "<Other/>");
    return JSON.stringify({ status: 0, result: { files: [{ fullName: flowName, path: partialPath }] } });
  };
  const sf = t.mock.fn(unexpectedSf);

  assert.throws(
    () => retrieveSingleFlowVersion("dev", flowName, 2, { keep: true }, undefined, { cli: "sfd", sf, sfd }),
    { name: "SfCliError", message: /invalid Flow XML/ },
  );
  assert.equal(sf.mock.callCount(), 0);
  assert.ok(existsSync(join(workDir, "sfdx-project.json")));
  assert.equal(readFileSync(partialPath, "utf8"), "<Other/>");
});

for (const [name, xml] of [
  ["missing", undefined],
  ["wrong root", "<Other/>"],
  ["malformed", "<Flow><label></Flow>"],
  ["trailing text", "<Flow/>garbage"],
] as const) {
  test(`a ${name} second retrieve discards partial sfd files before retrying sf`, (t) => {
    let sfdWorkDir = "";
    let sfCalls = 0;
    const sfd: SfdRunner = (args, cwd) => {
      sfdWorkDir = dirname(cwd!);
      const contents = args[2].endsWith("-1") ? flowXml(1) : xml;
      const path =
        contents === undefined
          ? join(cwd!, flowsDir, `${flowName}.flow-meta.xml`)
          : writeFlow(cwd!, flowName, contents);
      return JSON.stringify({ status: 0, result: { files: [{ fullName: flowName, path }] } });
    };
    const sf: SfdRunner = (args, cwd) => {
      sfCalls++;
      assert.equal(existsSync(sfdWorkDir), false);
      assert.deepEqual(readdirSync(join(cwd!, "force-app")), []);
      assert.deepEqual(args.slice(5), ["-m", `Flow:${flowName}-1`, "-m", `Flow:${flowName}-2`, "--json"]);
      return JSON.stringify({
        files: [1, 2].map((version) => ({
          filePath: writeFlow(cwd!, version === 2 ? flowName : `${flowName}-${version}`, flowXml(version)),
        })),
      });
    };
    const retrieved = retrieveFlowVersions("dev", flowName, [1, 2], { keep: true }, undefined, {
      cli: "auto",
      sf,
      sfd,
    });
    t.after(retrieved.cleanup);
    assert.equal(sfCalls, 1);
    assert.deepEqual(
      retrieved.versions.map(({ path }) => readFileSync(path)),
      [flowXml(1), flowXml(2)],
    );
    assert.throws(() => retrieveFlowVersions("dev", flowName, [1, 2], {}, undefined, { cli: "sfd", sf, sfd }), {
      name: "SfCliError",
      message: /retrieved Flow file missing|invalid Flow XML/,
    });
    assert.equal(existsSync(sfdWorkDir), false);
    assert.equal(sfCalls, 1);
  });
}

test("both Windows wrappers reject cmd.exe syntax and quote a query with spaces", () => {
  assert.deepEqual(salesforceProcessArgs(["query", "SELECT Id FROM Flow", "user@example.com"], "win32"), [
    "query",
    '"SELECT Id FROM Flow"',
    "user@example.com",
  ]);
  for (const value of ["dev&other", "dev|other", "dev^other", "dev%var%", "dev!var!", 'dev"other', "dev\nother"]) {
    assert.throws(() => salesforceProcessArgs([value], "win32"), /unsupported by the Windows command shell/);
  }
});

test("automatic mode validates an org alias before either runner can spawn", () => {
  assert.throws(
    () =>
      listFlowVersions("dev&other", undefined, undefined, {
        cli: "auto",
        sfd: () => assert.fail("unsafe org reached sfd"),
        sf: () => assert.fail("unsafe org reached sf"),
      }),
    /Supply a Salesforce org alias/,
  );
});

test("automatic fallback applies Windows argument validation to the sf request", () => {
  let checkedFallback = false;
  assert.throws(
    () =>
      retrieveFlowVersions("dev", "Unsafe&Flow", [1], {}, undefined, {
        cli: "auto",
        sfd: () => assert.fail("sfd must reject an invalid Flow developer name"),
        sf: (args) => {
          checkedFallback = true;
          salesforceProcessArgs(args, "win32");
          return assert.fail("unsafe arguments reached the Windows sf process");
        },
      }),
    /unsupported by the Windows command shell/,
  );
  assert.equal(checkedFallback, true);
});
