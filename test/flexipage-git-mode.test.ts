import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { diffPage } from "../src/flexipage/diff-page.ts";
import { parseFlexiPage } from "../src/flexipage/parse.ts";
import { main as flexiPageCliMain } from "../src/flexipage-cli.ts";
import { component, page, region } from "./flexipage-builders.ts";
import { git } from "./git-helpers.ts";

test("CLI git mode applies the default FlexiPage path pattern", async () => {
  const repo = mkdtempSync(join(tmpdir(), "flexipage-delta-git-"));
  const out = mkdtempSync(join(tmpdir(), "flexipage-delta-out-"));
  const relative = "force-app/main/default/flexipages/Contact.flexipage-meta.xml";
  const absolute = join(repo, relative);
  const oldXml = page(region("main", "Region", component("A")));
  const newXml = page(region("main", "Region", component("A") + component("B")));
  mkdirSync(join(repo, "force-app", "main", "default", "flexipages"), { recursive: true });
  writeFileSync(absolute, oldXml, "utf8");
  writeFileSync(join(repo, "force-app/main/default/flexipages/ignored.xml"), "not a FlexiPage", "utf8");
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "test"]);
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "old"]);
  const from = git(repo, ["rev-parse", "HEAD"]);
  writeFileSync(absolute, newXml, "utf8");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "new"]);
  const to = git(repo, ["rev-parse", "HEAD"]);
  await flexiPageCliMain(["--from", from, "--to", to, "--repo", repo, "--changed-only", "--out", out, "--json"]);
  const diffFile = readdirSync(out).find((file) => file.endsWith(".diff.json"));
  assert.ok(diffFile);
  assert.deepEqual(
    JSON.parse(readFileSync(join(out, diffFile!), "utf8")),
    diffPage(await parseFlexiPage(oldXml), await parseFlexiPage(newXml)),
  );
});
