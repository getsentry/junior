import { type AppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import { createThreadWork } from "@/chat/app/thread-work";
import { processThreadQueueMessage } from "@/chat/task-execution/vercel-callback";
import {
  createThreadWorkQueueTestAdapter,
  createSlackAdapterFixture,
} from "./thread-work";

/** Run callback wakes through production worker composition in route tests. */
export function createOAuthWork(app: AppContext, agentRunner: AgentRunner) {
  const queue = createThreadWorkQueueTestAdapter();
  const adapter = createSlackAdapterFixture();
  const work = createThreadWork({
    app: app,
    agentRunner,
    queue,
    conversationStore: app.stores.conversations,
    getSlackAdapter: () => adapter,
    sendPluginTask: createVercelPluginTaskSender(app),
  });
  return {
    queue,
    async drain() {
      for (let i = 0; i < 12 && queue.hasQueuedMessages(); i++) {
        await processThreadQueueMessage(app, queue.takeMessage(), work);
      }
      if (queue.hasQueuedMessages())
        throw new Error("OAuth work did not drain");
    },
  };
}
