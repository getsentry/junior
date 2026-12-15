export interface SandboxRef {
  id: string;
  profileHash?: string;
  workspaceId?: string;
  toolSession?: { sandboxId: string; sessionId: string };
}
