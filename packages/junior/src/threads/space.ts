import type { User } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import { readSpace } from "@/threads/sql/spaces";
import type { Space } from "@/threads/sql/spaces";
import { throwApiError } from "@/operations/http";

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
