import type { AuthorizationPauseKind } from "@/chat/services/auth-pause";
import type { ThreadPendingAuthState } from "@/chat/state/thread";

const AUTH_LINK_REUSE_WINDOW_MS = 10 * 60 * 1000;

export function canReusePendingAuthLink(args: {
  kind: AuthorizationPauseKind;
  nowMs?: number;
  pendingAuth?: ThreadPendingAuthState | undefined;
  provider: string;
  actorId: string;
  scope?: string;
  sessionId: string;
}): boolean {
  const { pendingAuth } = args;
  if (!pendingAuth) {
    return false;
  }

  return (
    pendingAuth.kind === args.kind &&
    pendingAuth.provider === args.provider &&
    pendingAuth.actorId === args.actorId &&
    pendingAuth.scope === args.scope &&
    pendingAuth.sessionId === args.sessionId &&
    pendingAuth.linkSentAtMs + AUTH_LINK_REUSE_WINDOW_MS >
      (args.nowMs ?? Date.now())
  );
}
