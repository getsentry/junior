import type { AppContext } from "@/app/context-types";
import type { PluginEventDeclaration } from "@sentry/junior-plugin-api";
import type { Watch } from "@/chat/events/store";
import { readThreadLineage } from "@/threads/lineage";

/**
 * Whether a Conversation is a child agent now. A root can become a Space
 * root's child after it creates a Watch, so read this when an Event arrives
 * or a Watch is reported, not when the Watch is created.
 */
export async function isChildAgent(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const lineage = await readThreadLineage(app, conversationId);
  return Boolean(lineage.at(-1)?.parentConversationId);
}

/**
 * The Quiet Events that a Watch delivers quietly. A child agent reports to
 * its parent only when a Turn ends, so on its Watch an event type that the
 * source declares terminal, such as a merge, starts a Turn. Event delivery
 * and Watch reports both use this, so they agree.
 */
export function deliveredQuietEvents(
  watch: Pick<Watch, "quietEvents">,
  declarations:
    | Readonly<Record<string, Pick<PluginEventDeclaration, "terminal">>>
    | undefined,
  child: boolean,
): string[] {
  const quiet = watch.quietEvents ?? [];
  return child
    ? quiet.filter((eventType) => !declarations?.[eventType]?.terminal)
    : [...quiet];
}
