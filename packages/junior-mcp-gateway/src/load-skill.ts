import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { McpGateway, Skill } from "./gateway";
import { errorResult, textResult } from "./tool-result";

export const LOAD_SKILL = "load_skill";

const inputSchema = z.object({
  name: z.string(),
  file: z.string().optional(),
});

export function loadSkillTool(skills: Skill[]): Tool {
  return {
    name: LOAD_SKILL,
    description: [
      "Read how this company uses a tool before you use it.",
      ...skills.map((skill) => `- ${skill.name}: ${skill.description}`),
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", enum: skills.map((skill) => skill.name) },
        file: {
          type: "string",
          description:
            "A file that the skill links to, such as references/api.md",
        },
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
}

export async function callLoadSkill(
  skills: McpGateway["skills"],
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const input = inputSchema.safeParse(args);
  if (!input.success) return errorResult(z.prettifyError(input.error));
  const { name, file } = input.data;
  const text = await skills.read(name, file);
  return text === undefined
    ? errorResult(`No such skill file: ${file ? `${name}/${file}` : name}`)
    : textResult(text);
}
