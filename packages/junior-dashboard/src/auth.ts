import {
  isAllowedDomain,
  isInAllowedGroups,
  parseEmail,
} from "@sentry/junior/api";
import { dashboardSessionSchema } from "./api/schema";
import type { DashboardSession } from "./api/schema";

export type { DashboardSession };

export interface DashboardAuth {
  handler(request: Request): Promise<Response>;
  getSession(request: Request): Promise<DashboardSession | null>;
  signInWithGoogle(
    request: Request,
    callbackURL: string,
    errorCallbackURL: string,
  ): Promise<Response>;
}

export function dashboardBearerToken(request: Request): string | undefined {
  const authorization = request.headers.get("authorization");
  if (!authorization) return undefined;
  return /^Bearer ([^\s]+)$/.exec(authorization)?.[1];
}

export function dashboardBearerSession(email: string): DashboardSession {
  return { user: { email, emailVerified: true } };
}

export async function dashboardSessionIsAuthorized(
  app: Parameters<typeof isInAllowedGroups>[0],
  session: DashboardSession,
  allowedDomains: string[],
): Promise<boolean> {
  const email = parseEmail(session.user.email);
  return (
    session.user.emailVerified === true &&
    email !== undefined &&
    isAllowedDomain(email.domain, { allowedDomains, ifNoDomains: "deny" }) &&
    (await isInAllowedGroups(app, email.email))
  );
}

export function verifiedDashboardSessionEmail(
  session: DashboardSession,
): string | undefined {
  if (session.user.emailVerified !== true) return undefined;
  const email = session.user.email.trim().toLowerCase();
  return email || undefined;
}

export function sanitizeDashboardSession(
  session: DashboardSession,
): DashboardSession {
  const { email, emailVerified, name } = session.user;
  return dashboardSessionSchema.parse({
    user: {
      email,
      emailVerified,
      name,
    },
  });
}
