import type { Identity } from "@sentry/junior-plugin-api";
import { createMiddleware } from "hono/factory";
import { throwApiError } from "./http";
import type { AuthenticatedApiEnv } from "./route";

/** Require a viewer and refine later Hono handlers to authenticated context. */
export const requireViewer = createMiddleware<AuthenticatedApiEnv>(
  async (context, next) => {
    if (!context.get("viewer")) {
      throwApiError(401, "Authentication required.");
    }
    await next();
  },
);

/** Require a Junior admin viewer. */
export const requireAdmin = createMiddleware<AuthenticatedApiEnv>(
  async (context, next) => {
    const viewer = context.get("viewer");
    if (!viewer) {
      throwApiError(401, "Authentication required.");
    }
    if (viewer.isAdmin !== true) {
      throwApiError(403, "Only admins can do this.");
    }
    await next();
  },
);

/**
 * One provider account of the viewer. A stored Identity has an `id`. A tool
 * call also adds the account of its Actor, which can have no stored Identity.
 */
export type ViewerIdentity = Pick<
  Identity,
  | "displayName"
  | "handle"
  | "provider"
  | "providerSubjectId"
  | "providerTenantId"
> & { id?: string };

/**
 * The person who runs an operation. REST and MCP pass the signed-in User. An
 * agent Turn passes its Actor's accounts and the Slack channel or DM of its
 * Location, which can grant access to work tied to that channel.
 */
export type Viewer = {
  identities: readonly ViewerIdentity[];
  location?: { platform: "slack"; teamId: string; channelId: string };
};
