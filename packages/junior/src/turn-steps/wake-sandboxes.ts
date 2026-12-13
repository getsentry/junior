// The agent sandbox of each Turn in one wake. A Turn's steps reuse it, so
// only its first sandbox call in the wake resumes the sandbox session, as
// main's run does with its one sandbox. The wake closes them when it ends.
import type { AgentSandbox } from "@/chat/agent/sandbox";
import type { PluginHookRunner } from "@/chat/plugins/hooks/runner";

/** The plugin hooks that a sandbox runs: on start, switch, and commands. */
export type SandboxHooks = Pick<
  PluginHookRunner,
  "commandEnv" | "prepareSandbox" | "prepareWorkspace"
>;

/** The sandboxes that the steps of one wake share, one for each Turn. */
export type WakeSandboxes = {
  /**
   * The sandbox that `turnId` holds for `key`, or a new one from `open`. A
   * sandbox that the Turn holds for another key closes first. Each step
   * passes its own `hooks`, which the sandbox runs from then on.
   */
  forTurn(
    turnId: string,
    key: string,
    hooks: SandboxHooks,
    open: (hooks: { current: SandboxHooks }) => Promise<AgentSandbox>,
  ): Promise<AgentSandbox>;
  /** Closes every sandbox that the wake holds. */
  close(): void;
};

/** Holds the sandboxes of one wake until it ends. */
export function createWakeSandboxes(): WakeSandboxes {
  const held = new Map<
    string,
    { key: string; sandbox: AgentSandbox; hooks: { current: SandboxHooks } }
  >();
  return {
    async forTurn(turnId, key, hooks, open) {
      const entry = held.get(turnId);
      if (entry?.key === key) {
        entry.hooks.current = hooks;
        return entry.sandbox;
      }
      held.delete(turnId);
      entry?.sandbox.close();
      const ref = { current: hooks };
      const sandbox = await open(ref);
      held.set(turnId, { key, sandbox, hooks: ref });
      return sandbox;
    },
    close() {
      for (const { sandbox } of held.values()) sandbox.close();
      held.clear();
    },
  };
}
