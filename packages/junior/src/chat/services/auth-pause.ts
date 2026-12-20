import * as z from "zod";

export type AuthorizationPauseKind = "mcp" | "plugin";

export const AUTH_WAIT_REASON_PREFIX = "auth:";

export class AuthorizationFlowDisabledError extends Error {
  readonly kind: AuthorizationPauseKind;
  readonly provider: string;

  constructor(kind: AuthorizationPauseKind, provider: string) {
    super(
      `Authorization is required for ${provider}, but this turn cannot start an authorization flow.`,
    );
    this.name = "AuthorizationFlowDisabledError";
    this.kind = kind;
    this.provider = provider;
  }
}

export class AuthRequiredSignal extends Error {
  readonly details: unknown;

  constructor(message: string, details: unknown) {
    super(message);
    this.name = "AuthRequiredSignal";
    this.details = details;
  }
}

const mcpAuthRequiredSchema = z.object({
  mcp_auth_required: z.object({ provider: z.string().min(1) }),
});

export function mcpAuthRequired(provider: string): AuthRequiredSignal {
  return new AuthRequiredSignal("Authorization pending.", {
    mcp_auth_required: { provider },
  });
}

export function mcpAuthRequiredProvider(details: unknown): string | undefined {
  return mcpAuthRequiredSchema.safeParse(details).data?.mcp_auth_required
    .provider;
}
