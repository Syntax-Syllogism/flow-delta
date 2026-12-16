import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

// Project destinations supported by skills 1.11.0, the previous installer.
export const sharedSkillsDir = ".agents/skills";

const agentsByDirectory: Record<string, readonly string[]> = {
  ".aider-desk/skills": ["aider-desk"],
  [sharedSkillsDir]: [
    "amp",
    "antigravity",
    "antigravity-cli",
    "cline",
    "codex",
    "cursor",
    "deepagents",
    "dexto",
    "droid",
    "firebender",
    "fx",
    "gemini-cli",
    "github-copilot",
    "goose",
    "kilo",
    "kimi-code-cli",
    "loaf",
    "opencode",
    "pi",
    "replit",
    "sarvam-code",
    "warp",
    "zed",
    "zencoder",
    "promptscript",
    "universal",
  ],
  "data/skills": ["astrbot"],
  ".autohand/skills": ["autohand-code"],
  ".augment/skills": ["augment"],
  ".bob/skills": ["bob"],
  ".claude/skills": ["claude-code"],
  skills: ["openclaw"],
  ".codeartsdoer/skills": ["codearts-agent"],
  ".codebuddy/skills": ["codebuddy"],
  ".codemaker/skills": ["codemaker"],
  ".codestudio/skills": ["codestudio"],
  ".commandcode/skills": ["command-code"],
  ".continue/skills": ["continue"],
  ".cortex/skills": ["cortex"],
  ".crush/skills": ["crush"],
  ".devin/skills": ["devin"],
  "agent/skills": ["eve"],
  ".forge/skills": ["forgecode"],
  ".grok/skills": ["grok"],
  ".hermes/skills": ["hermes-agent"],
  ".inferencesh/skills": ["inference-sh"],
  ".jazz/skills": ["jazz"],
  ".junie/skills": ["junie"],
  ".iflow/skills": ["iflow-cli"],
  ".kimchi/skills": ["kimchi"],
  ".kiro/skills": ["kiro-cli"],
  ".kode/skills": ["kode"],
  ".lingma/skills": ["lingma"],
  ".mcpjam/skills": ["mcpjam"],
  ".minimax/skills": ["minimax-code"],
  ".vibe/skills": ["mistral-vibe"],
  ".moxby/skills": ["moxby"],
  ".mux/skills": ["mux"],
  ".openhands/skills": ["openhands"],
  ".ona/skills": ["ona"],
  ".posit/assistant/skills": ["posit-assistant"],
  ".qoder/skills": ["qoder", "qoder-cn"],
  ".qwen/skills": ["qwen-code"],
  ".reasonix/skills": ["reasonix"],
  ".rovodev/skills": ["rovodev"],
  ".roo/skills": ["roo"],
  ".tabnine/agent/skills": ["tabnine-cli"],
  ".terramind/skills": ["terramind"],
  ".tinycloud/skills": ["tinycloud"],
  ".trae/skills": ["trae", "trae-cn"],
  ".windsurf/skills": ["windsurf"],
  ".zcode/skills": ["zcode"],
  ".zencoder/skills": ["zenflow"],
  ".neovate/skills": ["neovate"],
  ".pochi/skills": ["pochi"],
  ".adal/skills": ["adal"],
};

export const agentSkillPaths = new Map(
  Object.entries(agentsByDirectory).flatMap(([directory, agents]) =>
    agents.map((agent) => [agent, directory] as const),
  ),
);

const homeMarkers: Record<string, string> = {
  "aider-desk": ".aider-desk",
  "antigravity-cli": ".gemini/antigravity-cli",
  augment: ".augment",
  bob: ".bob",
  cline: ".cline",
  "codearts-agent": ".codeartsdoer",
  codemaker: ".codemaker",
  codestudio: ".codestudio",
  "command-code": ".commandcode",
  cortex: ".snowflake/cortex",
  crush: ".config/crush",
  cursor: ".cursor",
  deepagents: ".deepagents",
  dexto: ".dexto",
  droid: ".factory",
  firebender: ".firebender",
  forgecode: ".forge",
  fx: ".fx",
  "gemini-cli": ".gemini",
  "github-copilot": ".copilot",
  "inference-sh": ".inferencesh",
  junie: ".junie",
  "iflow-cli": ".iflow",
  "kiro-cli": ".kiro",
  kode: ".kode",
  lingma: ".lingma",
  loaf: ".loaf",
  mcpjam: ".mcpjam",
  moxby: ".moxby",
  mux: ".mux",
  openhands: ".openhands",
  ona: ".ona",
  pi: ".pi/agent",
  qoder: ".qoder",
  "qoder-cn": ".qoder-cn",
  "qwen-code": ".qwen",
  rovodev: ".rovodev",
  roo: ".roo",
  "tabnine-cli": ".tabnine",
  terramind: ".terramind",
  tinycloud: ".tinycloud",
  trae: ".trae",
  "trae-cn": ".trae-cn",
  warp: ".warp",
  windsurf: ".codeium/windsurf",
  zencoder: ".zencoder",
  zenflow: ".zencoder",
  neovate: ".neovate",
  pochi: ".pochi",
  adal: ".adal",
};

