import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { agentSkillPaths } from "../src/util/agent-skill-paths.ts";
import { agentsUsage, dispatchAgents } from "../src/util/agents-install.ts";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const flowStart = "<!-- flow-delta:agents:start -->";
const flowEnd = "<!-- flow-delta:agents:end -->";
const flowBlock = [
  flowStart,
  "### flow-delta",
  "",
  "Compare Salesforce Flows with `--old/--new`, Git refs, or org versions. Use `--format md` for reading, `--format json` for compact JSON, and `--as-built --format md` to explain one version. Read `resourceChanges` as well as `nodes` and `edges` in compact JSON comparisons. For CI reporters, write artifacts with `--json`.",
  "",
  "Use the `flow-delta` skill for examples.",
  flowEnd,
].join("\n");
const flowSkill = readFileSync(join(repoRoot, "skills", "flow-delta", "SKILL.md"), "utf8");

function setupProject(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "agents-install-"));
  const project = join(root, "project");
  const home = join(root, "home");
  mkdirSync(project);
  mkdirSync(home);

  const previousCwd = process.cwd();
  const previousExitCode = process.exitCode;
  const savedEnv = new Map<string, string | undefined>();
  const env: Record<string, string | undefined> = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: undefined,
    APPDATA: undefined,
    FLATPAK_XDG_CONFIG_HOME: undefined,
    ASTRBOT_ROOT: undefined,
    AUTOHAND_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
    CODEX_HOME: undefined,
    GROK_HOME: undefined,
    HERMES_HOME: undefined,
    VIBE_HOME: undefined,
    REASONIX_HOME: undefined,
    SARVAM_HOME: undefined,
  };
  for (const [key, value] of Object.entries(env)) {
    savedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  process.chdir(project);
  process.exitCode = undefined;
  const logs: string[] = [];
  const errors: string[] = [];
  t.mock.method(console, "log", (...messages: unknown[]) => {
    logs.push(messages.map(String).join(" "));
  });
  t.mock.method(console, "error", (...messages: unknown[]) => {
    errors.push(messages.map(String).join(" "));
  });
  t.after(() => {
    process.chdir(previousCwd);
    process.exitCode = previousExitCode;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  return { root, project, home, agentsPath: join(project, "AGENTS.md"), logs, errors };
}

function capturePromptOutput(t: TestContext) {
  const writes: string[] = [];
  t.mock.method(process.stdout, "write", (chunk: string | Uint8Array) => {
    writes.push(String(chunk));
    return true;
  });
  return writes;
}

function attachInteractiveStdin(t: TestContext, isTTY = true) {
  const input = Object.assign(new PassThrough(), { isTTY });
  const descriptor = Object.getOwnPropertyDescriptor(process, "stdin")!;
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  t.after(() => {
    Object.defineProperty(process, "stdin", descriptor);
  });
  return {
    answerAll(answers: string[]) {
      for (const answer of answers) input.write(`${answer}\n`);
      input.end();
    },
  };
}

test("agentsUsage formats the install command and dispatchAgents ignores other commands", () => {
  assert.equal(agentsUsage("flow-delta"), "flow-delta agents install [--agent <id>] [--yes]");
  assert.equal(agentsUsage("flexipage-delta-github"), "flexipage-delta-github agents install [--agent <id>] [--yes]");
  assert.equal(dispatchAgents("flow-delta", []), undefined);
  assert.equal(dispatchAgents("flow-delta", ["--version"]), undefined);
  assert.equal(dispatchAgents("flexipage-delta", ["diff", "agents"]), undefined);
});

test("agents help variants print usage without touching the project", async (t) => {
  const { project, logs, errors } = setupProject(t);
  const expected = `Usage: flow-delta agents install [--agent <id>] [--yes]

Add a managed block to AGENTS.md and copy the bundled skill into the current project.
Run from another project's directory to target it.
  --agent <id>  Select an agent such as codex or claude-code
  --yes, -y     Skip confirmation, including for replacing a modified skill`;

  for (const argv of [[], ["--help"], ["-h"], ["install", "--help"]]) {
    logs.length = 0;
    await dispatchAgents("flow-delta", ["agents", ...argv]);
    assert.deepEqual(logs, [expected], `argv: ${JSON.stringify(argv)}`);
    assert.deepEqual(errors, []);
    assert.equal(process.exitCode, undefined);
  }

  logs.length = 0;
  await dispatchAgents("flexipage-delta", ["agents", "--help"]);
  assert.deepEqual(logs, [expected.replaceAll("flow-delta", "flexipage-delta")]);
  assert.deepEqual(readdirSync(project), []);
});

test("agents rejects unknown commands and agent IDs before modifying the project", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);

  await dispatchAgents("flow-delta", ["agents", "remove"]);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors, [
    "Unknown agents command: remove\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.",
  ]);
  assert.equal(process.exitCode, 1);
  assert.deepEqual(readdirSync(project), []);

  process.exitCode = undefined;
  errors.length = 0;
  await dispatchAgents("flexipage-delta", ["agents", "install", "--agent", "unknown-agent", "--yes"]);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors, [
    "--agent requires a supported agent ID such as codex or claude-code.\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flexipage-delta agents install to retry.",
  ]);
  assert.equal(process.exitCode, 1);
  assert.equal(existsSync(agentsPath), false);
  assert.deepEqual(readdirSync(project), []);
});

