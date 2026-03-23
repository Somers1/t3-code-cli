import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_CLAUDE_SKILL_NAME = "t3-code-cli";

export function findNearestSkillPath(start_dir = process.cwd()): string | undefined {
  let current = resolve(start_dir);
  while (true) {
    const candidate = join(current, "SKILL.md");
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

export function readNearestSkillText(start_dir = process.cwd()): string {
  const skillPath = findNearestSkillPath(start_dir);
  if (!skillPath) {
    throw new Error(`Could not find SKILL.md from ${resolve(start_dir)}`);
  }
  return readFileSync(skillPath, "utf8");
}

function parseSkillName(skillText: string): string | undefined {
  const frontmatterMatch = /^---\s*\n([\s\S]*?)\n---(?:\s*\n|$)/.exec(skillText);
  const frontmatter = frontmatterMatch?.[1];
  if (!frontmatter) {
    return undefined;
  }
  const nameMatch = /^name:\s*["']?([a-z0-9-]{1,64})["']?\s*$/m.exec(frontmatter);
  return nameMatch?.[1];
}

export function getBundledSkillPath(): string {
  return fileURLToPath(new URL("../SKILL.md", import.meta.url));
}

export interface ClaudeSkillInstallOptions {
  scope?: "user" | "project";
  cwd?: string;
  source_path?: string;
  force?: boolean;
  user_home_dir?: string;
}

export interface ClaudeSkillInstallResult {
  scope: "user" | "project";
  skill_name: string;
  source_path: string;
  installed_path: string;
  overwritten: boolean;
}

export function installClaudeSkill(options: ClaudeSkillInstallOptions = {}): ClaudeSkillInstallResult {
  const scope = options.scope ?? "user";
  const sourcePath = resolve(options.source_path ?? getBundledSkillPath());
  if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
    throw new Error(`Skill source file not found: ${sourcePath}`);
  }

  const skillText = readFileSync(sourcePath, "utf8");
  const skillName = parseSkillName(skillText) ?? DEFAULT_CLAUDE_SKILL_NAME;
  const targetRoot = scope === "project" ? resolve(options.cwd ?? process.cwd()) : resolve(options.user_home_dir ?? homedir());
  const installDir = join(targetRoot, ".claude", "skills", skillName);
  const installedPath = join(installDir, "SKILL.md");
  const overwritten = existsSync(installedPath);

  if (overwritten && options.force !== true) {
    throw new Error(`Claude skill already exists at ${installedPath}. Re-run with force=true to overwrite it.`);
  }

  mkdirSync(installDir, { recursive: true });
  writeFileSync(installedPath, skillText, "utf8");

  return {
    scope,
    skill_name: skillName,
    source_path: sourcePath,
    installed_path: installedPath,
    overwritten,
  };
}
