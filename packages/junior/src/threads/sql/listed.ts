import { and, isNull, not, notInArray, or, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { UNLISTED_KINDS } from "@/threads/kind-behavior";
import { isSpaceRoot } from "@/spaces/tree-space";
import { juniorThreads } from "@/db/schema";

export function topLevelThread(): SQL {
  return isNull(juniorThreads.parentConversationId);
}

export function notSpaceRoot(): SQL {
  return not(isSpaceRoot(juniorThreads));
}

export function listedKind(conversation: { kind: AnyPgColumn }): SQL {
  return or(
    isNull(conversation.kind),
    notInArray(conversation.kind, [...UNLISTED_KINDS]),
  )!;
}

export function listedThread(): SQL {
  return and(topLevelThread(), listedKind(juniorThreads), notSpaceRoot())!;
}
