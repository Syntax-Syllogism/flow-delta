import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { packageDirectory } from "./version.ts";

const skillsPackage = "skills@1.11.0";
const instructions = {
  "flow-delta":
    "Compare Salesforce Flows with `--old/--new`, Git refs, or org versions. Use `--format md` for reading, `--format json` for compact JSON, and `--as-built --format md` to explain one version. For CI reporters, write artifacts with `--json`.",
  "flexipage-delta":
    "Compare Lightning page metadata with `--old/--new` or `--from/--to/--repo`. Review the generated HTML, or use `--json` to also write structured diffs for automation and CI.",
  "flow-delta-github":
    "Feed `flow-delta --json` artifacts to `flow-delta-github --in flow-delta-out` in GitHub Actions. Supply a PR number and a token with pull request write permission.",
  "flow-delta-gitlab":
    "Feed `flow-delta --json` artifacts to `flow-delta-gitlab --in flow-delta-out` in a GitLab merge request job. Supply `FlowDelta_GITLAB_TOKEN` with API access.",
  "flexipage-delta-github":
    "Feed `flexipage-delta --json` artifacts to `flexipage-delta-github --in flexipage-delta-out` in GitHub Actions. Supply a PR number and a token with pull request write permission.",
  "flexipage-delta-gitlab":
    "Feed `flexipage-delta --json` artifacts to `flexipage-delta-gitlab --in flexipage-delta-out` in a GitLab merge request job. Supply `FlowDelta_GITLAB_TOKEN` with API access.",
} as const;

type Bin = keyof typeof instructions;

export function agentsUsage(bin: string): string {
  return `${bin} agents install [--agent <id>] [--yes]`;
}

// Return undefined so existing argument parsing handles every other invocation.
export function dispatchAgents(bin: Bin, argv: string[]): Promise<void> | undefined {
  if (argv[0] !== "agents") return undefined;
  return installAgents(bin, argv.slice(1));
}

async function installAgents(bin: Bin, argv: string[]): Promise<void> {
  let skillInstalled = false;
  try {
    if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
      printHelp(bin);
      return;
    }
    if (argv[0] !== "install") throw new Error(`Unknown agents command: ${argv[0]}`);
    const { values } = parseArgs({
      args: argv.slice(1),
      options: {
        agent: { type: "string" },
        yes: { type: "boolean", short: "y" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      printHelp(bin);
      return;
    }
    if (values.agent !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(values.agent)) {
      throw new Error("--agent requires an agent ID such as codex or claude-code.");
    }

    const project = process.cwd();
    const agentsPath = join(project, "AGENTS.md");
    const before = readInstructions(agentsPath);
    const prepared = renderInstructions(before, bin);
    const skill = join(packageDirectory(), "skills", bin);
    if (!existsSync(join(skill, "SKILL.md"))) throw new Error(`Bundled ${bin} skill is missing. Reinstall FlowDelta.`);
    await runSkills(project, skill, bin, values.agent, values.yes);
    skillInstalled = true;

    const current = readInstructions(agentsPath);
    const updated = current?.content === before?.content ? prepared : renderInstructions(current, bin);
    if (updated !== current?.content) replaceInstructions(project, agentsPath, current, updated);
    console.log(`Installed ${bin} skill and updated ${agentsPath}.`);
  } catch (error) {
    const state = skillInstalled ? "The skill installed successfully." : "Skill installation did not complete.";
    console.error(
      `${(error as Error).message}\n${state} Setup did not update AGENTS.md. Rerun ${bin} agents install to retry.`,
    );
    process.exitCode = 1;
  }
}

function printHelp(bin: Bin): void {
  console.log(`Usage: ${agentsUsage(bin)}

Add a managed block to AGENTS.md and copy the bundled skill into the current project.
Run from another project's directory to target it.
  --agent <id>  Select a skills CLI agent such as codex or claude-code
  --yes, -y     Skip skills CLI confirmation prompts`);
}

type InstructionsFile = { content: string; mode: number; ino: number; dev: number };

function readInstructions(path: string): InstructionsFile | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile()) throw new Error(`${path} must be a regular file. Move or replace it before setup.`);
  const { mode, ino, dev } = stat;
  const bytes = readFileSync(path);
  try {
    return { content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), mode, ino, dev };
  } catch {
    throw new Error(`${path} is not valid UTF-8. Convert it to UTF-8 before setup.`);
  }
}

