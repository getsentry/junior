import type { ObjectCardsContext } from "@/chat/object-cards/context";
import { and, eq } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import { logException } from "@/chat/logging";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { saveArtifactDraft } from "./checkout";
import { recordArtifactDraft } from "./publish-store";
import { artifactToolConfig } from "./tool-support";

export async function saveArtifactDrafts(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "coreRegistrations">,
  threadId: string,
  sandbox: Pick<AgentSandbox, "runActorCommand" | "sandboxRef" | "workspace">,
): Promise<void> {
  const sandboxId = sandbox.sandboxRef()?.id;
  if (!sandboxId || !artifactToolConfig(app)) return;
  const previews = await app.sql
    .db()
    .select({
      checkoutPath: juniorArtifactPreviews.checkoutPath,
      slug: juniorArtifactPreviews.slug,
    })
    .from(juniorArtifactPreviews)
    .where(
      and(
        eq(juniorArtifactPreviews.threadId, threadId),
        eq(juniorArtifactPreviews.sandboxId, sandboxId),
      ),
    );
  for (const { checkoutPath, slug } of previews) {
    if (!checkoutPath) continue;
    try {
      // oxlint-disable-next-line no-await-in-loop
      const draft = await saveArtifactDraft(sandbox, checkoutPath, slug);
      // oxlint-disable-next-line no-await-in-loop
      if (draft) await recordArtifactDraft(app.sql, slug, draft);
    } catch (error) {
      logException(error, "artifact.draft_save_failed", {
        "app.artifact.slug": slug,
      });
    }
  }
}
