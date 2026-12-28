import type { MemoryRuntimeContext } from "./types";
import type { MemorySubjectType } from "@/db/memory";
import type { MemoryScope } from "@/db/memory";

const PUBLIC_SCOPE_KEY = "public";

export interface ResolvedMemoryScope {
  scope: MemoryScope;
  scopeKey: string;
}

export interface ResolvedMemorySubject {
  subjectKey: string;
  subjectType: Extract<MemorySubjectType, "user" | "conversation">;
}

export const publicMemoryScope: ResolvedMemoryScope = {
  scope: "public",
  scopeKey: PUBLIC_SCOPE_KEY,
};

export function deriveMemorySubject(
  ctx: MemoryRuntimeContext,
  subjectType: Extract<MemorySubjectType, "user" | "conversation">,
): ResolvedMemorySubject {
  if (subjectType === "user") {
    if (!ctx.userId) {
      throw new Error("User memory requires a User.");
    }
    return { subjectType, subjectKey: ctx.userId };
  }
  const subjectKey = ctx.threadId;
  if (!subjectKey) {
    throw new Error("Thread-subject memory requires conversation context.");
  }
  return {
    subjectType,
    subjectKey,
  };
}
