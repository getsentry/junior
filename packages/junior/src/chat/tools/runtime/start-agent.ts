import type { AppContext } from "@/app/context-types";
import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  AgentDepthLimitError,
  ChildAgentLimitError,
  AgentNameInUseError,
  AgentStoppedError,
} from "@/chat/child-agents/errors";
import {
  agentNameSchema,
  CHILD_AGENT_KINDS,
  PARENT_AGENT_TARGET,
} from "@/chat/child-agents/types";
import { AGENT_TYPES, formatAgentTypes } from "@/chat/child-agents/agent-types";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { completeText, type ThreadModelCost } from "@/chat/core-model";
import { CORE_ANNOTATION_PLUGIN } from "@/chat/plugins/annotations";
import { TURN_REASONING_LEVELS } from "@/chat/reasoning-level";
import {
  fallbackShortTitle,
  resolveTaskTitle,
  SHORT_TITLE_MAX_LENGTH,
} from "@/chat/services/short-title";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { linkRequestWork, openRequests } from "@/lead/requests";
import { requestId } from "@/lead/decision";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { saveObjectAnnotations } from "@/threads/annotation-results";
import { postsStartCard } from "@/threads/kind-behavior";

const startAgentOutputSchema = juniorToolOutputSchema.extend({
  thread_id: z
    .string()
    .min(1)
    .describe(
      "Thread ID of the new agent. Pass it to messageAgent, stopAgent, or archiveAgent.",
    ),
  url: z
    .string()
    .url()
    .optional()
    .describe("Link to the conversation. People can message it there."),
  objectCards: z.array(ownedObjectAnnotationSchema).optional(),
});

const childInputSchema = z
  .object({
    task: z
      .string()
      .trim()
      .min(1)
      .describe(
        "Self-contained brief: goal, targets, verified facts, constraints, allowed side effects, done signal, and result shape. Name the exact question, files, or change, and only actions your conversation backs. Unless fork is true, it is the child's only context.",
      ),
    title: z
      .string()
      .trim()
      .min(1)
      .max(SHORT_TITLE_MAX_LENGTH)
      .nullable()
      .optional()
      .describe("Short display title. Omit it to generate one from the task."),
    name: agentNameSchema
      .refine((name) => name !== PARENT_AGENT_TARGET, {
        message: `"${PARENT_AGENT_TARGET}" is reserved`,
      })
      .nullable()
      .optional()
      .describe(
        "Name that messageAgent can address later. Omit it for a one-off agent.",
      ),
    kind: z
      .enum(CHILD_AGENT_KINDS)
      .nullable()
      .optional()
      .describe(
        "thread: a work item that people open, message, and steer. A request for a thread means this, not a Slack thread. task (default): background work that only you message.",
      ),
    agent_type: z
      .enum(AGENT_TYPES)
      .nullable()
      .optional()
      .describe(
        `Child agent type. ${formatAgentTypes()} Omit it for a general child.`,
      ),
    fork: z
      .boolean()
      .nullable()
      .optional()
      .describe(
        "true: the child starts with a copy of this conversation's history, which adds cost and noise. Use it only when a brief would repeat most of this conversation. Then the task says only what to do and what is in scope.",
      ),
    reasoning_level: z
      .enum(TURN_REASONING_LEVELS)
      .nullable()
      .optional()
      .describe("Reasoning level of the child. Omit it to use the default."),
  })
  .strict();

export const startAgentToolDefinition = zodToolDefinition({
  description:
    "Start an asynchronous child agent with its own sandbox and tool budget. Its result arrives in a later turn. A Thread is a work item that people own and message. A Task is background work that only you message. Delegate reading: a Task for each independent track that needs real investigation (start every track in the same message), a long read-only investigation, or a review. Keep writes, such as code changes and pull requests, in this conversation, unless people want to steer that work as its own Thread.",
  exposure: "modelOnly",
  approvalMode: "auto",
  guardian: (input) => ({
    target: {
      ref: input.name ? `new child agent ${input.name}` : "new child agent",
      audience: "internal",
    },
  }),
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  inputSchema: childInputSchema,
  outputSchema: startAgentOutputSchema,
});

