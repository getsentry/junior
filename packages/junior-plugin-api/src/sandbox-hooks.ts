/**
 * Contexts of the hooks that prepare the Sandbox and the env of each
 * command run in it.
 */
import type { Actor, Identity, PluginContext, User } from "./context";
import type { PluginEnv, PluginSandbox } from "./tools";

/**
 * Complete Workspace repository preparation after credential egress is
 * removed.
 */
export type WorkspaceFinalize = () => Promise<void> | void;

/**
 * Provider-owned, repeatable repository preparation for a Workspace Sandbox.
 * Implementations should refresh complete checkouts and replace missing or
 * partial ones.
 */
export interface WorkspacePrepareHookContext extends PluginContext {
  repos: Array<{
    path: string;
    repo: string;
  }>;
  sandbox: PluginSandbox;
}

export interface SandboxPrepareHookContext extends PluginContext {
  actor?: Actor | undefined;
  sandbox: PluginSandbox;
}

/**
 * Context for the env of each command that Junior runs in the Sandbox for
 * the Actor: `bash`, and core tool steps such as an artifact's commit.
 * Setup commands, such as Workspace scripts, never get it.
 */
export interface CommandEnvHookContext extends PluginContext {
  env: PluginEnv;
  /** The Thread that runs the command. Unset outside a Turn. */
  threadId?: string;
  /** Same directory as `PluginSandbox.juniorRoot` from `sandboxPrepare`. */
  juniorRoot: string;
  actor?: Actor | undefined;
  /** Everyone who gave the run instructions so far. */
  actors?: Actor[];
  /** Resolve the current actor's stored identity and linked user. */
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
  };
}
