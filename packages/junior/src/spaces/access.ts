import type { BaseContext } from "@/base-context";
import { readSpace } from "@/threads/sql/spaces";
import type { Space } from "@/threads/sql/spaces";
import { throwApiError } from "@/operations/http";
import type { SpaceReport } from "./schema/space";

export function spaceReport(space: Space): SpaceReport {
  const { rootThreadId, ...rest } = space;
  return {
    ...rest,
    rootThreadId,
    createdAt: space.createdAt.toISOString(),
    updatedAt: space.updatedAt.toISOString(),
    archivedAt: space.archivedAt?.toISOString() ?? null,
  };
}

export async function requireSpace(
  app: Pick<BaseContext, "sql">,
  viewerUserId: string,
  spaceId: string,
): Promise<Space> {
  const space = await readSpace(app, viewerUserId, spaceId);
  if (!space) throwApiError(404, "Space was not found.");
  return space;
}

export async function requireMemberSpace(
  app: Pick<BaseContext, "sql">,
  viewerUserId: string,
  spaceId: string,
): Promise<Space> {
  const space = await requireSpace(app, viewerUserId, spaceId);
  if (!space.viewerIsMember) {
    throwApiError(403, "Join the Space to change it.");
  }
  return space;
}
