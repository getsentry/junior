import * as z from "zod";
import { logWarn } from "@/chat/logging";
import { effectiveToolExposure } from "@/chat/tool-exposure";
import { catalogToolEntry } from "@/chat/tool-support/catalog-search";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { loadSkillResult } from "@/chat/skill-load";
import type { Skill, SkillMetadata } from "@/chat/skills";
import type { AppContext } from "@/app/context-types";

// The entries of the catalog tools that the skill lists and this Turn can
// call. A direct tool is left out, because the model has its schema. The
// list never grants a tool: a disabled tool, or one that the Turn does not
// have, is left out too.
function skillToolEntries(
  skill: Skill,
  catalogTools: Record<string, AnyToolDefinition>,
) {
  return (skill.tools ?? []).flatMap((name) => {
    const definition = catalogTools[name];
    if (!definition) {
      logWarn("skill.tool.not_found", {
        "app.skill.name": skill.name,
        "gen_ai.tool.name": name,
      });
      return [];
    }
    return effectiveToolExposure(definition) === "direct" ||
      definition.disabledReason
      ? []
      : [catalogToolEntry(name, definition, { source: false, schema: true })];
  });
}

/**
 * Create the tool that loads skill instructions for the current turn.
 *
 * @runBuilt loadSkill
 */
export function createLoadSkillTool(
  app: Pick<AppContext, "catalog">,
  availableSkills: SkillMetadata[],
  options?: {
    onSkillLoaded?: ((skill: Skill) => void | Promise<void>) | undefined;
    /** The Turn's catalog tools, read when a skill loads. */
    catalogTools?: (() => Record<string, AnyToolDefinition>) | undefined;
  },
) {
  return zodTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description:
      "Load a skill by name for this turn. The result includes working_directory; resolve skill paths there and run skill-owned bash commands from there or with absolute paths. Use when a request clearly matches a known skill.",
    inputSchema: z.object({
      skill_name: z
        .string()
        .min(1)
        .describe("Skill name to load, without the leading `$`."),
    }),
    outputSchema: juniorToolOutputSchema,
    execute: async ({ skill_name }) => {
      const { result, skill } = await loadSkillResult(
        app,
        availableSkills,
        skill_name,
      );
      await options?.onSkillLoaded?.(skill);
      const tools =
        skill.tools && options?.catalogTools
          ? skillToolEntries(skill, options.catalogTools())
          : [];
      return tools.length > 0 ? { ...result, tools } : result;
    },
  });
}
