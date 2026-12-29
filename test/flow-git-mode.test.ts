import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildModel } from "../src/model/build-model.ts";
import { diffModel } from "../src/diff/diff-model.ts";
import { main } from "../src/cli.ts";
import { SAMPLE_XML, parseXml } from "./flow-helpers.ts";
import { git } from "./git-helpers.ts";

test("CLI git mode writes diff.json that matches file-mode output", async () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-git-"));
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-out-"));
  const flowRelPath = "flows/sample.flow-meta.xml";
  const flowAbsPath = join(repoDir, flowRelPath);
  mkdirSync(dirname(flowAbsPath), { recursive: true });

  const oldXml = SAMPLE_XML;
  const newXml = SAMPLE_XML.replace("<booleanValue>true</booleanValue>", "<booleanValue>false</booleanValue>");
  writeFileSync(flowAbsPath, oldXml, "utf8");
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "test"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "old"]);
  const oldSha = git(repoDir, ["rev-parse", "HEAD"]);

  writeFileSync(flowAbsPath, newXml, "utf8");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "new"]);
  const newSha = git(repoDir, ["rev-parse", "HEAD"]);

  await main(["--from", oldSha, "--to", newSha, "--repo", repoDir, "--path", flowRelPath, "--out", outDir, "--json"]);

  const diffFiles = readdirSync(outDir).filter((name) => name.endsWith(".diff.json"));
  assert.equal(diffFiles.length, 1);
  const diffJson = JSON.parse(readFileSync(join(outDir, diffFiles[0]), "utf8"));
  const expected = diffModel(buildModel(await parseXml(oldXml)), buildModel(await parseXml(newXml)));
  assert.ok(diffJson.nodes.every((node: { summary?: string }) => node.summary));
  assert.deepEqual(diffJson, JSON.parse(JSON.stringify(expected)));
});

test("CLI as-built git mode writes a snapshot artifact at one ref", async () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-git-snapshot-"));
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-snapshot-out-"));
  const flowRelPath = "flows/snapshot.flow-meta.xml";
  const flowAbsPath = join(repoDir, flowRelPath);
  mkdirSync(dirname(flowAbsPath), { recursive: true });
  writeFileSync(flowAbsPath, SAMPLE_XML, "utf8");
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "test"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "snapshot"]);
  const ref = git(repoDir, ["rev-parse", "HEAD"]);

  await main(["--as-built", "--repo", repoDir, "--at", ref, "--path", flowRelPath, "--out", outDir, "--json"]);

  const outputs = readdirSync(outDir);
  const htmlFile = outputs.find((name) => name.endsWith(".html"));
  const diffFile = outputs.find((name) => name.endsWith(".diff.json"));
  assert.ok(htmlFile);
  assert.ok(diffFile);
  const html = readFileSync(join(outDir, htmlFile!), "utf8");
  const snapshot = JSON.parse(readFileSync(join(outDir, diffFile!), "utf8"));
  assert.equal(snapshot.mode, "snapshot");
  assert.equal(snapshot.snapshotMeta.source, `Git ${ref}: ${flowRelPath}`);
  assert.match(html, /aria-label="Flow snapshot"/);
  assert.doesNotMatch(html, /data-view-mode="all"/);
});

test("CLI git mode requires a Flow path before discovery", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-out-validation-"));
  const previousExitCode = process.exitCode;
  const errors: string[] = [];
  const originalConsoleError = console.error;
  process.exitCode = undefined;
  console.error = (message?: unknown) => errors.push(String(message));
  let observedExitCode: number | undefined;
  try {
    await main(["--from", "old", "--to", "new", "--repo", "repo", "--out", outDir]);
  } finally {
    observedExitCode = process.exitCode;
    console.error = originalConsoleError;
    process.exitCode = previousExitCode;
  }

  assert.deepEqual(errors, ["Git mode requires --from, --to, --repo, and --path"]);
  assert.equal(observedExitCode, 1);
});

test("CLI git mode with --changed-only skips untouched flows that match the glob", async () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-git-changed-"));
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-out-"));
  const changedRelPath = "flows/changed.flow-meta.xml";
  const untouchedRelPath = "flows/untouched.flow-meta.xml";
  const changedAbsPath = join(repoDir, changedRelPath);
  const untouchedAbsPath = join(repoDir, untouchedRelPath);
  mkdirSync(dirname(changedAbsPath), { recursive: true });

  writeFileSync(changedAbsPath, SAMPLE_XML, "utf8");
  writeFileSync(untouchedAbsPath, SAMPLE_XML, "utf8");
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "test"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "old"]);
  const oldSha = git(repoDir, ["rev-parse", "HEAD"]);

  writeFileSync(
    changedAbsPath,
    SAMPLE_XML.replace("<booleanValue>true</booleanValue>", "<booleanValue>false</booleanValue>"),
    "utf8",
  );
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "new"]);
  const newSha = git(repoDir, ["rev-parse", "HEAD"]);

  await main([
    "--from",
    oldSha,
    "--to",
    newSha,
    "--repo",
    repoDir,
    "--path",
    "flows/*.flow-meta.xml",
    "--changed-only",
    "--out",
    outDir,
    "--json",
  ]);

  const outputs = readdirSync(outDir).sort();
  assert.equal(outputs.length, 2);
  assert.ok(outputs.some((name) => name.endsWith(".html")));
  assert.ok(outputs.some((name) => name.endsWith(".diff.json")));

  const diffFile = outputs.find((name) => name.endsWith(".diff.json"));
  assert.ok(diffFile);
  const diffJson = JSON.parse(readFileSync(join(outDir, diffFile), "utf8"));
  assert.equal(diffJson.flowName, "TA | Case | InsertAuroraTag");
});

test("CLI git mode discovers deleted files from refs and preserves the old flow name", async () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-git-delete-"));
  const outDir = mkdtempSync(join(tmpdir(), "flow-delta-out-"));
  const flowRelPath = "flows/deleted.flow-meta.xml";
  const flowAbsPath = join(repoDir, flowRelPath);
  mkdirSync(dirname(flowAbsPath), { recursive: true });

  writeFileSync(flowAbsPath, SAMPLE_XML, "utf8");
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "test"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "old"]);
  const oldSha = git(repoDir, ["rev-parse", "HEAD"]);

  unlinkSync(flowAbsPath);
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "delete"]);
  const newSha = git(repoDir, ["rev-parse", "HEAD"]);

  assert.equal(readdirSync(repoDir).includes("flows"), true);
  await main([
    "--from",
    oldSha,
    "--to",
    newSha,
    "--repo",
    repoDir,
    "--path",
    "flows/*.flow-meta.xml",
    "--out",
    outDir,
    "--json",
  ]);

  const outputs = readdirSync(outDir);
  assert.equal(outputs.length, 2);
  const htmlFile = outputs.find((name) => name.endsWith(".html"));
  const diffFile = outputs.find((name) => name.endsWith(".diff.json"));
  assert.ok(htmlFile);
  assert.ok(diffFile);
  assert.ok(!htmlFile!.includes("_unknown_"));
  const diffJson = JSON.parse(readFileSync(join(outDir, diffFile!), "utf8"));
  assert.equal(diffJson.flowName, "TA | Case | InsertAuroraTag");
});
