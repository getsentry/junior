/**
 * Unpublished drafts of artifacts. When a Turn ends, each artifact checkout
 * that it previewed in its sandbox saves its uncommitted changes as a commit
 * on `refs/drafts/<slug>` on origin, so they outlive the sandbox.
 * `updateArtifactBranch` applies a draft, and a publish deletes it. The
 * database keeps the newest draft, so the dashboard can offer to publish it.
 */
import { and, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import { logException } from "@/chat/logging";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { saveArtifactDraft } from "./checkout";
import { recordArtifactDraft } from "./publish-store";
import { artifactToolConfig } from "./tool-support";

/**
 * Save the drafts of the artifacts that the Conversation previews in this
 * sandbox. Runs when a Turn ends with a text reply. A failure is logged, and
 * the Turn goes on: the changes stay in the sandbox for the next Turn.
 */
export async function saveArtifactDrafts(
  app: Pick<AppContext, "config" | "sql">,
  conversationId: string,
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
        eq(juniorArtifactPreviews.conversationId, conversationId),
        eq(juniorArtifactPreviews.sandboxId, sandboxId),
      ),
    );
  for (const { checkoutPath, slug } of previews) {
    if (!checkoutPath) continue;
    try {
      // Each push waits for the one before it.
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
