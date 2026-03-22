import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { findNearestSkillPath, readNearestSkillText } from "../src/sdk.ts";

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
