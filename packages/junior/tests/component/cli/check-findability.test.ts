import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkSkillFindability } from "@/cli/check-findability";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeFile(targetPath: string, contents: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, contents, "utf8");
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("checkSkillFindability", () => {
  it("fails when a skill is not in the top 3 for one of its queries", async () => {
    const repoRoot = makeTempDir("junior-validate-findability-");
    for (const [name, description] of [
      ["deploy-triage", "Triage failed or paused deployments from job logs."],
      ["incident-triage", "Triage a live production incident or outage."],
    ] as const) {
      writeFile(
        path.join(repoRoot, "app", "skills", name, "SKILL.md"),
        [
          "---",
          `name: ${name}`,
          `description: ${description}`,
          "---",
          "",
          "Steps.",
          "",
        ].join("\n"),
      );
    }
    writeFile(
      path.join(repoRoot, "skill-findability.json"),
      JSON.stringify({
        "deploy-triage": ["why did the deployment fail"],
        "incident-triage": ["production outage", "watercolor painting"],
        "missing-skill": ["anything"],
      }),
    );

    const findabilityPath = path.join(repoRoot, "skill-findability.json");
    const result = await checkSkillFindability(
      repoRoot,
      findabilityPath,
      process.env,
    );

    expect(result.queryCount).toBe(3);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toContain(
      `${findabilityPath}: "watercolor painting" does not rank skill incident-triage in the top 3 (got `,
    );
    expect(result.errors[1]).toBe(
      `${findabilityPath}: "missing-skill" is not a skill that the model can load in this deployment`,
    );
  });
});
