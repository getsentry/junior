import type { ChatConfig } from "@/chat/config";
import { createVercelQueueProvider } from "@/chat/queue/vercel";
import type { QueueProvider } from "@/queue/contract";

export function createQueueProvider(
  config: Pick<ChatConfig, "deployment" | "queue">,
): QueueProvider {
  return createVercelQueueProvider({
    apiUrl: config.queue.apiUrl,
    deploymentId: config.deployment.id,
  });
}