test("agents install writes the managed AGENTS.md block and bundled skill idempotently", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const skillPath = join(project, ".agents", "skills", "flow-delta", "SKILL.md");

  await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex", "--yes"]);
  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(readFileSync(agentsPath, "utf8"), `${flowBlock}\n`);
  assert.equal(readFileSync(skillPath, "utf8"), flowSkill);
  assert.deepEqual(readdirSync(project).sort(), [".agents", "AGENTS.md"]);

  const agentsStat = statSync(agentsPath);
  const skillStat = statSync(skillPath);
  logs.length = 0;
  await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex", "--yes"]);
  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(readFileSync(agentsPath, "utf8"), `${flowBlock}\n`);
  assert.equal(readFileSync(skillPath, "utf8"), flowSkill);
  assert.equal(statSync(agentsPath).ino, agentsStat.ino);
  assert.equal(statSync(skillPath).ino, skillStat.ino);
  assert.deepEqual(readdirSync(project).sort(), [".agents", "AGENTS.md"]);
});

test("agents install renders fresh, CRLF, BOM, and existing managed blocks", async (t) => {
  const flowBlockCrlf = flowBlock.replaceAll("\n", "\r\n");
  const cases: Array<[string, string, string]> = [
    ["empty file", "", `${flowBlock}\n`],
    ["no trailing newline", "# Title", `# Title\n\n${flowBlock}\n`],
    ["single trailing newline", "# Title\n", `# Title\n\n${flowBlock}\n`],
    ["blank line before block", "# Title\n\n", `# Title\n\n${flowBlock}\n`],
    ["block at start without trailing newline", `${flowStart}\nOld\n${flowEnd}`, flowBlock],
    [
      "BOM and CRLF with trailing content",
      `\uFEFF# My project\r\n\r\n${flowStart}\r\nOld content\r\n${flowEnd}\r\n\r\nKeep this.\r\n`,
      `\uFEFF# My project\r\n\r\n${flowBlockCrlf}\r\n\r\nKeep this.\r\n`,
    ],
    ["BOM directly before block", `\uFEFF${flowStart}\nOld\n${flowEnd}\n`, `\uFEFF${flowBlock}\n`],
  ];

  for (const [name, initial, expected] of cases) {
    await t.test(name, async (t) => {
      const { agentsPath, logs, errors } = setupProject(t);
      writeFileSync(agentsPath, initial, "utf8");
      await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex", "--yes"]);
      assert.equal(process.exitCode, undefined);
      assert.deepEqual(errors, []);
      assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
      assert.equal(readFileSync(agentsPath, "utf8"), expected);
    });
  }
});

