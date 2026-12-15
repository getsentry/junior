import type { AppContext } from "@/app/context-types";
import { readSpace, type Space } from "@/spaces/store";
import { throwApiError } from "@/api/http";
import type { SpaceReport } from "./schema/space";

export function spaceReport(space: Space): SpaceReport {
  const { rootConversationId, ...rest } = space;
  return {
    ...rest,
    rootThreadId: rootConversationId,
    createdAt: space.createdAt.toISOString(),
    updatedAt: space.updatedAt.toISOString(),
    archivedAt: space.archivedAt?.toISOString() ?? null,
  };
}

export async function requireSpace(
  app: Pick<AppContext, "sql">,
  viewerUserId: string,
  spaceId: string,
): Promise<Space> {
  const space = await readSpace(app, viewerUserId, spaceId);
  if (!space) throwApiError(404, "Space was not found.");
  return space;
}

export async function requireMemberSpace(
  app: Pick<AppContext, "sql">,
  viewerUserId: string,
  spaceId: string,
): Promise<Space> {
  const space = await requireSpace(app, viewerUserId, spaceId);
  if (!space.viewerIsMember) {
    throwApiError(403, "Join the Space to change it.");
  }
  return space;
}
