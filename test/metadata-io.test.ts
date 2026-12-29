import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { discoverGitMetadataFiles, discoverGitMetadataFilesAtRef } from "../src/io/discover-git-metadata.ts";
import { runGit, type GitRunner } from "../src/io/git.ts";
import { readMetadataFromGit } from "../src/io/read-metadata.ts";
import { git } from "./git-helpers.ts";

test("shared Git discovery unions refs, deduplicates, and sorts", () => {
  const calls: string[][] = [];
  const runner: GitRunner = (_repo, args) => {
    calls.push([...args]);
    return args.at(-1) === "from-ref"
      ? "force-app/main/deep/Z.xml\0force-app/main/deep/A.xml\0"
      : "force-app/main/deep/A.xml\0force-app/main/deep/B.xml\0";
  };

  const files = discoverGitMetadataFiles(
    {
      repo: "repo",
      fromRef: "from-ref",
      toRef: "to-ref",
      pattern: "force-app/**/*.xml",
      changedOnly: false,
    },
    runner,
  );

  assert.deepEqual(files, ["force-app/main/deep/A.xml", "force-app/main/deep/B.xml", "force-app/main/deep/Z.xml"]);
  assert.deepEqual(calls, [
    ["ls-tree", "-r", "--full-tree", "--name-only", "-z", "from-ref"],
    ["ls-tree", "-r", "--full-tree", "--name-only", "-z", "to-ref"],
  ]);
});

test("shared Git discovery preserves literal, star, double-star, and question-mark matching", () => {
  const runner: GitRunner = (_repo, args) => {
    assert.equal(args[0], "ls-tree");
    return ["flows/a.xml", "flows/ab.xml", "flows/nested/a.xml", "flows/nested/ab.xml"].join("\0");
  };

  assert.deepEqual(
    discoverGitMetadataFiles(
      { repo: "repo", fromRef: "ref", toRef: "ref", pattern: "flows/*.xml", changedOnly: false },
      runner,
    ),
    ["flows/a.xml", "flows/ab.xml"],
  );
  assert.deepEqual(
    discoverGitMetadataFiles(
      { repo: "repo", fromRef: "ref", toRef: "ref", pattern: "flows/**/*.xml", changedOnly: false },
      runner,
    ),
    ["flows/a.xml", "flows/ab.xml", "flows/nested/a.xml", "flows/nested/ab.xml"],
  );
  assert.deepEqual(discoverGitMetadataFilesAtRef("repo", "ref", "flows/**.xml", runner), [
    "flows/a.xml",
    "flows/ab.xml",
    "flows/nested/a.xml",
    "flows/nested/ab.xml",
  ]);
  assert.deepEqual(
    discoverGitMetadataFiles(
      { repo: "repo", fromRef: "ref", toRef: "ref", pattern: "flows/nested/?.xml", changedOnly: false },
      runner,
    ),
    ["flows/nested/a.xml"],
  );
  assert.deepEqual(
    discoverGitMetadataFiles(
      { repo: "repo", fromRef: "ref", toRef: "ref", pattern: "flows\\a.xml", changedOnly: false },
      runner,
    ),
    ["flows/a.xml"],
  );
});

test("shared Git discovery uses changed-only diff output", () => {
  const calls: string[][] = [];
  const runner: GitRunner = (_repo, args) => {
    calls.push([...args]);
    assert.equal(args[0], "diff");
    return "flows/added.flow-meta.xml\0flows/changed.flow-meta.xml\0";
  };

  const files = discoverGitMetadataFiles(
    {
      repo: "repo",
      fromRef: "old",
      toRef: "new",
      pattern: "flows/**/*.flow-meta.xml",
      changedOnly: true,
    },
    runner,
  );

  assert.deepEqual(files, ["flows/added.flow-meta.xml", "flows/changed.flow-meta.xml"]);
  assert.deepEqual(calls, [["diff", "--no-relative", "--no-renames", "--name-only", "-z", "old", "new", "--"]]);
});

test("shared Git discovery can match one ref without querying it twice", () => {
  const calls: string[][] = [];
  const files = discoverGitMetadataFilesAtRef("repo", "snapshot-ref", "flows/**/*.xml", (_repo, args) => {
    calls.push([...args]);
    return "flows/Z.xml\0flows/nested/A.xml\0flows/nested/A.xml\0";
  });

  assert.deepEqual(files, ["flows/Z.xml", "flows/nested/A.xml"]);
  assert.deepEqual(calls, [["ls-tree", "-r", "--full-tree", "--name-only", "-z", "snapshot-ref"]]);
});