test("agents install rejects malformed or duplicate managed markers without changing files", async (t) => {
  const cases: Array<[string, string]> = [
    ["missing start marker", `${flowEnd}\n`],
    ["missing end marker", `${flowStart}\nOld\n`],
    ["end marker before start", `${flowEnd}\n${flowStart}\n`],
    ["duplicate start marker", `${flowStart}\n${flowStart}\n${flowEnd}\n`],
    ["duplicate end marker", `${flowStart}\n${flowEnd}\n${flowEnd}\n`],
    ["nested other tool marker", `${flowStart}\n<!-- flexipage-delta:agents:end -->\n${flowEnd}\n`],
    ["content before end marker without trailing newline", `${flowStart}\nOld${flowEnd}\n`],
    ["text after end marker", `${flowStart}\n${flowEnd}x\n`],
    ["text after start marker", `${flowStart}x\n${flowEnd}\n`],
    ["prefix text before start marker", `Notes${flowStart}\n${flowEnd}\n`],
  ];

  for (const [name, initial] of cases) {
    await t.test(name, async (t) => {
      const { project, agentsPath, logs, errors } = setupProject(t);
      writeFileSync(agentsPath, initial, "utf8");
      await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex", "--yes"]);
      assert.equal(process.exitCode, 1);
      assert.deepEqual(logs, []);
      assert.deepEqual(errors, [
        `AGENTS.md has malformed or duplicate flow-delta markers. Repair the marker pair before setup.\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.`,
      ]);
      assert.equal(readFileSync(agentsPath, "utf8"), initial);
      assert.deepEqual(readdirSync(project), ["AGENTS.md"]);
    });
  }
});

test("agents install rejects non-file and invalid UTF-8 AGENTS.md", async (t) => {
  await t.test("directory", async (t) => {
    const { project, agentsPath, logs, errors } = setupProject(t);
    mkdirSync(agentsPath);
    await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex", "--yes"]);
    assert.equal(process.exitCode, 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, [
      `${agentsPath} must be a regular file. Move or replace it before setup.\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.`,
    ]);
    assert.deepEqual(readdirSync(project), ["AGENTS.md"]);
    assert.equal(statSync(agentsPath).isDirectory(), true);
  });

  await t.test("invalid UTF-8", async (t) => {
    const { project, agentsPath, logs, errors } = setupProject(t);
    const invalid = Buffer.from([0x66, 0x6f, 0xff, 0xfe]);
    writeFileSync(agentsPath, invalid);
    await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex", "--yes"]);
    assert.equal(process.exitCode, 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, [
      `${agentsPath} is not valid UTF-8. Convert it to UTF-8 before setup.\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.`,
    ]);
    assert.deepEqual(readFileSync(agentsPath), invalid);
    assert.deepEqual(readdirSync(project), ["AGENTS.md"]);
  });
});

test("agents install preserves AGENTS.md mode and removes its temporary directory", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  writeFileSync(agentsPath, "# Existing\n", "utf8");
  chmodSync(agentsPath, 0o640);
  const mode = statSync(agentsPath).mode & 0o7777;

  await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex", "--yes"]);
  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(readFileSync(agentsPath, "utf8"), `# Existing\n\n${flowBlock}\n`);
  assert.equal(statSync(agentsPath).mode & 0o7777, mode);
  assert.deepEqual(readdirSync(project).sort(), [".agents", "AGENTS.md"]);
});

test("agents install requires --yes without a terminal", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  attachInteractiveStdin(t, false);

  await dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex"]);
  assert.equal(process.exitCode, 1);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors, [
    `Skill installation requires confirmation. Pass --yes to run without a terminal.\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.`,
  ]);
  assert.equal(existsSync(agentsPath), false);
  assert.deepEqual(readdirSync(project), []);
});

test("agents install prompts before replacing a modified skill and honours confirmation", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  const skillPath = join(project, ".agents", "skills", "flow-delta", "SKILL.md");
  mkdirSync(join(project, ".agents", "skills", "flow-delta"), { recursive: true });
  writeFileSync(skillPath, "Local edits\n", "utf8");

  const pending = dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex"]);
  stdin.answerAll(["Yes"]);
  await pending;

  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.deepEqual(writes, [`Install bundled skill at:\n  ${skillPath} (replace existing file)\nProceed? [y/N] `]);
  assert.equal(readFileSync(skillPath, "utf8"), flowSkill);
  assert.equal(readFileSync(agentsPath, "utf8"), `${flowBlock}\n`);
});

