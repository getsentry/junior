import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { ConversationStore } from "@/chat/conversations/store";
import type { AgentRun, SpawnAgent, SpawnAgentInput } from "@/chat/agent/types";
import { actorFromRun } from "@/chat/agent/types";
import { readConversationLineage } from "@/chat/conversations/lineage";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { spawnChildAgent, type ChildTurnInbox } from "./create";
import { AgentDepthLimitError } from "./errors";

type SpawnOptions = {
  conversationStore?: ConversationStore;
  /**
   * How many levels of child agents can start their own child agents, from
   * `limits.maxAgentDepth`. 0 lets only the root start them.
   */
  maxAgentDepth: number;
  state?: StateAdapter;
} & (
  | {
      queue: ConversationWorkQueue | (() => ConversationWorkQueue);
      turnInbox?: undefined;
    }
  | { queue?: undefined; turnInbox: ChildTurnInbox }
);

/**
 * Count the parents of the Conversation that starts a child agent. A chain
 * that does not end at a root, such as a cycle, cannot start one.
 */
async function assertCanStartChildAgent(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  maxAgentDepth: number,
): Promise<void> {
  const lineage = await readConversationLineage(app, conversationId);
  const root = lineage[0];
  if (
    !root ||
    root.parentConversationId ||
    lineage.length - 1 > maxAgentDepth
  ) {
    throw new AgentDepthLimitError(maxAgentDepth);
  }
}

/**
 * Bind a Run's Actor and credentials to new child agents. A core Turn binds
 * the same facts of its requester.
 */
export function bindSpawnAgent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  run: Pick<
    AgentRun,
    "actor" | "conversationId" | "credentialContext" | "dispatch" | "turnId"
  >,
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
        ? { ...options, turnInbox: options.turnInbox }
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
