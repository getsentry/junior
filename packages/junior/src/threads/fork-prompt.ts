import { eq } from "drizzle-orm";
import type { Platform, SlackLocation } from "@sentry/junior-plugin-api";
import {
  forkSystemPromptUpdate,
  type PromptMode,
  type TurnInputSender,
} from "@/chat/system-prompt-rules";
import { loadForkSourceId } from "@/core/history/base";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { turnBehavior, type TurnBehavior } from "./kind-behavior";
import { locationSchema } from "./location";
import { threadKindOf } from "./sql/thread-row";

export type ForkSource = {
  promptMode: PromptMode;
  platform: Platform;
  slackLocation?: SlackLocation | undefined;
};

export async function loadForkSource(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<ForkSource | undefined> {
  const sourceId = await loadForkSourceId(executor, threadId);
  if (!sourceId) return undefined;
  const [source] = await executor
    .db()
    .select({
      kind: juniorThreads.kind,
      location: juniorThreads.location,
      parentThreadId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, sourceId));
  if (!source) return undefined;
  const { promptMode } = turnBehavior({
    kind: threadKindOf(source.kind, source.parentThreadId),
    hasParent: Boolean(source.parentThreadId),
    personInput: false,
  });
  const location = source.location
    ? locationSchema.parse(source.location)
    : undefined;
  return promptMode !== "child_agent" && location?.provider === "slack"
    ? { promptMode, platform: "slack", slackLocation: location }
    : { promptMode, platform: "local" };
}

export type TurnPrompt = {
  promptMode: PromptMode;
  sender?: TurnInputSender | undefined;
  platform?: Platform | undefined;
  sections: Record<string, string | null>;
  baseSections: Record<string, string>;
};

export function turnPrompt(
  behavior: Pick<TurnBehavior, "promptMode" | "sender">,
  fork: ForkSource | undefined,
): TurnPrompt {
  if (!fork) {
    return {
      promptMode: behavior.promptMode,
      sender: behavior.sender,
      sections: {},
      baseSections: {},
    };
  }
  const update = forkSystemPromptUpdate({
    sourceMode: fork.promptMode,
    sourcePlatform: fork.platform,
    own: behavior,
  });
  return {
    promptMode: fork.promptMode,
    sender: update.sender,
    platform: fork.platform,
    sections: update.sections,
    baseSections: update.base,
  };
}
