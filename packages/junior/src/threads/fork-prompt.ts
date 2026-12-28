import { eq } from "drizzle-orm";
import type { SlackLocation } from "@sentry/junior-plugin-api";
import type { PromptMode } from "@/chat/system-prompt-rules";
import { loadModelSession } from "@/core/history/base";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { locationSchema } from "@/records/location";

export async function loadForkPromptLocation(
  executor: JuniorSqlDatabase,
  threadId: string,
  promptMode: PromptMode,
): Promise<SlackLocation | undefined> {
  if (promptMode !== "conversation") return undefined;
  const session = await loadModelSession(executor, threadId);
  if (session === threadId) return undefined;
  const [source] = await executor
    .db()
    .select({ location: juniorThreads.location })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, session));
  const location = source?.location
    ? locationSchema.parse(source.location)
    : undefined;
  return location?.provider === "slack" ? location : undefined;
}
