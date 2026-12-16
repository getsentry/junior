import type {
  SandboxEgressAuthRequiredSignal,
  SandboxEgressPermissionDeniedSignal,
} from "@/chat/sandbox/egress/schemas";

export const SANDBOX_EGRESS_AUTH_REQUIRED_MARKER = "junior-auth-required";

export interface SandboxEgressSignalWindow {
  endedAtMs: number;
  startedAtMs: number;
}

export interface SandboxEgressSignals {
  authRequired?: SandboxEgressAuthRequiredSignal;
  permissionDenied?: SandboxEgressPermissionDeniedSignal;
}

export interface SandboxEgressSignalTransport {
  read: (
    credentialToken: string,
    window: SandboxEgressSignalWindow,
  ) => Promise<SandboxEgressSignals>;
}
