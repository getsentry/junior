import type { Identity, User } from "@sentry/junior-plugin-api";
import { createMiddleware } from "hono/factory";
import { throwApiError } from "./http";
import type { AuthenticatedApiEnv } from "./route-env";

export const requireViewer = createMiddleware<AuthenticatedApiEnv>(
  async (context, next) => {
    if (!context.get("viewer")) {
      throwApiError(401, "Authentication required.");
    }
    await next();
  },
);

export function assertAdmin(viewer: Pick<User, "isAdmin">): void {
  if (viewer.isAdmin !== true) {
    throwApiError(403, "Only admins can do this.");
  }
}

export const requireAdmin = createMiddleware<AuthenticatedApiEnv>(
  async (context, next) => {
    const viewer = context.get("viewer");
    if (!viewer) {
      throwApiError(401, "Authentication required.");
    }
    assertAdmin(viewer);
    await next();
  },
);

export type ViewerIdentity = Pick<
  Identity,
  | "displayName"
  | "handle"
  | "provider"
  | "providerSubjectId"
  | "providerTenantId"
> & { id?: string };

export type Viewer = {
  identities: readonly ViewerIdentity[];
  location?: { platform: "slack"; teamId: string; channelId: string };
};
