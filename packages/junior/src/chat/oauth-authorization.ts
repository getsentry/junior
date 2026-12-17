export interface OAuthAuthorizationRequest {
  authorizationUrl: string;
  completionText: string;
  label: string;
  expiresInMs: number;
}

export interface OAuthAuthorization {
  createState: () => Promise<string>;
  deliver: (request: OAuthAuthorizationRequest) => void | Promise<void>;
}

export function authorizationId(args: {
  kind: "mcp" | "plugin";
  provider: string;
  sessionId: string;
}): string {
  return `${args.sessionId}:${args.kind}:${args.provider}`;
}