test("shared metadata reader returns null for missing paths and propagates unrelated Git errors", () => {
  const missingRunner: GitRunner = (_repo, args) => {
    assert.ok(args.includes("ls-tree"), "a missing path must not be read");
    return "";
  };
  assert.equal(readMetadataFromGit("repo", "new", "flows/removed.flow-meta.xml", missingRunner), null);

  const unrelatedError = new Error("fatal: not a git repository");
  const unrelatedRunner: GitRunner = () => {
    throw unrelatedError;
  };
  assert.throws(() => readMetadataFromGit("repo", "new", "flows/file.flow-meta.xml", unrelatedRunner), unrelatedError);
});

test("Git reads large blobs and discovers both sides of a Unicode rename from a subdirectory", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "flow-delta-metadata-"));
  t.after(() => rmSync(repo, { force: true, recursive: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "FlowDelta Tests");
  const subdir = join(repo, "flows");
  mkdirSync(subdir);
  const oldPath = "flows/Échéance.flow-meta.xml";
  const newPath = "flows/移動.flow-meta.xml";
  const xml = "<Flow>" + "x".repeat(1024 * 1024) + "</Flow>";
  writeFileSync(join(repo, oldPath), xml);
  git("add", ".");
  git("commit", "-qm", "before");
  git("mv", oldPath, newPath);
  git("commit", "-qm", "after");

  const warnings = t.mock.method(console, "warn", () => {});
  const input = { repo: subdir, fromRef: "HEAD~", toRef: "HEAD", pattern: "flows/*.flow-meta.xml" };
  for (const changedOnly of [true, false]) {
    assert.deepEqual(discoverGitMetadataFiles({ ...input, changedOnly }), [oldPath, newPath]);
    assert.deepEqual(discoverGitMetadataFiles({ ...input, changedOnly, pattern: "typo/*" }), []);
  }
  assert.equal(warnings.mock.callCount(), 2);
  assert.match(warnings.mock.calls[0].arguments[0], /No metadata files matched typo/);
  assert.deepEqual(discoverGitMetadataFilesAtRef(subdir, "HEAD", input.pattern), [newPath]);
  assert.equal(readMetadataFromGit(subdir, "HEAD~", oldPath), xml);
  assert.equal(readMetadataFromGit(subdir, "HEAD", oldPath), null);
  assert.equal(readMetadataFromGit(subdir, "HEAD", newPath), xml);
});

test("shared metadata reader does not treat Git error wording as a missing path", () => {
  for (const stderr of ["fatal: pathspec did not match", "fatal: path 'a.xml' does not exist in 'HEAD'"]) {
    const error = Object.assign(new Error("git show failed"), { stderr });
    const runner: GitRunner = (_repo, args) => {
      if (args.includes("ls-tree")) return "a.xml\0";
      throw error;
    };
    assert.throws(() => readMetadataFromGit("repo", "HEAD", "a.xml", runner), error);
  }
});

test("shared metadata reader handles added and deleted files and rejects a bad ref", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "flow-delta-presence-"));
  t.after(() => rmSync(repo, { force: true, recursive: true }));
  git(repo, ["init", "-q"]);
  writeFileSync(join(repo, "deleted.xml"), "<Flow>deleted</Flow>");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "before"]);
  const before = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["rm", "-q", "deleted.xml"]);
  writeFileSync(join(repo, "added.xml"), "<Flow>added</Flow>");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "after"]);

  assert.equal(readMetadataFromGit(repo, before, "added.xml"), null);
  assert.equal(readMetadataFromGit(repo, "HEAD", "added.xml"), "<Flow>added</Flow>");
  assert.equal(readMetadataFromGit(repo, before, "deleted.xml"), "<Flow>deleted</Flow>");
  assert.equal(readMetadataFromGit(repo, "HEAD", "deleted.xml"), null);
  assert.throws(() => readMetadataFromGit(repo, "no-such-ref", "added.xml"), /Not a valid object name/);
});

// Windows filenames cannot contain a colon.
test(
  "shared metadata reader treats pathspec magic in a filename literally",
  { skip: process.platform === "win32" },
  (t) => {
    const repo = mkdtempSync(join(tmpdir(), "flow-delta-pathspec-"));
    t.after(() => rmSync(repo, { force: true, recursive: true }));
    git(repo, ["init", "-q"]);
    const names = [":c.xml", ":!b.xml", ":(top)e.xml"];
    for (const name of names) writeFileSync(join(repo, name), `<Flow>${name}</Flow>`);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-qm", "magic names"]);

    for (const name of names) {
      assert.equal(readMetadataFromGit(repo, "HEAD", name), `<Flow>${name}</Flow>`);
    }
  },
);

test("shared Git runner forces the C locale", () => {
  assert.equal(runGit(".", ["-c", "alias.print-locale=!echo $LC_ALL", "print-locale"]), "C\n");
});
