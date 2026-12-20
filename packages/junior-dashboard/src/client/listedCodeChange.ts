import type { CodeChangeSize } from "@sentry/junior-plugin-api";

import type { ListedObject } from "./display-text/DisplayText";

export function listedChangeSize(
  listed: ListedObject,
): CodeChangeSize | undefined {
  const facts = listed.card?.facts;
  if (facts?.type !== "code_change") return undefined;
  const sized =
    facts.additions !== undefined ||
    facts.deletions !== undefined ||
    facts.changedFiles !== undefined;
  return sized ? facts : undefined;
}

export function listedDraft(listed: ListedObject): boolean {
  return listed.card?.status === "draft";
}
