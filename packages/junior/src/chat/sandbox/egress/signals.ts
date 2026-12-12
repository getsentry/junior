import type {
  SandboxEgressAuthRequiredSignal,
  SandboxEgressPermissionDeniedSignal,
} from "@/chat/sandbox/egress/schemas";

/** Starts the body of the egress proxy's response for a missing credential. */
export const SANDBOX_EGRESS_AUTH_REQUIRED_MARKER = "junior-auth-required";

/** When one sandbox command ran, in epoch milliseconds. */
export interface SandboxEgressSignalWindow {
  endedAtMs: number;
  startedAtMs: number;
}

/** The egress signals that one sandbox command gets. */
export interface SandboxEgressSignals {
  authRequired?: SandboxEgressAuthRequiredSignal;
  permissionDenied?: SandboxEgressPermissionDeniedSignal;
}

/** Authenticated transport for signal state owned by another Junior process. */
export interface SandboxEgressSignalTransport {
  read: (
    credentialToken: string,
    window: SandboxEgressSignalWindow,
  ) => Promise<SandboxEgressSignals>;
}
