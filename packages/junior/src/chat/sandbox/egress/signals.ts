import type {
  SandboxEgressAuthRequiredSignal,
  SandboxEgressPermissionDeniedSignal,
} from "@/chat/sandbox/egress/schemas";

export const SANDBOX_EGRESS_AUTH_REQUIRED_MARKER = "junior-auth-required";

export interface SandboxEgressSignalTransport {
  clear: (credentialToken: string) => Promise<void>;
  consume: (credentialToken: string) => Promise<{
    authRequired?: SandboxEgressAuthRequiredSignal;
    permissionDenied?: SandboxEgressPermissionDeniedSignal;
  }>;
}
