// Every page under docs/ must be linked from the built sidebar, so a new page
// cannot ship unreachable. READMEs and evidence are not sidebar pages.
// Run after `npm run build`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const unlisted = [];

test("every docs page is in the sidebar", () => {
  const html = readFileSync(new URL("../dist/index.html", import.meta.url), "utf8");
  const start = html.indexOf('id="starlight__sidebar"');
  assert.notEqual(start, -1, "sidebar not found in dist/index.html");
  const sidebar = html.slice(start, html.indexOf("</nav>", start));
  const links = [...sidebar.matchAll(/href="([^"]+)"/g)].map((match) => match[1].replace(/\/$/, "").toLowerCase());

  const missing = readdirSync(new URL("../../docs", import.meta.url), { recursive: true })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.mdx?$/.test(file) && !/(^|\/)(evidence\/|README\.md$)/.test(file))
    .map((file) => file.replace(/\.mdx?$/, ""))
    .filter((page) => !unlisted.includes(page))
    .filter((page) => !links.some((link) => link.endsWith(`/docs/${page.replace(/(^|\/)index$/, "").toLowerCase()}`)));

  assert.deepEqual(missing, [], "add these to the sidebar, or to `unlisted` in this file");
});
