import { type AppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import type { StateAdapter } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { juniorThreads } from "@/db/schema";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import {
  threadDetailReportSchema,
  threadPendingMessagesReportSchema,
  type ThreadPendingMessagesReport,
  type ThreadReportStatus,
} from "@/api/schema";
import type { WebActor } from "@/chat/actor";
import { executeAgentRun } from "@/chat/agent";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
} from "@/threads/web-input";
import {
  createThreadWork,
  type ThreadWorkCallbackOptions,
} from "@/chat/app/thread-work";
import { projectThreadMessages } from "@/threads/message-projection";
import type { ThreadStore } from "@/threads/store";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import type { AgentRun } from "@/chat/agent/types";
import { processThreadQueueMessage } from "@/chat/task-execution/vercel-callback";
import {
  resolveMailboxTurnWork,
  type MailboxTurnWork,
} from "@/chat/task-execution/mailbox-turn";
import type {
  ThreadWorkerContext,
  ThreadWorkerResult,
} from "@/chat/task-execution/worker";
import {
  createThreadWorkQueueTestAdapter,
  createSlackAdapterFixture,
  streamReplies,
  type ThreadWorkQueueTestAdapter,
} from "./thread-work";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { testViewer } from "./user";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";

/** Default verified web Actor for Conversation tests. */
const WEB_TEST_EMAIL = "alice@example.com";
export const webTestActor = {
  platform: "web" as const,
  userId: testViewer(WEB_TEST_EMAIL).id,
  email: WEB_TEST_EMAIL,
  fullName: "Alice Example",
  userName: "alice",
} as const satisfies WebActor;

export type ThreadFixture = {
  actor: typeof webTestActor;
  /** The app that the store, queue, and state belong to. */
  app: AppContext;
  conversationStore: ThreadStore;
  queue: ThreadWorkQueueTestAdapter;
  state: StateAdapter;
};

/**
 * Wire the standard product store, queue, and state for Conversation tests.
 *
 */
export async function createThreadFixture(
  app: AppContext,
): Promise<ThreadFixture> {
  const threadStore = app.stores.conversations;
  const queue = createThreadWorkQueueTestAdapter();
  const state = app.state;
  await state.connect();
  // Sign in like the dashboard and ACP, so the web Actor id is the User id.
  const viewer = await resolveViewerUser(app, webTestActor.email);
  if (!viewer) throw new Error("Expected a web test viewer");
  return {
    actor: { ...webTestActor, userId: viewer.id },
    app,
    conversationStore: threadStore,
    queue,
    state,
  };
}

/** Empty-mailbox worker attempt used by resume-routing cases. */
export function emptyThreadTurnAttempt(args: {
  conversationId: string;
  destination: Destination;
}): ThreadWorkerContext["attempt"] {
  return {
    ack: async () => undefined,
    conversationId: args.conversationId,
    destination: args.destination,
    drain: async () => [],
    isFinalAttempt: false,
    messages: [],
  };
}

export type ThreadWebHarness = {
  actor: typeof webTestActor;
  agentRuns: AgentRun[];
  agentRunner: AgentRunner;
  /** Move the harness to an app, and give that app its worker options. */
  conversationWork: (app: AppContext) => ThreadWorkCallbackOptions;
  conversationStore: ThreadStore;
  queue: ThreadWorkQueueTestAdapter;
  /** The app context that the harness drives now. */
  readonly context: AppContext;
  /** The state of the app that the harness drives now. */
  readonly state: StateAdapter;
  /** Worker options for the app that the harness drives now. */
  workOptions: () => ThreadWorkCallbackOptions;
  setModelStream: (next: AgentRequestStreamFn) => void;
  /** Create a new web root conversation and enqueue the first message. */
  start: (args: {
    idempotencyKey: string;
    message: string;
  }) => Promise<{ conversationId: string; messageId: string }>;
  /** Append one web follow-up to an existing conversation. */
  continue: (args: {
    conversationId: string;
    idempotencyKey: string;
    message: string;
  }) => Promise<{ messageId: string }>;
  /** Drain the durable queue through the production Conversation route. */
  drain: () => Promise<void>;
  /** Read participant queued messages, including authorization prompts. */
  pendingMessages: (threadId: string) => Promise<ThreadPendingMessagesReport>;
  /** Load durable assistant/user history for one conversation. */
  historyTexts: (threadId: string) => Promise<string[]>;
  /** Read the status that the dashboard API reports for one conversation. */
  status: (threadId: string) => Promise<ThreadReportStatus>;
};

/**
 * Build the production Conversation route, queue, and agent path.
 * Fake only model generation at the agent Run boundary.
 */
