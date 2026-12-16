import type { AppContext } from "@/app/context-types";
import type { PluginEventDeclaration } from "@sentry/junior-plugin-api";
import type { Watch } from "@/chat/events/store";
import { readThreadLineage } from "@/threads/lineage";

export async function isChildAgent(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<boolean> {
  const lineage = await readThreadLineage(app, threadId);
  return Boolean(lineage.at(-1)?.parentConversationId);
}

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
