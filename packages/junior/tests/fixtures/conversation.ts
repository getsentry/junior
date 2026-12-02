import { type AppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import type { StateAdapter } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { juniorConversations } from "@/db/schema";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import {
  conversationDetailReportSchema,
  conversationPendingMessagesReportSchema,
  type ConversationPendingMessagesReport,
  type ConversationReportStatus,
} from "@/api/schema";
import type { WebActor } from "@/chat/actor";
import { executeAgentRun } from "@/chat/agent";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueConversation,
} from "@/chat/conversations/web-input";
import {
  createConversationWork,
  type ConversationWorkCallbackOptions,
} from "@/chat/app/conversation-work";
import { projectConversationMessages } from "@/chat/conversations/message-projection";
import { conversationNoteEvent } from "@/chat/conversations/structured-events";
import type { ConversationStore } from "@/chat/conversations/store";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import type { AgentRun } from "@/chat/agent/types";
import { processConversationQueueMessage } from "@/chat/task-execution/vercel-callback";
import {
  resolveMailboxTurnWork,
  type MailboxTurnWork,
} from "@/chat/task-execution/mailbox-turn";
import type {
  ConversationWorkerContext,
  ConversationWorkerResult,
} from "@/chat/task-execution/worker";
import {
  createConversationWorkQueueTestAdapter,
  createSlackAdapterFixture,
  streamReplies,
  type ConversationWorkQueueTestAdapter,
} from "./conversation-work";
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

export type ConversationFixture = {
  actor: typeof webTestActor;
  /** The app that the store, queue, and state belong to. */
  app: AppContext;
  conversationStore: ConversationStore;
  queue: ConversationWorkQueueTestAdapter;
  state: StateAdapter;
};

/**
 * Wire the standard product store, queue, and state for Conversation tests.
 *
 */
export async function createConversationFixture(
  app: AppContext,
): Promise<ConversationFixture> {
  const conversationStore = app.stores.conversations;
  const queue = createConversationWorkQueueTestAdapter();
  const state = app.state;
  await state.connect();
  // Sign in like the dashboard and ACP, so the web Actor id is the User id.
  const viewer = await resolveViewerUser(app, webTestActor.email);
  if (!viewer) throw new Error("Expected a web test viewer");
  return {
    actor: { ...webTestActor, userId: viewer.id },
    app,
    conversationStore,
    queue,
    state,
  };
}

/** Empty-mailbox worker attempt used by resume-routing cases. */
export function emptyConversationTurnAttempt(args: {
  conversationId: string;
  destination: Destination;
}): ConversationWorkerContext["attempt"] {
  return {
    ack: async () => undefined,
    conversationId: args.conversationId,
    destination: args.destination,
    drain: async () => [],
    isFinalAttempt: false,
    messages: [],
  };
}

export type ConversationWebHarness = {
  actor: typeof webTestActor;
  agentRuns: AgentRun[];
  agentRunner: AgentRunner;
  /** Move the harness to an app, and give that app its worker options. */
  conversationWork: (app: AppContext) => ConversationWorkCallbackOptions;
  conversationStore: ConversationStore;
  queue: ConversationWorkQueueTestAdapter;
  /** The app context that the harness drives now. */
  readonly context: AppContext;
  /** The state of the app that the harness drives now. */
  readonly state: StateAdapter;
  /** Worker options for the app that the harness drives now. */
  workOptions: () => ConversationWorkCallbackOptions;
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
  /** Read participant pending-messages, including authorization prompts. */
  pendingMessages: (
    conversationId: string,
  ) => Promise<ConversationPendingMessagesReport>;
  /** Load durable assistant/user history for one conversation. */
  historyTexts: (conversationId: string) => Promise<string[]>;
  /** Read the status that the dashboard API reports for one conversation. */
  status: (conversationId: string) => Promise<ConversationReportStatus>;
};

/**
 * Build the production Conversation route, queue, and agent path.
 * Fake only model generation at the agent Run boundary.
 */
