import type { AppContext } from "@/app/context-types";
import { readSpace, type Space } from "@/spaces/store";
import { throwApiError } from "@/api/http";
import type { SpaceReport } from "./schema/space";

/** Write one Space as the API reports it. */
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

/**
 * Return the Space that the viewer reads, or a 404. A private Space is a 404
 * to a person who is not a member, so the error does not show it exists.
 */
export async function requireSpace(
  app: Pick<AppContext, "sql">,
  viewerUserId: string,
  spaceId: string,
): Promise<Space> {
  const space = await readSpace(app, viewerUserId, spaceId);
  if (!space) throwApiError(404, "Space was not found.");
  return space;
}

/**
 * Return the Space that the viewer changes. Anyone can read a public Space,
 * but only members change a Space.
 */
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