test("agents install cancels when the confirmation prompt is declined", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);

  const pending = dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex"]);
  stdin.answerAll(["n"]);
  await pending;

  assert.equal(process.exitCode, 1);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors, [
    "Skill installation was cancelled.\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.",
  ]);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /Proceed\? \[y\/N\] $/);
  assert.equal(existsSync(agentsPath), false);
  assert.deepEqual(readdirSync(project), []);
});

test("agents install merges AGENTS.md edits made while the skill prompt is open", async (t) => {
  const { agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  writeFileSync(agentsPath, "# Original\n", "utf8");

  const pending = dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex"]);
  writeFileSync(agentsPath, "# Changed during install\n", "utf8");
  stdin.answerAll(["y"]);
  await pending;

  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(writes.length, 1);
  assert.equal(readFileSync(agentsPath, "utf8"), `# Changed during install\n\n${flowBlock}\n`);
});

test("agents install reports that the skill succeeded when AGENTS.md becomes malformed", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  writeFileSync(agentsPath, "# Original\n", "utf8");

  const pending = dispatchAgents("flow-delta", ["agents", "install", "--agent", "codex"]);
  writeFileSync(agentsPath, `${flowStart}\n`, "utf8");
  stdin.answerAll(["y"]);
  await pending;

  assert.equal(process.exitCode, 1);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors, [
    `AGENTS.md has malformed or duplicate flow-delta markers. Repair the marker pair before setup.\nThe skill installed successfully. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.`,
  ]);
  assert.equal(writes.length, 1);
  assert.equal(readFileSync(agentsPath, "utf8"), `${flowStart}\n`);
  assert.equal(readFileSync(join(project, ".agents", "skills", "flow-delta", "SKILL.md"), "utf8"), flowSkill);
});

test("agents install auto-selects the shared, Claude Code, and project agent directories", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  mkdirSync(join(project, ".augment"));

  await dispatchAgents("flow-delta", ["agents", "install", "--yes"]);
  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(readFileSync(agentsPath, "utf8"), `${flowBlock}\n`);
  for (const directory of [".agents/skills", ".claude/skills", ".augment/skills"]) {
    assert.equal(readFileSync(join(project, directory, "flow-delta", "SKILL.md"), "utf8"), flowSkill, directory);
  }
  assert.deepEqual(readdirSync(join(project, ".agents", "skills")), ["flow-delta"]);
});

test("agents install detects an AstrBot project and installs only its agent directory with the shared skills", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  mkdirSync(join(project, "astrbot"));

  await dispatchAgents("flow-delta", ["agents", "install", "--yes"]);
  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  for (const directory of [".agents/skills", "data/skills"]) {
    assert.equal(readFileSync(join(project, directory, "flow-delta", "SKILL.md"), "utf8"), flowSkill);
  }
  assert.equal(existsSync(join(project, ".claude")), false);
});

test("agents install asks about a detected Eve project and installs the chosen subagent skill", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  mkdirSync(join(project, "agent", "subagents", "alpha"), { recursive: true });
  mkdirSync(join(project, "agent", "subagents", "beta"), { recursive: true });
  writeFileSync(join(project, "agent", "subagents", "notes.txt"), "");
  writeFileSync(join(project, "package.json"), JSON.stringify({ devDependencies: { eve: "^1.0.0" } }));

  const pending = dispatchAgents("flow-delta", ["agents", "install"]);
  stdin.answerAll(["y", "beta", "y"]);
  await pending;

  const skillPath = join(project, "agent", "subagents", "beta", "skills", "flow-delta", "SKILL.md");
  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.deepEqual(writes, [
    "Install for the detected Eve project? [y/N] ",
    "Choose Eve subagent (alpha, beta) or press Enter for the root agent: ",
    `Install bundled skill at:\n  ${skillPath}\nProceed? [y/N] `,
  ]);
  assert.equal(readFileSync(skillPath, "utf8"), flowSkill);
  assert.equal(existsSync(join(project, "agent", "skills", "flow-delta", "SKILL.md")), false);
  assert.equal(readFileSync(agentsPath, "utf8"), `${flowBlock}\n`);
});

