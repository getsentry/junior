import type { User } from "@sentry/junior-plugin-api";
import { canMoveToSpace } from "@/threads/kind-behavior";
import type { AppContext } from "@/app/context-types";
import type { BaseContext } from "@/base-context";
import { getSpaceRoot } from "@/threads/sql/spaces";
import { runBestEffort } from "@/chat/logging";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { postSlackMovedNotice } from "@/chat/slack/detach-notice";
import { setThreadSpace } from "@/threads/sql/thread-space";
import { readSpace } from "@/threads/sql/spaces";
import type { Space } from "@/threads/sql/spaces";
import { throwApiError } from "@/operations/http";
import type { SpaceRefReport } from "@/threads/schema/space-ref";
import { readThreadAccessFromSql } from "./access";

export async function requireSpaceForWork(
  app: Pick<BaseContext, "sql">,
  viewer: User,
  spaceId: string,
): Promise<Space> {
  const space = await readSpace(app, viewer.id, spaceId);
  if (!space) throwApiError(404, "Space was not found.");
  if (space.archivedAt) {
    throwApiError(409, "Restore the Space before you add work to it.");
  }
  if (!space.viewerIsMember) {
    throwApiError(403, "Join the Space to add work to it.");
  }
  return space;
}

export async function setThreadSpaceForViewer(
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state" | "stores">,
  viewer: User,
  threadId: string,
  body: { spaceId: string | null },
): Promise<{ space: SpaceRefReport | null }> {
  const [conversation, access] = await Promise.all([
    app.stores.threads.get({ threadId }),
    readThreadAccessFromSql(app.sql.db(), [threadId], viewer).then((byId) =>
      byId.get(threadId),
    ),
  ]);
  if (!conversation || !access?.isParticipant) {
    throwApiError(404, "Thread not found.");
  }
  if (!canMoveToSpace(conversation)) {
    throwApiError(
      409,
      "Only a top-level conversation moves. A child agent is in the Space of its root.",
    );
  }
  const currentSpaceId = conversation.spaceId ?? null;
  const target = body.spaceId
    ? await requireSpaceForWork(app, viewer, body.spaceId)
    : undefined;
  const response = {
    space: target ? { id: target.id, name: target.name } : null,
  };
  if (body.spaceId === currentSpaceId) return response;
  if (currentSpaceId) {
    const source = await readSpace(app, viewer.id, currentSpaceId);
    if (source && !source.viewerIsMember) {
      throwApiError(403, "Join the Space that it is in to move it.");
    }
  }
  const root = target ? await getSpaceRoot(app, target.id) : undefined;
  const refusal = await setThreadSpace(
    app,
    threadId,
    target && root ? { rootThreadId: root.threadId, spaceId: target.id } : null,
    currentSpaceId,
  );
  if (refusal === "not_found") throwApiError(404, "Thread not found.");
  if (refusal === "moved") {
    throwApiError(409, "It moved to another Space. Reload and try again.");
  }
  if (refusal === "private") {
    throwApiError(409, "Only a public conversation can move.");
  }
  if (refusal === "private_space") {
    throwApiError(409, "A conversation can't move into a private Space.");
  }
  const location = conversation.location;
  if (location?.provider === "slack") {
    await runBestEffort(
      () =>
        runWithSlackInstallation(app, {
          adapter: app.slackAdapter(),
          installation: { teamId: location.teamId },
          task: () => postSlackMovedNotice(app, { threadId, location }),
        }),
      "conversation.moved_notice.failed",
      { "app.conversation.id": threadId },
    );
  }
  return response;
}
