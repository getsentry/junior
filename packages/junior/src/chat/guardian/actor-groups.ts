import type { AppContext } from "@/app/context-types";
import { findSlackUserPrimaryEmail } from "@/chat/identities/sql";
import { logWarn } from "@/chat/logging";
import type { ToolActionProposal } from "@/chat/guardian/proposal";
import { currentAuthor } from "@/chat/guardian/request";
import { findDirectoryGroupMembership } from "@/directory-groups/sql";

export async function actorInCredentialProbingGroup(
  app: Pick<AppContext, "config" | "sql">,
  context: ToolActionProposal["context"],
): Promise<boolean> {
  const groups = app.config.trust.credentialProbingGroups;
  if (groups.length === 0) return false;
  const { actor } = context;
  if (
    context.watch ||
    actor.platform !== "slack" ||
    currentAuthor(context) !== "person"
  ) {
    return false;
  }
  const email = await findSlackUserPrimaryEmail(app.sql, {
    slackTeamId: actor.teamId,
    slackUserId: actor.userId,
  });
  if (!email) return false;
  const membership = await findDirectoryGroupMembership(app.sql.db(), {
    email,
    groups,
    nowMs: Date.now(),
  });
  if (membership === "no_fresh_sync") {
    logWarn("guardian.credential_probing_group.no_fresh_sync", {
      "app.reason": membership,
    });
  }
  return membership === "member";
}