function renderInstructions(file: InstructionsFile | undefined, bin: Bin): string {
  const content = file?.content ?? "";
  const start = `<!-- ${bin}:agents:start -->`;
  const end = `<!-- ${bin}:agents:end -->`;
  const newline = content.match(/\r?\n/)?.[0] ?? "\n";
  const block = [start, `### ${bin}`, "", instructions[bin], "", `Use the \`${bin}\` skill for examples.`, end].join(
    newline,
  );
  const startAt = content.indexOf(start);
  const endAt = content.indexOf(end);
  if (startAt === -1 && endAt === -1) {
    const separator =
      !content || content.endsWith(newline + newline) ? "" : content.endsWith(newline) ? newline : newline + newline;
    return content + separator + block + newline;
  }
  if (
    startAt < 0 ||
    endAt < startAt ||
    content.includes(start, startAt + start.length) ||
    content.includes(end, endAt + end.length) ||
    /<!-- (?:flow|flexipage)-delta(?:-github|-gitlab)?:agents:(?:start|end) -->/.test(
      content.slice(startAt + start.length, endAt),
    ) ||
    !/^(?:\r?\n|$)/.test(content.slice(endAt + end.length)) ||
    !/^(?:\r?\n)/.test(content.slice(startAt + start.length)) ||
    (startAt > 0 && !content.slice(0, startAt).endsWith("\n") && content.slice(0, startAt) !== "\ufeff") ||
    !content.slice(0, endAt).endsWith("\n")
  ) {
    throw new Error(`AGENTS.md has malformed or duplicate ${bin} markers. Repair the marker pair before setup.`);
  }
  return content.slice(0, startAt) + block + content.slice(endAt + end.length);
}

function replaceInstructions(
  project: string,
  path: string,
  current: InstructionsFile | undefined,
  content: string,
): void {
  const temporary = mkdtempSync(join(project, ".agents-install-"));
  try {
    const file = join(temporary, "AGENTS.md");
    writeFileSync(file, content, "utf8");
    if (current) chmodSync(file, current.mode & 0o7777);
    const latest = readInstructions(path);
    if (
      latest?.content !== current?.content ||
      latest?.mode !== current?.mode ||
      latest?.ino !== current?.ino ||
      latest?.dev !== current?.dev
    ) {
      throw new Error("AGENTS.md changed while setup was writing it.");
    }
    renameSync(file, path);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

async function runSkills(project: string, source: string, bin: Bin, agent?: string, yes?: boolean): Promise<void> {
  const missing = "Could not find npx. Install Node.js with npm and make npx available on PATH.";
  let command = "npx";
  const args = [
    "--yes",
    skillsPackage,
    "add",
    source,
    "--skill",
    bin,
    "--project",
    "--copy",
    "--no-lockfile",
    "--no-gitignore",
  ];
  if (agent) args.push("--agent", agent);
  if (yes) args.push("--yes");
  if (process.platform === "win32") {
    // npm's npx.cmd requires cmd.exe. Run its JS entry point directly so paths
    // and flags are passed as arguments, including paths with cmd metacharacters.
    const path = Object.entries(process.env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    const directories = path
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => resolve(dir.replace(/^"|"$/g, "")));
    command = "";
    for (const dir of directories) {
      const executable = join(dir, "npx.exe");
      const script = join(dir, "node_modules", "npm", "bin", "npx-cli.js");
      if (existsSync(executable)) {
        command = executable;
        break;
      }
      if (existsSync(join(dir, "npx.cmd")) && existsSync(script)) {
        command = process.execPath;
        args.unshift(script);
        break;
      }
    }
    if (!command) throw new Error(missing);
  }
  const child = spawn(command, args, { cwd: project, stdio: ["inherit", "pipe", "inherit"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    process.stdout.write(chunk);
    output += chunk;
  });
  const result = await new Promise<{ status: number | null; signal: NodeJS.Signals | null }>((done, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => reject(error.code === "ENOENT" ? new Error(missing) : error));
    child.once("close", (status, signal) => done({ status, signal }));
  });
  const summary = stripVTControlCharacters(output);
  // The pinned CLI exits zero when an interactive installation is declined.
  if (summary.includes("Installation cancelled")) {
    throw new Error("Skills installation was cancelled.");
  }
  if (result.signal) throw new Error(`Skills installer was interrupted by ${result.signal}.`);
  if (result.status !== 0)
    throw new Error(`Skills installer exited with code ${result.status}. Check its output above.`);
  if (!summary.includes(`${bin} (copied)`) || !summary.includes("Done!"))
    throw new Error("Skills installer did not confirm completion. Check its output above.");
}
