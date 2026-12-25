import { describe, expect, it } from "vitest";
import { parseSkillFile } from "@/chat/skills";

describe("skill frontmatter validation", () => {
  it("accepts valid frontmatter", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "metadata:",
      "  owner: recruiting",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(true);
    expect(result.ok ? result.skill : null).toMatchObject({
      name: "brief",
      description: "Create a candidate brief from public engineering signals.",
      body: "# Body",
    });
  });

  it("rejects invalid name shape", () => {
    const raw = [
      "---",
      "name: bad--name",
      "description: Valid description",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "bad--name");
    expect(result.ok).toBe(false);
  });

  it("rejects descriptions with angle brackets", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Brief <candidate> profile",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(false);
  });

  it("rejects requires-capabilities frontmatter", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "requires-capabilities: github.issues.read github.issues.write",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(false);
  });

  it("rejects uses-config frontmatter", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "uses-config: eval-oauth.repo",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result).toEqual({
      ok: false,
      error:
        'Frontmatter field "uses-config" is no longer supported; plugin config keys come from plugin.yaml.',
    });
  });

  it("rejects requires-capabilities even when invalid", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "requires-capabilities: github",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(false);
  });

  it("parses disable-model-invocation: true", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "disable-model-invocation: true",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(true);
    expect(result.ok ? result.skill.disableModelInvocation : undefined).toBe(
      true,
    );
  });

  it("omits disableModelInvocation when field is absent", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(true);
    expect(
      result.ok ? result.skill.disableModelInvocation : "not-ok",
    ).toBeUndefined();
  });

  it("omits disableModelInvocation when field is false", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "disable-model-invocation: false",
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(true);
    expect(
      result.ok ? result.skill.disableModelInvocation : "not-ok",
    ).toBeUndefined();
  });

  it("rejects disable-model-invocation with non-boolean value", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      'disable-model-invocation: "yes"',
      "---",
      "",
      "# Body",
    ].join("\n");

    const result = parseSkillFile(raw, "brief");
    expect(result.ok).toBe(false);
  });

  it("parses metadata.tools as a space-separated list of at most six tools", () => {
    const skillFile = (tools: string) =>
      [
        "---",
        "name: brief",
        "description: Create a candidate brief from public engineering signals.",
        "metadata:",
        `  tools: ${tools}`,
        "---",
        "",
        "# Body",
      ].join("\n");

    const six = parseSkillFile(skillFile("a b c d e f"), "brief");
    const seven = parseSkillFile(skillFile("a b c d e f g"), "brief");
    const list = parseSkillFile(skillFile("[a, b]"), "brief");

    expect(six.ok ? six.skill.tools : six.error).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
    expect(seven).toEqual({
      ok: false,
      error: "metadata.tools must list at most 6 tools",
    });
    expect(list).toMatchObject({ ok: false });
  });

  it("rejects metadata.mcp-gateway with a value that is not a boolean", () => {
    const raw = [
      "---",
      "name: brief",
      "description: Create a candidate brief from public engineering signals.",
      "metadata:",
      '  mcp-gateway: "yes"',
      "---",
      "",
      "# Body",
    ].join("\n");

    expect(parseSkillFile(raw, "brief")).toMatchObject({
      ok: false,
      error: expect.stringContaining("metadata.mcp-gateway"),
    });
  });

  it.each(["direct", "deferred"])("reads metadata.exposure %s", (exposure) => {
    const raw = `---\nname: brief\ndescription: Create a brief.\nmetadata:\n  exposure: ${exposure}\n---\n\n# Body`;

    expect(parseSkillFile(raw, "brief")).toMatchObject({
      ok: true,
      skill: { exposure },
    });
  });

  it("rejects another metadata.exposure value", () => {
    const raw =
      "---\nname: brief\ndescription: Create a brief.\nmetadata:\n  exposure: always\n---\n\n# Body";

    expect(parseSkillFile(raw, "brief")).toMatchObject({
      ok: false,
      error: expect.stringContaining("metadata.exposure"),
    });
  });
});
