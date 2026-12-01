import { mkdirSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const browserAssets = Object.fromEntries(
  await Promise.all(
    ["flow.css", "flow.ts", "flexipage.css", "flexipage.ts", "shell.css", "shell-head.ts", "shell.ts"].map(
      async (name) => {
        const result = await build({
          absWorkingDir: join(repoRoot, "src/render/browser"),
          entryPoints: [name],
          bundle: true,
          format: "iife",
          target: "es2022",
          write: false,
          legalComments: "none",
        });
        return [name, result.outputFiles[0].text];
      },
    ),
  ),
);

await build({
  absWorkingDir: repoRoot,
  entryPoints: [
    join(repoRoot, "src/cli.ts"),
    join(repoRoot, "src/ci/gitlab-report.ts"),
    join(repoRoot, "src/ci/github-report.ts"),
    join(repoRoot, "src/flexipage-cli.ts"),
    join(repoRoot, "src/ci/flexipage-gitlab-report.ts"),
    join(repoRoot, "src/ci/flexipage-github-report.ts"),
  ],
  bundle: true,
  define: { __FLOW_DELTA_BROWSER_ASSETS__: JSON.stringify(browserAssets) },
  packages: "external",
  platform: "node",
  format: "esm",
  target: "node18",
  outdir: join(repoRoot, "dist"),
  entryNames: "[name]",
  banner: {
    js: "#!/usr/bin/env node",
  },
});

const distDir = join(repoRoot, "dist");
mkdirSync(distDir, { recursive: true });
chmodSync(join(distDir, "cli.js"), 0o755);
chmodSync(join(distDir, "gitlab-report.js"), 0o755);
chmodSync(join(distDir, "github-report.js"), 0o755);
chmodSync(join(distDir, "flexipage-cli.js"), 0o755);
chmodSync(join(distDir, "flexipage-gitlab-report.js"), 0o755);
chmodSync(join(distDir, "flexipage-github-report.js"), 0o755);
