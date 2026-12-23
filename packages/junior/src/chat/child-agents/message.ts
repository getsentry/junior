import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ThreadStore } from "@/threads/store";
import type { AgentRun } from "@/chat/agent/types";
import type {
  MessageAgentInput,
  MessageAgent,
} from "@/chat/tool-runtime/agent-tools";
import { actorFromRun } from "@/chat/agent/types";
import type { InboundMessage } from "@/turn-inputs/inbound-message";
import type { Actor } from "@/chat/actor";
import { labelMentions } from "@/chat/identities/mentions";
import { findChildAgentThreadId } from "./bindings";
import { readChildThreadSender } from "@/threads/sql/child-agents";
import { AgentMessageTargetError } from "./errors";
import { agentMessageToParentInput } from "./result";
import type { ChildTurnInbox } from "@/turn-inputs/inbound-message";
import { messageChildAgent } from "./create";
import { topLevelAgentMessageInput } from "./top-level-message";
import { PARENT_AGENT_TARGET } from "./types";

type MessageOptions = {
  threadStore?: ThreadStore;
  turnInbox: ChildTurnInbox;
  agentInbox: AgentInbox;
};

export type AgentInbox = (
  message: InboundMessage,
  childActor: Actor | undefined,
) => Promise<void>;

export function bindMessageAgent(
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
  options: MessageOptions,
): MessageAgent | undefined {
  const actor = actorFromRun(run);
  if (!actor) {
    return undefined;
  }
  return async (
    input: MessageAgentInput,
    call: { signal?: AbortSignal; toolCallId: string },
  ) => {
    call.signal?.throwIfAborted();
    if (input.to === PARENT_AGENT_TARGET) {
      const sender = await readChildThreadSender(app, run.threadId);
      if (!sender) {
        throw new AgentMessageTargetError(
          "This conversation has no parent agent",
        );
      }
      const message = {
        actor,
        messageKey: `${run.turnId}:${call.toolCallId}`,
        sender,
        text: await labelMentions(app.sql, input.text),
      };
      await options.agentInbox(agentMessageToParentInput(message), actor);
      return {
        threadId: sender.parentThreadId,
        delivery: "queued",
      };
    }
    const childThreadId = await findChildAgentThreadId(app, {
      parentThreadId: run.threadId,
      target: input.to,
    });
    if (!childThreadId) {
      const message = {
        messageKey: `${run.turnId}:${call.toolCallId}`,
        requesterIdentityId: run.requesterIdentityId,
        senderActor: actor,
        senderThreadId: run.threadId,
        text: input.text,
        to: input.to,
      };
      await options.agentInbox(
        await topLevelAgentMessageInput(app, message),
        undefined,
      );
      return { threadId: input.to, delivery: "queued" };
    }
    const { delivery } = await messageChildAgent(
      app,
      {
        actor,
        ...(run.actorIdentityId
          ? { actorIdentityId: run.actorIdentityId }
          : undefined),
        ...(run.requesterIdentityId
          ? { requesterIdentityId: run.requesterIdentityId }
          : undefined),
        childThreadId,
        ...(run.credentialContext
          ? { credentialContext: run.credentialContext }
          : undefined),
        idempotencyKey: `${run.turnId}:${call.toolCallId}`,
        input: input.text,
        parentThreadId: run.threadId,
        parentToolCallId: call.toolCallId,
        parentTurnId: run.turnId,
      },
      options,
    );
    return { threadId: childThreadId, delivery };
  };
}
