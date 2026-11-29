import { defineConfig } from "astro/config";
import { unified } from "@astrojs/markdown-remark";
import starlight from "@astrojs/starlight";
import starlightLinksValidator from "starlight-links-validator";
import { remarkRelativeMdLinks, starlightPreset } from "@syntax-syllogism/docs-theme";
import { fileURLToPath } from "node:url";

import { base, sidebar, site } from "./sidebar.mjs";

const DOCS_ROOT = fileURLToPath(new URL("../docs", import.meta.url));

export default defineConfig({
  site,
  base,
  outDir: "./dist",
  trailingSlash: "always",
  markdown: {
    processor: unified({
      remarkPlugins: [[remarkRelativeMdLinks, { base, docsRoot: DOCS_ROOT }]],
    }),
  },
  integrations: [
    starlight({
      ...starlightPreset({
        title: "FlowDelta",
        base,
        toolSlug: "flow-delta",
        publicRepo: "Syntax-Syllogism/flow-delta",
        accent: "blue",
        llmsTxt: {
          summary:
            "Visual and structured diffs of Salesforce Flow metadata (file, git, org, and as-built modes). CLI: `flow-delta` (npm `@syntax-syllogism/flow-delta`).",
          intro:
            "Agents can start with \"Using FlowDelta from an agent\" in the Using FlowDelta section.",
        },
      }),
      sidebar,
    }),
    starlightLinksValidator(),
  ],
});
