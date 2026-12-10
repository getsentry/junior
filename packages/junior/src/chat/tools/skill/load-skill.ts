import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { loadSkillResult } from "@/chat/skill-load";
import type { Skill, SkillMetadata } from "@/chat/skills";
import type { AppContext } from "@/app/context-types";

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
      "Load a skill by name for this turn. The result includes working_directory; resolve skill paths there and run skill-owned bash commands from there or with absolute paths. When the skill instructions name an MCP provider, use searchMcpTools before callMcpTool. Use when a request clearly matches a known skill.",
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
      return result;
    },
  });
}