export const leadStartAgentToolDefinition = zodToolDefinition({
  ...startAgentToolDefinition,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Start a child agent for one outcome. Give it the work, including changes and Watches. Its updates come to you. Reuse an existing child with messageAgent when it owns this work.",
  inputSchema: childInputSchema.extend({
    request: requestId
      .optional()
      .describe(
        "Open Request id that this work serves. Omit for the single current Request.",
      ),
  }),
});

/** Create the `startAgent` tool that starts child agents of one Turn. */
export function createStartAgentTool(
  app: Pick<
    AppContext,
    "config" | "gatewayProviderCopies" | "plugins" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  spawnAgent: NonNullable<ToolRuntimeContext["spawnAgent"]>,
  titleModel: { cost: ThreadModelCost; modelId: string },
  lead?: ToolRuntimeContext,
) {
  return zodTool({
    ...(lead ? leadStartAgentToolDefinition : startAgentToolDefinition),
    execute: async (input, options) => {
      const { toolCallId } = options;
      if (!toolCallId) {
        throw new ToolInputError(
          "startAgent requires an active tool call ID. No change to the call can fix this.",
        );
      }
      const seq = lead
        ? (await openRequests(lead)).select(
            "request" in input && typeof input.request === "string"
              ? input.request
              : undefined,
          )
        : undefined;
      const title = await resolveTaskTitle(app, {
        completeText,
        cost: titleModel.cost,
        instruction: input.task,
        modelId: titleModel.modelId,
        signal: options.signal,
        title: input.title,
      });
      let result;
      try {
        result = await spawnAgent(
          {
            task: input.task,
            ...(input.agent_type ? { agentType: input.agent_type } : undefined),
            ...(input.fork ? { fork: true } : undefined),
            ...(input.kind ? { kind: input.kind } : undefined),
            ...(title ? { title } : undefined),
            ...(input.name ? { name: input.name } : undefined),
            ...(input.reasoning_level
              ? { reasoningLevel: input.reasoning_level }
              : undefined),
          },
          {
            ...(options.signal ? { signal: options.signal } : undefined),
            toolCallId,
          },
        );
      } catch (error) {
        if (error instanceof AgentNameInUseError) {
          throw new ToolInputError(
            `${error.message}. Use messageAgent to give it more work, or choose a different name.`,
            { cause: error },
          );
        }
        if (error instanceof ChildAgentLimitError) {
          throw new ToolInputError(
            `${error.message}. Wait for active children to finish before you start more.`,
            { cause: error },
          );
        }
        if (error instanceof AgentStoppedError) {
          throw new ToolInputError(
            `${error.message}. Do not start more work. End this turn.`,
            { cause: error },
          );
        }
        if (error instanceof AgentDepthLimitError) {
          throw new ToolInputError(
            `${error.message}. Do the work in this agent instead.`,
            { cause: error },
          );
        }
        throw error;
      }
      if (lead && seq !== undefined)
        await linkRequestWork(lead, seq, result.childConversationId);
      const url = getDashboardThreadLink(app, result.childConversationId);
      const objectCards =
        postsStartCard(input.kind ?? undefined) && url
          ? await saveObjectAnnotations(
              app,
              conversationId,
              CORE_ANNOTATION_PLUGIN,
              [
                {
                  action: "created",
                  kind: "object",
                  objectType: "conversation",
                  key: result.childConversationId,
                  title: title ?? fallbackShortTitle(input.task, "Thread"),
                  url,
                },
              ],
            )
          : undefined;
      return {
        thread_id: result.childConversationId,
        ...(lead
          ? {
              next_step:
                "The child will send its result later. Start any other independent work or ask for a needed decision, then finish with private assistant text and no further tool calls.",
            }
          : undefined),
        ...(url ? { url } : undefined),
        ...(objectCards ? { objectCards } : undefined),
      };
    },
  });
}
