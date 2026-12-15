import * as z from "zod";

export const automationSkillNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use a skill name, such as tpm.");

export const automationTaskTextSchema = z
  .string()
  .trim()
  .min(1, "Write at least one word.")
  .max(4000);

export const automationTaskSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("instruction"),
      instruction: automationTaskTextSchema.describe(
        "What each run does, in plain words.",
      ),
    })
    .strict(),
  z
    .object({
      kind: z.literal("skill"),
      skill: automationSkillNameSchema.describe(
        "Name of the installed skill that each run invokes.",
      ),
      context: automationTaskTextSchema
        .optional()
        .describe(
          "What the skill needs beyond its own steps. Absent when it needs nothing more.",
        ),
    })
    .strict(),
]);

export type AutomationTask = z.output<typeof automationTaskSchema>;

export function automationTaskText(task: AutomationTask): string | undefined {
  return task.kind === "instruction" ? task.instruction : task.context;
}

export function automationTaskDescription(task: AutomationTask): string {
  if (task.kind === "instruction") return task.instruction;
  return task.context
    ? `Run the ${task.skill} skill. ${task.context}`
    : `Run the ${task.skill} skill.`;
}

export function automationTaskColumns(task: AutomationTask) {
  return task.kind === "instruction"
    ? { instruction: task.instruction, skill: null }
    : { instruction: null, skill: task.skill };
}
