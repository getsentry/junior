import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkToolAnnotationSource,
  checkToolDefinitionSource,
  duplicateSlotErrors,
  toolTableSlots,
} from "./check-tool-annotations.mjs";

describe("checkToolAnnotationSource", () => {
  it("accepts complete behavioral hints", () => {
    const errors = checkToolAnnotationSource(`
      zodTool({
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
          readOnlyHint: true,
        },
      });
    `);

    assert.deepEqual(errors, []);
  });

  it("rejects missing and inconsistent hints", () => {
    const errors = checkToolAnnotationSource(`
      definePluginTool({
        annotations: {
          destructiveHint: true,
          readOnlyHint: true,
        },
      });
    `);

    assert.deepEqual(errors, [
      "tool.ts:2: repo tool annotations missing idempotentHint, openWorldHint",
      "tool.ts:2: read-only tools cannot declare destructiveHint: true",
    ]);
  });

  it("accepts the hints of an operation and requires openWorldHint", () => {
    const errors = checkToolAnnotationSource(`
      zodToolDefinition({
        annotations: { ...operation.annotations, openWorldHint: false },
      });
      zodToolDefinition({ annotations: { ...operation.annotations } });
    `);

    assert.deepEqual(errors, [
      "tool.ts:5: repo tool annotations missing openWorldHint",
    ]);
  });

  it("rejects omitted annotations", () => {
    const errors = checkToolAnnotationSource(
      `zodTool({ description: "demo" });`,
    );

    assert.deepEqual(errors, [
      "tool.ts:1: repo tool must declare annotations with destructiveHint, idempotentHint, openWorldHint, readOnlyHint",
    ]);
  });

  it("checks static definitions and accepts tools built from them", () => {
    const errors = checkToolAnnotationSource(`
      const pingToolDefinition = zodToolDefinition({ description: "demo" });
      zodTool({ ...pingToolDefinition, execute() {} });
      definePluginTool(pluginToolDefinitions.ping);
      zodTool({ ...options, execute() {} });
    `);

    assert.deepEqual(errors, [
      "tool.ts:2: repo tool must declare annotations with destructiveHint, idempotentHint, openWorldHint, readOnlyHint",
      "tool.ts:4: repo tool definition must use an object literal",
      "tool.ts:5: repo tool must declare annotations with destructiveHint, idempotentHint, openWorldHint, readOnlyHint",
    ]);
  });
});

describe("checkToolDefinitionSource", () => {
  const runBuilt = new Set(["loadSkill"]);

  it("rejects an inline description in zodTool", () => {
    const errors = checkToolDefinitionSource(
      `export function createPingTool() {
        return zodTool({ description: "demo", execute() {} });
      }`,
      "tool.ts",
      runBuilt,
    );

    assert.deepEqual(errors, [
      "tool.ts:2: description must come from the static tool registry; a run-built tool factory needs @runBuilt <tool>",
    ]);
  });

  it("accepts inline fields in definePluginTool", () => {
    const errors = checkToolDefinitionSource(
      `definePluginTool({ description: "demo", inputSchema: schema });`,
      "tool.ts",
      runBuilt,
    );

    assert.deepEqual(errors, []);
  });

  it("accepts a definition spread from the registry", () => {
    const errors = checkToolDefinitionSource(
      `zodTool({ ...pingToolDefinition, execute() {} });`,
      "tool.ts",
      runBuilt,
    );

    assert.deepEqual(errors, []);
  });

  it("accepts inline fields in a factory tagged with a run-built tool", () => {
    const errors = checkToolDefinitionSource(
      `/**
       * Build loadSkill for this run's skills.
       *
       * @runBuilt loadSkill
       */
      export function createLoadSkillTool(skills) {
        return zodTool({ description: render(skills), inputSchema: schema });
      }`,
      "tool.ts",
      runBuilt,
    );

    assert.deepEqual(errors, []);
  });

  it("rejects a tag that names a static tool", () => {
    const errors = checkToolDefinitionSource(
      `/** @runBuilt bash */
      export function createBashTool() {
        return zodTool({ description: "demo", execute() {} });
      }`,
      "tool.ts",
      runBuilt,
    );

    assert.deepEqual(errors, [
      "tool.ts:3: @runBuilt bash is not a run-built tool",
    ]);
  });
});

describe("toolTableSlots", () => {
  it("reads the slots of a tool table", () => {
    const slots = toolTableSlots(`
      export const fileTools = toolTable<AppContext>({
        loadSkill: runBuiltTool((run) => createLoadSkillTool(run)),
        bash: staticTool(bashToolDefinition, () => createBashTool()),
        localSendFiles: runBuiltTool(build, { name: "sendFiles" }),
      });
    `);

    assert.deepEqual(slots, [
      { key: "loadSkill", name: "loadSkill", runBuilt: true },
      { key: "bash", name: "bash", runBuilt: false },
      { key: "localSendFiles", name: "sendFiles", runBuilt: true },
    ]);
  });
});

describe("duplicateSlotErrors", () => {
  it("reports a slot that two tables have", () => {
    assert.deepEqual(
      duplicateSlotErrors([
        { filePath: "a.ts", key: "bash" },
        { filePath: "a.ts", key: "readFile" },
        { filePath: "b.ts", key: "bash" },
      ]),
      ["b.ts: another tool table already has bash"],
    );
  });
});
