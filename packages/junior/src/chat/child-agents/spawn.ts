import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { ThreadStore } from "@/threads/store";
import type { AgentRun, SpawnAgent, SpawnAgentInput } from "@/chat/agent/types";
import { actorFromRun } from "@/chat/agent/types";
import { readThreadLineage } from "@/threads/lineage";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { spawnChildAgent, type ChildTurnInbox } from "./create";
import { AgentDepthLimitError } from "./errors";

type SpawnOptions = {
  conversationStore?: ThreadStore;
  maxAgentDepth: number;
  state?: StateAdapter;
} & (
  | {
      queue: ThreadWorkQueue | (() => ThreadWorkQueue);
      turnInbox?: undefined;
    }
  | { queue?: undefined; turnInbox: ChildTurnInbox }
);

async function assertCanStartChildAgent(
  app: Pick<AppContext, "sql">,
  threadId: string,
  maxAgentDepth: number,
): Promise<void> {
  const lineage = await readThreadLineage(app, threadId);
  const root = lineage[0];
  if (
    !root ||
    root.parentConversationId ||
    lineage.length - 1 > maxAgentDepth
  ) {
    throw new AgentDepthLimitError(maxAgentDepth);
  }
}

export function bindSpawnAgent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  run: Pick<
    AgentRun,
    "actor" | "conversationId" | "credentialContext" | "dispatch" | "turnId"
  > & { actorIdentityId?: string | undefined },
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
    await assertCanStartChildAgent(
      app,
      run.conversationId,
      options.maxAgentDepth,
    );
    return await spawnChildAgent(
      app,
      {
        actor,
        ...(run.actorIdentityId
          ? { actorIdentityId: run.actorIdentityId }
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
        parentConversationId: run.conversationId,
        parentToolCallId: call.toolCallId,
        parentTurnId: run.turnId,
        ...(input.reasoningLevel
          ? { reasoningLevel: input.reasoningLevel }
          : undefined),
        ...(input.title ? { title: input.title } : undefined),
      },
      options.turnInbox
        ? options
        : {
            ...options,
            queue:
              typeof options.queue === "function"
                ? options.queue()
                : options.queue,
          },
    );
  };
}
