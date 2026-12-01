import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { BuildOptions } from "esbuild";

declare const __FLOW_DELTA_BROWSER_ASSETS__: Record<string, string>;

const sourceAssets = new Map<string, string>();

export function browserAsset(name: string): string {
  if (typeof __FLOW_DELTA_BROWSER_ASSETS__ !== "undefined") {
    const asset = __FLOW_DELTA_BROWSER_ASSETS__[name];
    if (asset === undefined) throw new Error(`Missing bundled browser asset ${name}`);
    return asset;
  }

  // Source execution (tests and local development) uses the same browser build as dist.
  const cached = sourceAssets.get(name);
  if (cached !== undefined) return cached;
  const require = createRequire(import.meta.url);
  const { buildSync } = require("esbuild") as typeof import("esbuild");
  const directory = fileURLToPath(new URL("./browser/", import.meta.url));
  const options: BuildOptions = {
    absWorkingDir: directory,
    entryPoints: [name],
    bundle: true,
    format: "iife",
    target: "es2022",
    write: false,
    legalComments: "none",
  };
  const asset = buildSync(options).outputFiles?.[0]?.text;
  if (asset === undefined) throw new Error(`Could not build browser asset ${name}`);
  sourceAssets.set(name, asset);
  return asset;
}
