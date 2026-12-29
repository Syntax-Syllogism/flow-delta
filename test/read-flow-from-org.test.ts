import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { listFlowVersions, retrieveFlowVersions, runSfJson, SfCliError } from "../src/io/read-flow-from-org.ts";

const MISSING_CLI = "Salesforce CLI (`sf`) was not found on PATH. Install Salesforce CLI and try again.";
const MISSING_SFD = "sfd was not found on PATH. Install sfd or unset FLOW_DELTA_SF_CLI.";
const TIMEOUT =
  "The `sf` CLI timed out after two minutes. Check Salesforce authentication and network connectivity, then try again.";
const NOT_AUTHENTICATED = "Salesforce org is not authenticated in `sf`. Run `sf org login web` and try again.";
const REQUEST_FAILED =
  "The `sf` CLI could not complete the Salesforce request. Check the org alias and Salesforce CLI output.";
const OUTPUT_LIMIT = "The `sf` CLI exceeded the 64 MiB output limit.";
const SFD_OUTPUT_LIMIT = "The `sfd` CLI exceeded the 64 MiB output limit.";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function useFakeSf(t: TestContext, script: (recordPath: string) => string): { record: string; cwd: string } {
  const root = mkdtempSync(join(tmpdir(), "flow-delta-fake-sf-"));
  const bin = join(root, "bin");
  const cwd = join(root, "cwd");
  const record = join(root, "record.json");
  const scriptPath = join(bin, "fake-sf.mjs");
  mkdirSync(bin);
  mkdirSync(cwd);
  writeFileSync(scriptPath, `${script(record)}\n`);
  writeFileSync(join(bin, "sf"), `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} "$@"\n`);
  chmodSync(join(bin, "sf"), 0o755);
  writeFileSync(join(bin, "sf.cmd"), `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
  usePath(t, bin);
  return { record, cwd };
}

function useFakeSfd(t: TestContext, script: (recordPath: string) => string): { record: string; cwd: string } {
  const root = mkdtempSync(join(tmpdir(), "flow-delta-fake-sfd-"));
  const bin = join(root, "bin");
  const cwd = join(root, "cwd");
  const record = join(root, "record.json");
  const scriptPath = join(bin, "fake-sfd.mjs");
  mkdirSync(bin);
  mkdirSync(cwd);
  writeFileSync(scriptPath, `${script(record)}\n`);
  writeFileSync(
    join(bin, "sfd"),
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} sfd "$@"\n`,
  );
  writeFileSync(join(bin, "sfd.cmd"), `@echo off\r\n"${process.execPath}" "${scriptPath}" sfd.cmd %*\r\n`);
  chmodSync(join(bin, "sfd"), 0o755);
  chmodSync(join(bin, "sfd.cmd"), 0o755);
  usePath(t, bin);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { record, cwd };
}

function usePath(t: TestContext, path: string): void {
  const previous = process.env.PATH;
  process.env.PATH = path;
  t.after(() => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  });
}

function useEmptyPath(t: TestContext): void {
  const dir = mkdtempSync(join(tmpdir(), "flow-delta-empty-bin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  usePath(t, dir);
}

function assertSfCliError(action: () => unknown, message: string): void {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof SfCliError);
    assert.equal(error.name, "SfCliError");
    assert.equal(error.message, message);
    return true;
  });
}

test("default sf runner passes args and cwd to sf and returns its JSON result", (t) => {
  const { record, cwd } = useFakeSf(
    t,
    (recordPath) => `
      import { writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
      process.stdout.write(${JSON.stringify(JSON.stringify({ status: 0, result: { label: "Résumé" } }))});
    `,
  );

  const result = runSfJson(["data", "query", "--json", "flow-name"], cwd);

  assert.deepEqual(result, { label: "Résumé" });
  const observed = JSON.parse(readFileSync(record, "utf8")) as { args: string[]; cwd: string };
  assert.deepEqual(observed.args, ["data", "query", "--json", "flow-name"]);
  assert.equal(realpathSync(observed.cwd), realpathSync(cwd));
});

test("default sf runner reports a missing CLI when no sf executable exists", (t) => {
  useEmptyPath(t);

  assertSfCliError(() => runSfJson(["org", "list", "--json"]), MISSING_CLI);
});

