import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import type { ThreadStore } from "@/threads/store";
import type { AgentRun } from "@/chat/agent/types";
import type { SpawnAgentInput } from "@/chat/tool-support/agent-tools";
import type { SpawnAgent } from "@/chat/tool-support/agent-tools";
import { actorFromRun } from "@/chat/agent/types";
import { readThreadLineage } from "@/threads/lineage";
import { spawnChildAgent, type ChildTurnInbox } from "./create";
import { AgentDepthLimitError } from "./errors";

type SpawnOptions = {
  threadStore?: ThreadStore;
  maxAgentDepth: number;
  turnInbox: ChildTurnInbox;
};

async function assertCanStartChildAgent(
  app: Pick<BaseContext, "sql">,
  threadId: string,
  maxAgentDepth: number,
): Promise<void> {
  const lineage = await readThreadLineage(app, threadId);
  const root = lineage[0];
  if (!root || root.parentThreadId || lineage.length - 1 > maxAgentDepth) {
    throw new AgentDepthLimitError(maxAgentDepth);
  }
}

export function bindSpawnAgent(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  run: Pick<
    AgentRun,
    "actor" | "threadId" | "credentialContext" | "dispatch" | "turnId"
  > & {
    actorIdentityId?: string | undefined;
    requesterIdentityId?: string | undefined;
  },
  options: SpawnOptions,
): SpawnAgent | undefined {
  const actor = actorFromRun(run);
  if (!actor) {
    return undefined;
  }
  return async (
    input: SpawnAgentInput,
    call: { signal?: AbortSignal; toolCallId: string },
  ) => {
    call.signal?.throwIfAborted();
    await assertCanStartChildAgent(app, run.threadId, options.maxAgentDepth);
    return await spawnChildAgent(
      app,
      {
        actor,
        ...(run.actorIdentityId
          ? { actorIdentityId: run.actorIdentityId }
          : undefined),
        ...(run.requesterIdentityId
          ? { requesterIdentityId: run.requesterIdentityId }
          : undefined),
        ...(input.name ? { agentName: input.name } : undefined),
        ...(input.agentType ? { agentType: input.agentType } : undefined),
        ...(input.fork ? { fork: true as const } : undefined),
        ...(run.credentialContext
          ? { credentialContext: run.credentialContext }
          : undefined),
        idempotencyKey: `${run.turnId}:${call.toolCallId}`,
        input: input.task,
        ...(input.kind ? { kind: input.kind } : undefined),
        parentThreadId: run.threadId,
        parentToolCallId: call.toolCallId,
        parentTurnId: run.turnId,
        ...(input.reasoningLevel
          ? { reasoningLevel: input.reasoningLevel }
          : undefined),
        ...(input.title ? { title: input.title } : undefined),
      },
      options,
    );
  };
}
