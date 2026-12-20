export interface OAuthAuthorizationRequest {
  authorizationUrl: string;
  completionText: string;
  label: string;
  expiresInMs: number;
}

export type OAuthCallbackRoute = "gateway" | "loopback";

export interface OAuthAuthorization {
  callback: OAuthCallbackRoute;
  createState: () => Promise<string>;
  deliver: (
    request: OAuthAuthorizationRequest,
    target: { kind: "mcp" | "plugin"; provider: string },
  ) => void | Promise<void>;
}

export function authorizationId(args: {
  kind: "mcp" | "plugin";
  provider: string;
  sessionId: string;
}): string {
  return `${args.sessionId}:${args.kind}:${args.provider}`;
}