for (const [name, stderr] of [
  ["Windows not recognized", "'sf' is not recognized as an internal or external command"],
  ["shell command not found", "sh: 1: sf: command not found"],
] as const) {
  test(`default sf runner maps ${name} output to a missing CLI error`, (t) => {
    useFakeSf(
      t,
      () => `
        process.stderr.write(${JSON.stringify(`${stderr}\n`)});
        process.exit(1);
      `,
    );

    assertSfCliError(() => runSfJson(["org", "list", "--json"]), MISSING_CLI);
  });
}

test("default sf runner maps output beyond the buffer limit to an output limit error", (t) => {
  useFakeSf(
    t,
    () => `
      const chunk = "x".repeat(1024 * 1024);
      for (let index = 0; index < 65; index++) process.stdout.write(chunk);
    `,
  );

  assertSfCliError(() => runSfJson(["org", "list", "--json"]), OUTPUT_LIMIT);
});

test("default sf runner maps a terminated CLI process to a timeout error", (t) => {
  useFakeSf(
    t,
    () => `
      process.kill(process.pid, "SIGTERM");
    `,
  );

  assertSfCliError(() => runSfJson(["org", "list", "--json"]), TIMEOUT);
});

test("default sf runner maps case-insensitive authorization output to an auth error", (t) => {
  useFakeSf(
    t,
    () => `
      process.stderr.write("Error: No AUTHORIZATION information found for org dev\\n");
      process.exit(1);
    `,
  );

  assertSfCliError(() => runSfJson(["org", "list", "--json"]), NOT_AUTHENTICATED);
});

test("default sf runner maps other failures to the generic request error", (t) => {
  useFakeSf(
    t,
    () => `
      process.stderr.write("unexpected cli failure\\n");
      process.exit(1);
    `,
  );

  assertSfCliError(() => runSfJson(["org", "list", "--json"]), REQUEST_FAILED);
});

test("default sfd runner passes args and cwd to sfd and returns its JSON result", (t) => {
  const xml = '<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><label>Résumé v2</label></Flow>';
  const { record } = useFakeSfd(
    t,
    (recordPath) => `
      import { realpathSync, writeFileSync } from "node:fs";
      const [wrapper, ...args] = process.argv.slice(2);
      writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
        wrapper,
        args,
        cwd: realpathSync(process.cwd()),
      }));
      const version = Number(args[2].split("-").at(-1));
      writeFileSync(
        "My_Flow.flow-meta.xml",
        '<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><label>Résumé v' + version + '</label></Flow>',
      );
      process.stdout.write(JSON.stringify({
        status: 0,
        result: { files: [{ fullName: "My_Flow", path: "My_Flow.flow-meta.xml" }] },
      }));
    `,
  );

  const retrieved = retrieveFlowVersions("dev", "My_Flow", [2], {}, undefined, { cli: "sfd" });
  t.after(retrieved.cleanup);

  assert.deepEqual(
    retrieved.versions.map(({ versionNumber, path }) => [
      versionNumber,
      relative(retrieved.workDir, path),
      readFileSync(path, "utf8"),
    ]),
    [[2, join("force-app", "main", "default", "flows", "My_Flow.flow-meta.xml"), xml]],
  );
  const observed = JSON.parse(readFileSync(record, "utf8")) as { wrapper: string; args: string[]; cwd: string };
  assert.equal(observed.wrapper, process.platform === "win32" ? "sfd.cmd" : "sfd");
  assert.deepEqual(observed.args, ["retrieve", "-m", "Flow:My_Flow-2", "--json", "-o", "dev"]);
  assert.equal(observed.cwd, join(realpathSync(retrieved.workDir), "v2"));
});

test("default sfd runner reports a missing CLI when no sfd executable exists", (t) => {
  useEmptyPath(t);

  assertSfCliError(() => listFlowVersions("dev", undefined, undefined, { cli: "sfd" }), MISSING_SFD);
});

test("default sfd runner maps output beyond the buffer limit to an output limit error", (t) => {
  useFakeSfd(
    t,
    () => `
      const chunk = "x".repeat(1024 * 1024);
      for (let index = 0; index < 65; index++) process.stdout.write(chunk);
    `,
  );

  assertSfCliError(() => listFlowVersions("dev", undefined, undefined, { cli: "sfd" }), SFD_OUTPUT_LIMIT);
});
