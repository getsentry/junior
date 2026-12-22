import { mapBounded } from "@/fan-out";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import type { PluginHookRunner } from "@/chat/plugins/hooks/runner";

export type SandboxHooks = Pick<
  PluginHookRunner,
  "commandEnv" | "prepareSandbox" | "prepareWorkspace"
>;

export type WakeSandboxes = {
  forTurn(
    turnId: string,
    key: string,
    hooks: SandboxHooks,
    open: (hooks: { current: SandboxHooks }) => Promise<AgentSandbox>,
  ): Promise<AgentSandbox>;
  recordWorkState(): Promise<void>;
  close(): void;
};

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
    async recordWorkState() {
      await mapBounded([...held.values()], ({ sandbox }) =>
        sandbox.recordWorkState(),
      );
    },
    close() {
      for (const { sandbox } of held.values()) sandbox.close();
      held.clear();
    },
  };
}
