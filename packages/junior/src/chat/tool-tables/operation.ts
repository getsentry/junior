import type * as z from "zod";
import {
  staticTool,
  type StaticTool,
  type StaticToolRules,
} from "@/chat/tool-tables/table";
import {
  agentOperationToolDefinition,
  createAgentOperationTool,
} from "@/chat/tools/operation";
import type { Operation, OperationOutput } from "@/operations/operation";
import type { Viewer } from "@/operations/viewer";

export function operationTool<
  TInput extends z.ZodObject,
  TOutput extends OperationOutput,
  TViewer extends Viewer,
  TAgentInput extends z.ZodObject,
  TAgentOutput extends z.ZodObject,
>(
  operation: Operation<
    TInput,
    TOutput,
    TViewer,
    z.ZodObject,
    z.ZodObject,
    TAgentInput,
    TAgentOutput
  >,
  rules?: StaticToolRules,
): StaticTool {
  return staticTool(
    agentOperationToolDefinition(operation),
    (run) => createAgentOperationTool(operation, run.context),
    rules,
  );
}
