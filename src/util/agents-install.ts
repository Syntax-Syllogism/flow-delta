import {
  chmodSync,
  mkdirSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { agentSkillPaths, detectedAgents, isAstrBotProject, sharedSkillsDir } from "./agent-skill-paths.ts";
import { packageDirectory } from "./version.ts";

const instructions = {
  "flow-delta":
    "Compare Salesforce Flows with `--old/--new`, Git refs, or org versions. Use `--format md` for reading, `--format json` for compact JSON, and `--as-built --format md` to explain one version. Read `resourceChanges` as well as `nodes` and `edges` in compact JSON comparisons. For CI reporters, write artifacts with `--json`.",
  "flexipage-delta":
    "Compare Lightning page metadata with `--old/--new` or `--from/--to/--repo`. Review the generated HTML, or use `--json` to also write structured diffs for automation and CI.",
  "flow-delta-github":
    "Feed `flow-delta --json` artifacts to `flow-delta-github --in flow-delta-out` in GitHub Actions. Supply a PR number and a token with pull request write permission. HTML publishes to the PR Artifacts tab automatically. Keep uploading the output directory for workflow-run downloads.",
  "flow-delta-gitlab":
    "Feed `flow-delta --json` artifacts to `flow-delta-gitlab --in flow-delta-out` in a GitLab merge request job. Supply `FlowDelta_GITLAB_TOKEN` with API access.",
  "flexipage-delta-github":
    "Feed `flexipage-delta --json` artifacts to `flexipage-delta-github --in flexipage-delta-out` in GitHub Actions. Supply a PR number and a token with pull request write permission. HTML publishes to the PR Artifacts tab automatically. Keep uploading the output directory for workflow-run downloads.",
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
    if (values.agent !== undefined && !agentSkillPaths.has(values.agent)) {
      throw new Error("--agent requires a supported agent ID such as codex or claude-code.");
    }

    const project = process.cwd();
    const agentsPath = join(project, "AGENTS.md");
    const before = readInstructions(agentsPath);
    const prepared = renderInstructions(before, bin);
    const skill = join(packageDirectory(), "skills", bin, "SKILL.md");
    if (!existsSync(skill)) throw new Error(`Bundled ${bin} skill is missing. Reinstall FlowDelta.`);
    await installSkill(project, bin, readFileSync(skill, "utf8"), values.agent, values.yes);
    skillInstalled = true;

    const current = readInstructions(agentsPath);
    const updated = current?.content === before?.content ? prepared : renderInstructions(current, bin);
    if (updated !== current?.content) replaceFile(agentsPath, current, updated);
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
  --agent <id>  Select an agent such as codex or claude-code
  --yes, -y     Skip confirmation, including for replacing a modified skill`);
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

function replaceFile(path: string, current: InstructionsFile | undefined, content: string): void {
  const temporary = mkdtempSync(join(dirname(path), ".agents-install-"));
  try {
    const file = join(temporary, "replacement");
    writeFileSync(file, content, "utf8");
    if (current) chmodSync(file, current.mode & 0o7777);
    const latest = readInstructions(path);
    if (
      latest?.content !== current?.content ||
      latest?.mode !== current?.mode ||
      latest?.ino !== current?.ino ||
      latest?.dev !== current?.dev
    ) {
      throw new Error(`${path} changed while setup was writing it.`);
    }
    renameSync(file, path);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

async function installSkill(project: string, bin: Bin, content: string, agent?: string, yes = false): Promise<void> {
  if (!yes && !process.stdin.isTTY) {
    throw new Error("Skill installation requires confirmation. Pass --yes to run without a terminal.");
  }

  const terminal = yes ? undefined : createInterface({ input: process.stdin, output: process.stdout });
  const lines = terminal?.[Symbol.asyncIterator]();
  async function ask(message: string): Promise<string> {
    process.stdout.write(message);
    const answer = await lines?.next();
    if (!answer || answer.done) throw new Error("Skill installation was cancelled.");
    return answer.value.trim();
  }

  try {
    let directories: string[];
    if (agent) {
      directories = [agentSkillPaths.get(agent)!];
    } else {
      const detected = detectedAgents(project);
      if (
        detected.includes("eve") &&
        (yes || /^y(?:es)?$/i.test(await ask("Install for the detected Eve project? [y/N] ")))
      ) {
        directories = ["agent/skills"];
      } else if (yes || (detected.length === 1 && detected[0] !== "eve")) {
        const automatic = detected.length ? detected : [...agentSkillPaths.keys()];
        directories = [
          sharedSkillsDir,
          ...automatic.flatMap((id) => {
            const directory = agentSkillPaths.get(id)!;
            const root = directory.split("/")[0];
            const useDirectory =
              id === "astrbot" ? isAstrBotProject(project) : id === "claude-code" || existsSync(join(project, root));
            return useDirectory ? [directory] : [];
          }),
        ];
      } else {
        const defaults = detected.filter((id) => id !== "eve").join(",") || "universal";
        const choices = [...agentSkillPaths.keys()]
          .filter((id) => id !== "eve")
          .sort()
          .join(", ");
        const selection = await ask(`Available agents: ${choices}\nChoose comma-separated agent IDs [${defaults}]: `);
        directories = (selection || defaults).split(",").map((id) => {
          const directory = agentSkillPaths.get(id.trim());
          if (!directory) throw new Error(`Unsupported agent ID: ${id.trim()}`);
          return directory;
        });
        if (detected.length) directories.push(sharedSkillsDir);
      }
    }

    if (!yes && directories.includes("agent/skills")) {
      const subagentRoot = join(project, "agent", "subagents");
      const subagents = existsSync(subagentRoot)
        ? readdirSync(subagentRoot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort()
        : [];
      if (subagents.length) {
        const selected = await ask(`Choose Eve subagent (${subagents.join(", ")}) or press Enter for the root agent: `);
        if (selected) {
          if (!subagents.includes(selected)) throw new Error(`Unknown Eve subagent: ${selected}`);
          directories = [`agent/subagents/${selected}/skills`];
        }
      }
    }

    const targets = [...new Set(directories)].map((directory) => {
      const path = join(project, directory, bin, "SKILL.md");
      return { path, current: readInstructions(path) };
    });
    if (!yes) {
      const destinations = targets.map(
        ({ path, current }) => `  ${path}${current && current.content !== content ? " (replace existing file)" : ""}`,
      );
      const answer = await ask(`Install bundled skill at:\n${destinations.join("\n")}\nProceed? [y/N] `);
      if (!/^y(?:es)?$/i.test(answer)) throw new Error("Skill installation was cancelled.");
    }
    for (const { path, current } of targets) {
      if (current?.content === content) continue;
      mkdirSync(dirname(path), { recursive: true });
      replaceFile(path, current, content);
    }
  } finally {
    terminal?.close();
  }
}