export function isAstrBotProject(project: string): boolean {
  return existsSync(join(project, "astrbot")) || existsSync(join(project, "data", "plugins"));
}

export function detectedAgents(project: string): string[] {
  const home = homedir();
  const config = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const inHome = (...paths: string[]) => paths.some((path) => existsSync(join(home, path)));
  const inProject = (...paths: string[]) => paths.some((path) => existsSync(join(project, path)));
  const configured = (env: string, fallback: string) => existsSync(process.env[env]?.trim() || join(home, fallback));
  const detected = Object.entries(homeMarkers)
    .filter(([, path]) => inHome(path))
    .map(([agent]) => agent);
  const appData = process.env.APPDATA?.trim() || join(home, "AppData", "Roaming");
  const alsoDetect: Record<string, boolean> = {
    amp: existsSync(join(config, "amp")),
    antigravity: inHome(
      ".gemini/antigravity",
      ".gemini/antigravity-ide",
      ".gemini/config/skills",
      ".gemini/config/config.json",
    ),
    astrbot: Boolean(process.env.ASTRBOT_ROOT?.trim()) || inHome(".astrbot") || isAstrBotProject(project),
    "autohand-code": configured("AUTOHAND_HOME", ".autohand"),
    "claude-code": configured("CLAUDE_CONFIG_DIR", ".claude"),
    openclaw: inHome(".openclaw", ".clawdbot", ".moltbot"),
    codebuddy: inHome(".codebuddy") || inProject(".codebuddy"),
    codex: configured("CODEX_HOME", ".codex") || existsSync("/etc/codex"),
    continue: inHome(".continue") || inProject(".continue"),
    devin: existsSync(join(config, "devin")),
    eve: inProject("agent") && hasEveDependency(project),
    goose: existsSync(join(config, "goose")),
    grok: configured("GROK_HOME", ".grok"),
    "hermes-agent": configured("HERMES_HOME", ".hermes"),
    jazz: inHome(".jazz") || inProject(".jazz"),
    kilo: inHome(".kilo", ".kilocode"),
    kimchi: inHome(".config/kimchi") || existsSync("/Applications/Kimchi.app"),
    "kimi-code-cli": inHome(".kimi-code", ".kimi"),
    "minimax-code": inHome(".minimax") || existsSync("/Applications/MiniMax Code.app"),
    "mistral-vibe": configured("VIBE_HOME", ".vibe"),
    opencode: existsSync(join(config, "opencode")),
    "posit-assistant": inHome(".posit/assistant", ".positai"),
    replit: inProject(".replit"),
    reasonix: existsSync(
      process.env.REASONIX_HOME?.trim() ||
        join(platform() === "win32" ? appData : home, platform() === "win32" ? "reasonix" : ".reasonix"),
    ),
    "sarvam-code": configured("SARVAM_HOME", ".sarvam"),
    zed:
      existsSync(join(config, "zed")) ||
      [process.env.APPDATA, process.env.FLATPAK_XDG_CONFIG_HOME].some(
        (dir, index) => dir?.trim() && existsSync(join(dir.trim(), index === 0 ? "Zed" : "zed")),
      ),
    zcode: inHome(".zcode") || existsSync("/Applications/ZCode.app"),
    promptscript: inProject(".promptscript", "promptscript.yaml"),
  };
  return [...detected, ...Object.keys(alsoDetect).filter((agent) => alsoDetect[agent])];
}

function hasEveDependency(project: string): boolean {
  try {
    const { dependencies, devDependencies } = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    return Boolean(dependencies?.eve || devDependencies?.eve);
  } catch {
    return false;
  }
}
