// The provider cached a fork's inherited history after its source's tools and
// system prompt. So every fork, such as a Quick question or a fork child
// agent, gets its source's system prompt for its whole life. A later system
// message updates the sections where its own rules differ.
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
import { threadKindFromRow } from "./sql/thread-row";

/** The system prompt that a fork gets from its source. */
export type ForkSource = {
  promptMode: PromptMode;
  platform: Platform;
  /** The source's Slack Location when its system prompt is Slack's. */
  slackLocation?: SlackLocation | undefined;
};

/**
 * The Prompt mode and platform of the source that a Conversation was forked
 * from, or undefined when it is not a fork.
 */
export async function loadForkSource(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<ForkSource | undefined> {
  const sourceId = await loadForkSourceId(executor, conversationId);
  if (!sourceId) return undefined;
  const [source] = await executor
    .db()
    .select({
      kind: juniorThreads.kind,
      location: juniorThreads.location,
      parentConversationId: juniorThreads.parentConversationId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, sourceId));
  if (!source) return undefined;
  // Every sender of a kind gets the same Prompt mode.
  const { promptMode } = turnBehavior({
    kind: threadKindFromRow(source),
    hasParent: Boolean(source.parentConversationId),
    personInput: false,
  });
  const location = source.location
    ? locationSchema.parse(source.location)
    : undefined;
  // A child agent's system prompt is always local, as `promptPlatform` says.
  return promptMode !== "child_agent" && location?.provider === "slack"
    ? { promptMode, platform: "slack", slackLocation: location }
    : { promptMode, platform: "local" };
}

/** The system prompt of one Turn. */
export type TurnPrompt = {
  promptMode: PromptMode;
  /** The sender that `<turn-input>` states. */
  sender?: TurnInputSender | undefined;
  /** Set for a fork: the platform of its source's system prompt. */
  platform?: Platform | undefined;
  /** For `systemSectionsUpdate`: a fork's update to its system prompt. */
  sections: Record<string, string | null>;
  /** The system prompt sections that `sections` update. */
  baseSections: Record<string, string>;
};

/** Return the system prompt of a Turn with `behavior`, in a fork or not. */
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
