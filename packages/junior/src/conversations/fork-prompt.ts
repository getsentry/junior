// The provider cached a root fork's inherited history after its source's
// tools and system prompt. A root fork, such as a Quick question, runs on the
// web, so for a Slack source it lists the source's Slack tools, disabled, and
// gets the Slack system prompt while it reads its History base. A system
// prompt section after the history says that it replies on the web.
import { eq } from "drizzle-orm";
import type { SlackLocation } from "@sentry/junior-plugin-api";
import type { PromptMode } from "@/chat/system-prompt-rules";
import { loadModelSession } from "@/core/history/base";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorConversations } from "@/db/schema";
import { locationSchema } from "./location";

/**
 * The Slack Location of the source whose tools and system prompt a root fork
 * gets, or undefined. A fork child agent keeps its own Prompt mode.
 */
export async function loadForkPromptLocation(
  executor: JuniorSqlDatabase,
  conversationId: string,
  promptMode: PromptMode,
): Promise<SlackLocation | undefined> {
  if (promptMode !== "conversation") return undefined;
  const session = await loadModelSession(executor, conversationId);
  if (session === conversationId) return undefined;
  const [source] = await executor
    .db()
    .select({ location: juniorConversations.location })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, session));
  const location = source?.location
    ? locationSchema.parse(source.location)
    : undefined;
  return location?.provider === "slack" ? location : undefined;
}