test("agents install rejects an unknown Eve subagent", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  mkdirSync(join(project, "agent", "subagents", "alpha"), { recursive: true });
  writeFileSync(join(project, "package.json"), JSON.stringify({ dependencies: { eve: "1.0.0" } }));

  const pending = dispatchAgents("flow-delta", ["agents", "install"]);
  stdin.answerAll(["y", "missing"]);
  await pending;

  assert.equal(process.exitCode, 1);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors, [
    "Unknown Eve subagent: missing\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.",
  ]);
  assert.equal(writes.length, 2);
  assert.equal(existsSync(agentsPath), false);
  assert.equal(existsSync(join(project, "agent", "skills")), false);
});

test("agents install prompts with detected defaults and installs the selected agents", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  mkdirSync(join(project, "..", "home", ".claude"), { recursive: true });
  mkdirSync(join(project, "..", "home", ".cursor"), { recursive: true });
  const choices = [...agentSkillPaths.keys()]
    .filter((id) => id !== "eve")
    .sort()
    .join(", ");

  const pending = dispatchAgents("flow-delta", ["agents", "install"]);
  stdin.answerAll(["", "y"]);
  await pending;

  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(writes[0], `Available agents: ${choices}\nChoose comma-separated agent IDs [cursor,claude-code]: `);
  assert.equal(
    writes[1],
    `Install bundled skill at:\n  ${join(project, ".agents", "skills", "flow-delta", "SKILL.md")}\n  ${join(project, ".claude", "skills", "flow-delta", "SKILL.md")}\nProceed? [y/N] `,
  );
  for (const directory of [".agents/skills", ".claude/skills"]) {
    assert.equal(readFileSync(join(project, directory, "flow-delta", "SKILL.md"), "utf8"), flowSkill);
  }
});

test("agents install rejects an unsupported agent selected at the prompt", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  mkdirSync(join(project, "..", "home", ".claude"), { recursive: true });
  mkdirSync(join(project, "..", "home", ".cursor"), { recursive: true });

  const pending = dispatchAgents("flow-delta", ["agents", "install"]);
  stdin.answerAll([" cursor , bogus ", "y"]);
  await pending;

  assert.equal(process.exitCode, 1);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors, [
    "Unsupported agent ID: bogus\nSkill installation did not complete. Setup did not update AGENTS.md. Rerun flow-delta agents install to retry.",
  ]);
  assert.equal(existsSync(agentsPath), false);
});

test("agents install defaults to universal when no agents are detected", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  const choices = [...agentSkillPaths.keys()]
    .filter((id) => id !== "eve")
    .sort()
    .join(", ");

  const pending = dispatchAgents("flow-delta", ["agents", "install"]);
  stdin.answerAll(["", "y"]);
  await pending;

  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(writes[0], `Available agents: ${choices}\nChoose comma-separated agent IDs [universal]: `);
  assert.equal(
    writes[1],
    `Install bundled skill at:\n  ${join(project, ".agents", "skills", "flow-delta", "SKILL.md")}\nProceed? [y/N] `,
  );
  assert.equal(readFileSync(join(project, ".agents", "skills", "flow-delta", "SKILL.md"), "utf8"), flowSkill);
  assert.equal(existsSync(join(project, ".claude")), false);
});

test("agents install auto-selects a single detected agent without asking for a selection", async (t) => {
  const { project, agentsPath, logs, errors } = setupProject(t);
  const writes = capturePromptOutput(t);
  const stdin = attachInteractiveStdin(t);
  mkdirSync(join(project, "..", "home", ".claude"), { recursive: true });

  const pending = dispatchAgents("flow-delta", ["agents", "install"]);
  stdin.answerAll(["y"]);
  await pending;

  assert.equal(process.exitCode, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(logs, [`Installed flow-delta skill and updated ${agentsPath}.`]);
  assert.equal(
    writes[0],
    `Install bundled skill at:\n  ${join(project, ".agents", "skills", "flow-delta", "SKILL.md")}\n  ${join(project, ".claude", "skills", "flow-delta", "SKILL.md")}\nProceed? [y/N] `,
  );
  for (const directory of [".agents/skills", ".claude/skills"]) {
    assert.equal(readFileSync(join(project, directory, "flow-delta", "SKILL.md"), "utf8"), flowSkill);
  }
});
