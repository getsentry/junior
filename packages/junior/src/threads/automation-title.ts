import {
  automationTaskDescription,
  automationTaskSchema,
} from "@/db/automation-task";
import { fallbackShortTitle } from "@/threads/short-title";

export function taskDisplayTitle(
  title: string | undefined,
  instruction: string,
  fallback: string,
): string {
  const stored = title?.trim();
  if (stored) return stored;
  return fallbackShortTitle(instruction, fallback);
}

export function collectionRowTitle(row: {
  kind: "event" | "scheduled";
  task: unknown;
  title: string | null;
}): string {
  return taskDisplayTitle(
    row.title ?? undefined,
    automationTaskDescription(automationTaskSchema.parse(row.task)),
    `Untitled ${row.kind} automation`,
  );
}
