import type { McpGateway } from "./gateway";

export async function reportErrors<T>(
  { onError }: Pick<McpGateway, "onError">,
  work: () => Promise<T>,
  otherwise: T,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    onError(error);
    return otherwise;
  }
}
