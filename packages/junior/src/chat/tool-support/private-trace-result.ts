import { randomUUID } from "node:crypto";

const PRIVATE_TRACE_RESULT_ATTRIBUTE = "gen_ai.tool.call.result.exposure";
const privateTraceResultToken = randomUUID();

export function privateTraceResultAttributes(): Record<string, string> {
  return { [PRIVATE_TRACE_RESULT_ATTRIBUTE]: privateTraceResultToken };
}

export function consumePrivateTraceResultMarker(
  attributes: Record<string, unknown>,
): boolean {
  const projected =
    attributes[PRIVATE_TRACE_RESULT_ATTRIBUTE] === privateTraceResultToken;
  delete attributes[PRIVATE_TRACE_RESULT_ATTRIBUTE];
  return projected;
}
