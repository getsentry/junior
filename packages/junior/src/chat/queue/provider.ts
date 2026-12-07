import type { ChatConfig } from "@/chat/config";
import { createVercelQueueProvider } from "@/chat/queue/vercel";
import type { QueueProvider } from "@/core/queue-provider";

// Module overview: the one place that names the queue provider.
//
// Queue code uses only the contract in `@/core/queue-provider`. The app
// context builds the provider. Provider modules, such as `vercel.ts`,
// implement it. Only this module imports a provider module.

/** Build the queue provider of an app context from its config. */
export function createQueueProvider(
  config: Pick<ChatConfig, "deployment" | "queue">,
): QueueProvider {
  return createVercelQueueProvider({
    apiUrl: config.queue.apiUrl,
    deploymentId: config.deployment.id,
  });
}