export async function createConversationWebHarness(
  appContext: AppContext,
  streamFn: AgentRequestStreamFn = streamReplies(
    "Conversation request complete.",
  ),
): Promise<ConversationWebHarness> {
  const conversationStore = appContext.stores.conversations;
  const queue = createConversationWorkQueueTestAdapter();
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
    createConversationWork({
      app,
      agentRunner,
      conversationStore,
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
      return { conversationStore, queue, run: work.run };
    },
    conversationStore,
    queue,
    get context() {
      return app;
    },
    get state() {
      return app.state;
    },
    workOptions: () => ({ conversationStore, queue, run: work.run }),
    setModelStream(next: AgentRequestStreamFn) {
      modelStream = next;
    },
    start: async ({ idempotencyKey, message }) => {
      const accepted = await createAndEnqueueConversation(
        app,
        {
          actor,
          idempotencyKey,
          message,
        },
        { conversationStore, queue, state: app.state },
      );
      return {
        conversationId: accepted.conversationId,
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
        { conversationStore, queue, state: app.state },
      );
      return { messageId: accepted.messageId };
    },
    drain: async () => {
      for (let i = 0; i < 12 && queue.hasQueuedMessages(); i += 1) {
        await processConversationQueueMessage(app, queue.takeMessage(), {
          conversationStore,
          queue,
          run: work.run,
        });
      }
      if (queue.hasQueuedMessages()) {
        throw new Error("queue still has work after drain");
      }
    },
    pendingMessages: async (conversationId) => {
      const response = await api().request(
        `http://localhost/api/conversations/${encodeURIComponent(conversationId)}/pending-messages`,
      );
      if (response.status !== 200) {
        throw new Error(
          `pending-messages failed: ${response.status} ${await response.text()}`,
        );
      }
      return conversationPendingMessagesReportSchema.parse(
        await response.json(),
      );
    },
    status: async (conversationId) => {
      const response = await api().request(
        `http://localhost/api/conversations/${encodeURIComponent(conversationId)}`,
      );
      if (response.status !== 200) {
        throw new Error(
          `conversation detail failed: ${response.status} ${await response.text()}`,
        );
      }
      return conversationDetailReportSchema.parse(await response.json()).status;
    },
    historyTexts: async (conversationId) => {
      const history =
        await appContext.stores.events.loadMessageHistory(conversationId);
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
export async function storeConversationStop(
  app: AppContext,
  conversationId: string,
  stoppedAtMs = Date.now(),
): Promise<void> {
  await app.sql
    .db()
    .update(juniorConversations)
    .set({ stoppedAt: new Date(stoppedAtMs) })
    .where(eq(juniorConversations.conversationId, conversationId));
}

/** Return the texts of the skipped Messages that core compat writes for held input. */
export async function stoppedConversationMessageTexts(
  app: AppContext,
  conversationId: string,
): Promise<string[]> {
  const history = await app.stores.events.loadMessageHistory(conversationId);
  return projectConversationMessages(history)
    .filter((message) => message.meta?.skippedReason === "stopped conversation")
    .map((message) => message.text);
}

/** Return the texts of the notes that keep input a Conversation held. */
export async function heldInputNoteTexts(
  app: AppContext,
  conversationId: string,
): Promise<string[]> {
  const { events } = await app.stores.events.query(conversationId, {
    limit: 1_000,
    types: ["structured_event"],
  });
  return events.flatMap(({ data }) => {
    if (
      data.type !== "structured_event" ||
      data.name !== conversationNoteEvent.eventName
    ) {
      return [];
    }
    // The schema makes `text` a string.
    const text = conversationNoteEvent.parse(data.content)["text"] as string;
    return text.startsWith("This input was held") ? [text] : [];
  });
}

/**
 * Follow the `readConversationEvent` pointer of a held-input note and return
 * the saved Message's text, as the agent would read it.
 */
export async function readHeldInputPointer(
  app: AppContext,
  conversationId: string,
  note: string,
): Promise<string> {
  const seq = Number(/readConversationEvent seq (\d+)/.exec(note)?.[1]);
  const { events } = await app.stores.events.query(conversationId, {
    afterSeq: seq - 1,
    limit: 1,
  });
  const data = events[0]?.seq === seq ? events[0].data : undefined;
  if (data?.type !== "message") throw new Error(`No Message at seq ${seq}`);
  return data.text;
}

/** Run a mailbox Turn worker on the mailbox work of one queue message. */
export function requireConversationTurn(
  app: AppContext,
  worker: (
    context: ConversationWorkerContext,
    resolved: MailboxTurnWork,
  ) => Promise<ConversationWorkerResult>,
) {
  return async (
    context: ConversationWorkerContext,
  ): Promise<ConversationWorkerResult> => {
    const resolved = await resolveMailboxTurnWork(app, context);
    if (!resolved) {
      throw new Error("Expected Conversation mailbox work");
    }
    return await worker(context, resolved);
  };
}
