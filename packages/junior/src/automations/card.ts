import * as z from "zod";

export const automationCardSchema = z
  .object({
    kind: z.literal("automation"),
    id: z.string().min(1),
    title: z.string().min(1).max(160),
    url: z.string().url().nullable(),
    instruction: z.string().max(4000),
    trigger: z.string().min(1),
    warning: z.string().nullable(),
  })
  .strict();

export type AutomationCard = z.output<typeof automationCardSchema>;

export function automationCardText(card: AutomationCard): string {
  return [
    card.title,
    card.warning,
    card.trigger,
    card.instruction,
    card.url,
    `Automation ID: ${card.id}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function automationCardStatus(automation: {
  status: string;
  statusReason?: string | null | undefined;
  triggerProblems?: readonly string[] | undefined;
}): { status: string; warning: string | undefined } {
  const problems = automation.triggerProblems ?? [];
  const warning = [
    automation.status === "blocked"
      ? (automation.statusReason ?? "This automation is blocked.")
      : undefined,
    problems.length > 0
      ? ["Trigger unavailable.", ...problems].join(" ")
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    status:
      automation.status === "active" && problems.length > 0
        ? "unavailable"
        : automation.status,
    warning: warning || undefined,
  };
}
