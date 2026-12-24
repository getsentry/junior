import type { ToolState } from "@/chat/tool-runtime/types";

export function createToolState(): ToolState {
  const operationResultCache = new Map<string, unknown>();
  return {
    getOperationResult: <T>(operationKey: string): T | undefined =>
      operationResultCache.get(operationKey) as T | undefined,
    setOperationResult: async (operationKey: string, result: unknown) => {
      operationResultCache.set(operationKey, result);
    },
  };
}