export async function createThreadWebHarness(
  appContext: AppContext,
  streamFn: AgentRequestStreamFn = streamReplies(
    "Conversation request complete.",
  ),
): Promise<ThreadWebHarness> {
  const threadStore = appContext.stores.conversations;
  const queue = createThreadWorkQueueTestAdapter();
  // The app that the harness drives. `conversationWork` moves the harness
  // to the app that createApp builds, so both use one state.
  let app: AppContext = appContext;
  await app.state.connect();
  let modelStream = streamFn;
  const agentRuns: AgentRun[] = [];
  const agentRunner: AgentRunner = {
    run: async (request) => {
      agentRuns.push(request);
      return await executeAgentRun(app, request, modelStream);
    },
  };
  const createWork = () =>
    createThreadWork({
      app,
      agentRunner,
      conversationStore: threadStore,
      // TODO(dcramer): Remove this Slack adapter when Conversation work no
      // longer requires one for web input.
      getSlackAdapter: () => createSlackAdapterFixture(),
      queue,
      sendPluginTask: createVercelPluginTaskSender(app),
    });
  let work = createWork();
  // Sign in like the dashboard and ACP, so the web Actor id is the User id.
  const viewer = await resolveViewerUser(appContext, webTestActor.email);
  if (!viewer) throw new Error("Expected a web test viewer");
  const actor = { ...webTestActor, userId: viewer.id };
  // The dashboard API of the app that the harness drives now.
  const api = () => {
    const routes = new Hono<{ Variables: JuniorApiVariables }>();
    routes.use("*", async (context, next) => {
      context.set("viewer", viewer);
      await next();
    });
    routes.route("/", createJuniorApi({ app }));
    return routes;
  };

  return {
    actor,
    agentRuns,
    agentRunner,
    conversationWork: (next) => {
      app = next;
      work = createWork();
      return { conversationStore: threadStore, queue, run: work.run };
    },
    conversationStore: threadStore,
    queue,
    get context() {
      return app;
    },
    get state() {
      return app.state;
    },
    workOptions: () => ({
      conversationStore: threadStore,
      queue,
      run: work.run,
    }),
    setModelStream(next: AgentRequestStreamFn) {
      modelStream = next;
    },
    start: async ({ idempotencyKey, message }) => {
      const accepted = await createAndEnqueueThread(
        app,
        {
          actor,
          idempotencyKey,
          message,
        },
        { conversationStore: threadStore, queue, state: app.state },
      );
      return {
        conversationId: accepted.threadId,
        messageId: accepted.messageId,
      };
    },
    continue: async ({ conversationId, idempotencyKey, message }) => {
      const accepted = await appendAndEnqueueWebMessage(
        app,
        {
          actor,
          conversationId,
          idempotencyKey,
          message,
        },
        { conversationStore: threadStore, queue, state: app.state },
      );
      return { messageId: accepted.messageId };
    },
    drain: async () => {
      for (let i = 0; i < 12 && queue.hasQueuedMessages(); i += 1) {
        await processThreadQueueMessage(app, queue.takeMessage(), {
          conversationStore: threadStore,
          queue,
          run: work.run,
        });
      }
      if (queue.hasQueuedMessages()) {
        throw new Error("queue still has work after drain");
      }
    },
    pendingMessages: async (threadId) => {
      const response = await api().request(
        `http://localhost/api/threads/${encodeURIComponent(threadId)}/queued-messages`,
      );
      if (response.status !== 200) {
        throw new Error(
          `queued-messages failed: ${response.status} ${await response.text()}`,
        );
      }
      return threadPendingMessagesReportSchema.parse(await response.json());
    },
    status: async (threadId) => {
      const response = await api().request(
        `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
      );
      if (response.status !== 200) {
        throw new Error(
          `conversation detail failed: ${response.status} ${await response.text()}`,
        );
      }
      return threadDetailReportSchema.parse(await response.json()).status;
    },
    historyTexts: async (threadId) => {
      const history =
        await appContext.stores.events.loadMessageHistory(threadId);
      return history.events
        .filter((event) => event.data.type === "message")
        .map((event) => {
          const data = event.data as { text?: string };
          return typeof data.text === "string" ? data.text : "";
        })
        .filter(Boolean);
    },
  };
}

/**
 * Store only the stop time of a Conversation, with no stop request and no
 * hold, as a stop looks to a run that reads it at its next step.
 */
export async function storeThreadStop(
  app: AppContext,
  threadId: string,
  stoppedAtMs = Date.now(),
): Promise<void> {
  await app.sql
    .db()
    .update(juniorThreads)
    .set({ stoppedAt: new Date(stoppedAtMs) })
    .where(eq(juniorThreads.conversationId, threadId));
}

/** Return the texts of Messages that saved Events for a stopped Conversation. */
export async function stoppedThreadMessageTexts(
  app: AppContext,
  threadId: string,
): Promise<string[]> {
  const history = await app.stores.events.loadMessageHistory(threadId);
  return projectThreadMessages(history)
    .filter((message) => message.meta?.skippedReason === "stopped conversation")
    .map((message) => message.text);
}

/** Run a mailbox Turn worker on the mailbox work of one queue message. */
export function requireThreadTurn(
  app: AppContext,
  worker: (
    context: ThreadWorkerContext,
    resolved: MailboxTurnWork,
  ) => Promise<ThreadWorkerResult>,
) {
  return async (context: ThreadWorkerContext): Promise<ThreadWorkerResult> => {
    const resolved = await resolveMailboxTurnWork(app, context);
    if (!resolved) {
      throw new Error("Expected Conversation mailbox work");
    }
    return await worker(context, resolved);
  };
}
