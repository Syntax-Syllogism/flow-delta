import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

// Runs the test suite for `npm test` and the nightly maintenance bots.
// It skips tests that the bots quarantined as flaky. Extra flags are passed to Node.
const OPTIONS = ["--import", "tsx", "--test"];
const TESTS = ["test/*.test.ts"];
const QUARANTINE = ".ss-bot/quarantine.json";

const entries = existsSync(QUARANTINE) ? JSON.parse(readFileSync(QUARANTINE, "utf8")).tests : [];
const extraArgs = process.argv.slice(2).filter((arg) => arg !== "--quarantined-only");
const quarantinedOnly = process.argv.includes("--quarantined-only");
const patternOption = quarantinedOnly ? "--test-name-pattern" : "--test-skip-pattern";
// Node matches the full describe chain and test name.
const patterns = entries
  .filter(({ adapter }) => adapter === "node")
  .map(({ name }) => `${patternOption}=^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

if (!quarantinedOnly || patterns.length > 0) {
  // Node stops parsing options at the first test path.
  const result = spawnSync(process.execPath, [...OPTIONS, ...patterns, ...extraArgs, ...TESTS], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
