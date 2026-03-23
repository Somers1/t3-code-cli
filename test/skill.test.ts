import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { findNearestSkillPath, installClaudeSkill, readNearestSkillText } from "../src/skill.ts";

const tempRoots: string[] = [];

function makeSkillTree(): { root: string; nested: string; skillPath: string; contents: string } {
  const root = join(tmpdir(), `t3-code-cli-skill-${Math.random().toString(36).slice(2)}`);
  const nested = join(root, "packages", "agent", "src");
  const skillPath = join(root, "SKILL.md");
  const contents = "# Example Skill\n\nUse this command.\n";
  mkdirSync(nested, { recursive: true });
  writeFileSync(skillPath, contents, "utf8");
  tempRoots.push(root);
  return { root, nested, skillPath, contents };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("skill file lookup", () => {
  it("finds the nearest SKILL.md by walking upward from the starting directory", () => {
    const tree = makeSkillTree();

    expect(findNearestSkillPath(tree.nested)).toBe(tree.skillPath);
  });

  it("reads the nearest SKILL.md as raw text", () => {
    const tree = makeSkillTree();

    expect(readNearestSkillText(tree.nested)).toBe(tree.contents);
  });
});

describe("Claude skill installation", () => {
  it("installs a bundled skill into the user Claude skills directory", () => {
    const tree = makeSkillTree();

    const result = installClaudeSkill({
      scope: "user",
      source_path: tree.skillPath,
      user_home_dir: tree.root,
    });

    expect(result.scope).toBe("user");
    expect(result.skill_name).toBe("t3-code-cli");
    expect(result.installed_path).toBe(join(tree.root, ".claude", "skills", "t3-code-cli", "SKILL.md"));
    expect(result.overwritten).toBe(false);
    expect(readNearestSkillText(join(tree.root, ".claude", "skills", "t3-code-cli"))).toBe(tree.contents);
  });

  it("installs a bundled skill into a project Claude skills directory", () => {
    const tree = makeSkillTree();

    const result = installClaudeSkill({
      scope: "project",
      source_path: tree.skillPath,
      cwd: tree.nested,
    });

    expect(result.scope).toBe("project");
    expect(result.installed_path).toBe(join(tree.nested, ".claude", "skills", "t3-code-cli", "SKILL.md"));
    expect(readNearestSkillText(join(tree.nested, ".claude", "skills", "t3-code-cli"))).toBe(tree.contents);
  });

  it("refuses to overwrite an existing Claude skill without force", () => {
    const tree = makeSkillTree();

    installClaudeSkill({
      scope: "project",
      source_path: tree.skillPath,
      cwd: tree.nested,
    });

    expect(() =>
      installClaudeSkill({
        scope: "project",
        source_path: tree.skillPath,
        cwd: tree.nested,
      }),
    ).toThrow(/already exists/);
  });
});
