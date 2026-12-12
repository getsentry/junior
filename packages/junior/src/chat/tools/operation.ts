import { HTTPException } from "hono/http-exception";
import type * as z from "zod";
import type { Operation, OperationOutput } from "@/api/operation";
import type { Viewer } from "@/api/viewer";
import { vercelWaitUntil } from "@/handlers/wait-until";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

/** An operation that the agent runs as a tool. */
type AgentOperation<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TViewer extends Viewer,
  TAgentInput extends z.ZodObject,
  TAgentOutput extends z.ZodObject,
> = Operation<
  TInput,
  TOutput,
  TViewer,
  z.ZodObject,
  z.ZodObject,
  TAgentInput,
  TAgentOutput
>;

function requireAgent<TOperation extends { agent?: unknown; name: string }>(
  operation: TOperation,
): NonNullable<TOperation["agent"]> {
  if (!operation.agent) {
    throw new TypeError(`Operation ${operation.name} sets no agent overrides.`);
  }
  return operation.agent;
}

/**
 * Return the agent tool definition of an operation that declares `agent`:
 * its agent input and output when it projects them, else its own.
 */
export function agentOperationToolDefinition<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TViewer extends Viewer,
  TAgentInput extends z.ZodObject,
  TAgentOutput extends z.ZodObject,
>(
  operation: AgentOperation<
    TInput,
    TOutput,
    TViewer,
    TAgentInput,
    TAgentOutput
  >,
) {
  const agent = requireAgent(operation);
  return zodToolDefinition({
    exposure: agent.exposure,
    source: agent.source,
    approvalMode: agent.approvalMode,
    annotations: { ...operation.annotations, openWorldHint: false },
    description: agent.description ?? operation.description,
    inputSchema: agent.input?.schema ?? operation.input,
    outputSchema: agent.output?.schema ?? operation.output,
  });
}

/**
 * Create the agent tool that runs an operation as the viewer of this Turn.
 * A client error from the operation becomes a repairable tool error.
 */
export function createAgentOperationTool<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TViewer extends Viewer,
  TAgentInput extends z.ZodObject,
  TAgentOutput extends z.ZodObject,
>(
  operation: AgentOperation<
    TInput,
    TOutput,
    TViewer,
    TAgentInput,
    TAgentOutput
  >,
  context: ToolRuntimeContext,
) {
  const agent = requireAgent(operation);
  const { guardian } = agent;
  return zodTool({
    ...agentOperationToolDefinition(operation),
    ...(guardian
      ? {
          guardian: (input: z.output<TAgentInput>) => guardian(input, context),
        }
      : undefined),
    async execute(input) {
      const viewer = await agent.viewer(context);
      const services = {
        app: context.app,
        attachmentStorage:
          context.attachmentStorage ?? context.app.attachmentStorage,
        queue:
          context.conversationWorkQueue ??
          createVercelThreadWorkQueue(context.app),
        waitUntil: vercelWaitUntil,
      };
      try {
        const result = await operation.run(
          viewer,
          // The tool parsed `input` with the listed schema. Parse it again
          // with its own schema, which TypeScript cannot pick.
          operation.input.parse(
            agent.input
              ? await agent.input.toInput(
                  agent.input.schema.parse(input),
                  context,
                  viewer,
                )
              : input,
          ),
          services,
        );
        return agent.output
          ? await agent.output.toOutput(result, context, viewer)
          : result;
      } catch (error) {
        if (error instanceof HTTPException && error.status < 500) {
          throw new ToolInputError(error.message);
        }
        throw error;
      }
    },
  });
}
