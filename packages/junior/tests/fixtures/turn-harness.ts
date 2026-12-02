// The harness of core's Turn engine integration tests. It runs the real path
// from an input to a Slack post: `appendInput`, the host's placement rules,
// wake consumer and prompt layouts, and the host's Turn-ended consumer.
// Only the edges outside Junior are fakes: the AI emulator answers the model
// requests, MSW captures the Slack API calls, and an in-process queue holds
// each message until the test delivers it. Postgres is real. Each harness has
// its own Conversation, Actor and queue, so the ids keep tests apart in the
// shared database.
import { randomInt, randomUUID } from "node:crypto";
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import { expect } from "vitest";
import { type AppContext } from "@/app/context";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  destinationSchema,
  exactDestinationKey,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import type { Location } from "@/chat/conversations/location";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { projectConversationEvents } from "@/chat/pi/conversation-events";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { findInputTurn } from "@/core/turn/inbox";
import { appendInput, placeInputs } from "@/core/turn/schedule";
import type { ModelClient } from "@/core/model/client";
import type { ToolDefinition } from "@/core/tool";
import {
  MIN_STEP_BUDGET_MS,
  STEP_DEADLINE_BUFFER_MS,
  type AdvanceTurnOptions,
} from "@/core/turn/advance";
import {
  juniorConversations,
  juniorDestinations,
  juniorIdentities,
  juniorTurnInbox,
  juniorTurnOutbox,
  juniorTurns,
} from "@/db/schema";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import { turnWakeConsumer } from "@/turn-steps/consumer";
import { createTurnPlacementRules } from "@/turn-steps/placement-rules";
import { createTurnTools } from "@/turn-steps/tools";
import { turnEndTelemetry } from "@/turn-steps/turn-end-telemetry";
import {
  appDatabaseFixture,
  LEASE_MS,
  staticTools,
  userText,
} from "./turn-engine";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import { automationTurnEndedConsumer } from "@/chat/automations/turn-ended";
import { slackReceiptTurnEndedConsumer } from "@/chat/providers/slack/turn-receipts";
import { deliveryRetryConsumer } from "@/delivery/deliver";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";
import { turnGroupKey } from "@/turn-steps/group-key";
import type { TurnInputPayload } from "@/turn-steps/input-payload";
import { emulatedModelClient } from "./ai-emulator";
import { createInProcessQueue, type InProcessQueue } from "./in-process-queue";
import {
  createRecordingDelivery,
  type RecordedSend,
} from "./recording-delivery";
import { buildJuniorSqlConversation, createJuniorSqlFixture } from "./sql";
import {
  engineLogger,
  type HostEngineContext,
} from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";

type SlackLocation = Extract<Location, { provider: "slack" }>;

// A run that goes through more rounds than this is a loop, not a drain. One
// round delivers every due wake, then every due Turn-ended message.
const MAX_ROUNDS = 20;

/**
 * A lease that leaves less than `MIN_STEP_BUDGET_MS` before the deadline, so
 * each wake runs one step, then yields to the next wake.
 */
export const ONE_STEP_LEASE_MS =
  STEP_DEADLINE_BUFFER_MS + MIN_STEP_BUDGET_MS - 1_000;

/** The host's step tools, as the app builds them, with the app's limits. */
export function hostTurnTools(
  appContext: AppContext,
): AdvanceTurnOptions["tools"] {
  const app = appContext;
  return createTurnTools({ executor: appContext.sql, app }, app.config.bot);
}

/** The Actor that sends a harness's inputs unless a test names another. */
export const ACTOR = {
  platform: "slack",
  teamId: "T123",
  userId: "U123",
} as const satisfies TurnInputPayload["actor"];

/**
 * Matches the text of the Turn context that the host's layout adds before
 * the inputs of a step, with each of `sections` in it, in order.
 */
export function turnContextText(...sections: string[]) {
  const escaped = sections.map((section) =>
    section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return expect.stringMatching(
    new RegExp(
      `^<runtime-turn-context>\\n${escaped.map((section) => `[^]*${section}`).join("")}[^]*</runtime-turn-context>$`,
    ),
  );
}

/** Matches the stored Turn context, with each of `sections` in its text. */
export function turnContext(...sections: string[]) {
  return userText(turnContextText(...sections));
}

/**
 * Matches the stored system message of main's capability sections, with the
 * discovered skills, which the first step of a Conversation adds before its
 * Turn context.
 */
export function capabilitySections() {
  return expect.objectContaining({
    role: "system",
    sections: expect.objectContaining({
      "available-skills": expect.stringContaining("<available-skills>"),
    }),
  });
}

/** The prompt text of a person's input that `ACTOR` sent from Slack. */
export function instructionText(text: string): string {
  return `<current-instruction author_id="${ACTOR.userId}">\n${text}\n</current-instruction>`;
}

/** Matches the stored form of a person's input that `ACTOR` sent from Slack. */
export function personText(text: string) {
  return userText(instructionText(text));
}

/** An input that `append` stored: its inbox row and its idempotency key. */
// The key that ingress gives a Destination. A test's Destination that the
// host cannot send to gets its JSON.
function harnessDestinationKey(destination: TurnDestination): string {
  const parsed = destinationSchema.safeParse(destination);
  return parsed.success
    ? exactDestinationKey(parsed.data)
    : JSON.stringify(destination);
}

type AppendedInput = { inputId: string; idempotencyKey: string };

/** An input that `send` placed: its inbox row and its Turn. */
type SentInput = AppendedInput & { turnId: string };

type HarnessInput = {
  text: string;
  /** Another person's Identity, from `addActor`. */
  actorIdentityId?: string;
  actor?: TurnInputPayload["actor"];
  runtimeInput?: TurnInputPayload["runtimeInput"];
  storedAttachments?: TurnInputPayload["storedAttachments"];
  source?: Source;
  destination?: TurnDestination | null;
  /**
   * The Slack message ts of a mention that Slack ingress gave the
   * processing reaction, as its receipt.
   */
  slackReceiptTs?: string;
};

/** One Conversation on the real Turn engine path, and its queue. */
export type TurnHarness = {
  conversationId: string;
  /** The Slack thread that the Conversation delivers to. */
  location: SlackLocation;
  /** The context that core runs with: the test database and this queue. */
  engineCtx: HostEngineContext;
  /** Holds the messages that core sends until the test delivers them. */
  queue: InProcessQueue;
  /**
   * Appends an input from the Slack thread, as a Source does, and leaves it
   * waiting with its wake. `source` and `destination` replace the thread's,
   * and a null `destination` answers only in the history.
   */
  append: (input: HarnessInput) => Promise<AppendedInput>;
  /**
   * Appends an input, then runs the placement that its wake's loop runs
   * first, so a test reads its Turn before it delivers the wake. Throws when
   * the input still waits; `append` then.
   */
  send: (input: HarnessInput) => Promise<SentInput>;
  /** The Turn that an input is in, once a placement placed it. */
  inputTurn: (input: AppendedInput) => Promise<string | undefined>;
  /**
   * `app` with this harness's queue as its queue, so that a Source's own
   * send, such as a timer heartbeat on the core Turn engine, reaches the
   * harness.
   */
  withAppQueue: (app: AppContext) => AppContext;
  /** Delivers the next due wake. Throws when none is due. */
  runWake: () => Promise<void>;
  /**
   * Delivers due wakes, Turn-ended and delivery retry messages until none
   * is left.
   */
  runUntilIdle: () => Promise<void>;
  /**
   * Moves time forward by `seconds` for the queue's delays and for the
   * Conversation's retry backoffs (`not_before`), waits (`wait_until`) and
   * reply retry waits (`next_attempt_at`), which use the database clock.
   */
  advanceTime: (seconds: number) => Promise<void>;
  turn: (turnId: string) => Promise<typeof juniorTurns.$inferSelect>;
  /** The stored history events of the Conversation, oldest first. */
  events: () => ReturnType<
    ReturnType<typeof createSqlConversationEventStore>["loadCurrentHistory"]
  >;
  /** The Conversation history as the model reads it. */
  history: () => Promise<
    ReturnType<typeof projectConversationEvents>["messages"]
  >;
  /** Runs the next wakes with `app` and `tools`, as a new deployment does. */
  deploy: (
    app: AppContext,
    tools: ToolDefinition[] | AdvanceTurnOptions["tools"],
  ) => Promise<void>;
  /** Stores another person's Identity, whose inputs take their own Turns. */
  addActor: () => Promise<string>;
  /**
   * Stores a root Conversation as the Conversation's parent, so it is a
   * child agent, and returns the parent's id.
   */
  addParent: () => Promise<string>;
  /** Where `send` says its inputs' answers go unless a test names another. */
  destination: Destination;
  /** Every try of a reply's send, oldest first. */
  sends: () => RecordedSend[];
  /** Makes the next try of a send throw `error`. */
  failNextSend: (error: Error) => void;
  /**
   * Holds the next try of a send open until `release`. `started` resolves
   * when the try begins.
   */
  holdNextSend: () => { started: Promise<void>; release: () => void };
  close: () => Promise<void>;
};

/**
 * Creates a root Slack Conversation and its queue for one test. The host's
 * Turn steps give the model `tools`: the same list at every step, or what a
 * tools builder, such as the host's own, gives each step. `leaseMs` is the
 * function duration that each wake has. `conversationId` replaces the
 * thread's own, such as for an Automation run's Conversation.
 */
export async function createTurnHarness(
  app: AppContext,
  {
    tools = [],
    leaseMs = LEASE_MS,
    conversationId: givenConversationId,
    attachmentStorage,
    nativeToolChanges,
    appDatabase = false,
    client,
  }: {
    tools?: ToolDefinition[] | AdvanceTurnOptions["tools"];
    leaseMs?: number;
    conversationId?: string;
    attachmentStorage?: AttachmentStorage;
    nativeToolChanges?: boolean;
    appDatabase?: boolean;
    client?: ModelClient;
  } = {},
): Promise<TurnHarness> {
  const fixture = appDatabase
    ? await appDatabaseFixture(app)
    : await createJuniorSqlFixture();
  const db = fixture.sql.db();
  const threadTs = `${randomInt(1e9, 2e9)}.${randomInt(1e5, 1e6)}`;
  const conversationId = givenConversationId ?? `slack:C123:${threadTs}`;
  const location: SlackLocation = {
    id: "location:slack:T123:C123",
    provider: "slack",
    teamId: "T123",
    channelId: "C123",
    threadTs,
  };
  async function addActor() {
    const id = `identity:${randomUUID()}`;
    await db.insert(juniorIdentities).values({
      createdAt: new Date(),
      id,
      kind: "user",
      provider: "slack",
      providerSubjectId: `U${randomUUID()}`,
      providerTenantId: ACTOR.teamId,
      updatedAt: new Date(),
    });
    return id;
  }
  async function addParent() {
    const parentConversationId = `parent:${randomUUID()}`;
    await db.insert(juniorConversations).values(
      buildJuniorSqlConversation({
        conversationId: parentConversationId,
        kind: "thread",
        destination: null,
        actor: null,
      }),
    );
    await db
      .update(juniorConversations)
      .set({ parentConversationId, rootConversationId: parentConversationId })
      .where(eq(juniorConversations.conversationId, conversationId));
    return parentConversationId;
  }
  const actorIdentityId = await addActor();
  // The Location's Destination row, so a Slack input's step saves the same
  // Location.
  await db
    .insert(juniorDestinations)
    .values({
      createdAt: new Date(),
      id: location.id,
      kind: "channel",
      metadata: { platform: "slack" },
      provider: "slack",
      providerDestinationId: location.channelId,
      providerTenantId: location.teamId,
      updatedAt: new Date(),
      visibility: "unknown",
    })
    .onConflictDoNothing();
  await db.insert(juniorConversations).values(
    // No legacy destination or actor, as main's Conversation store writes
    // a row, so its reads, such as Guardian's, accept it.
    buildJuniorSqlConversation({
      conversationId,
      location,
      kind: "thread",
      destination: null,
      actor: null,
    }),
  );

  const queue = createInProcessQueue();
  const recording = createRecordingDelivery();
  const engineCtx: HostEngineContext = {
    executor: fixture.sql,
    queue,
    queueSecret: app.config.secrets.juniorSecret,
    state: app.state,
    log: engineLogger,
    tracer: engineTracer,
    owner: "worker-a",
    leaseMs,
    reportTurnEnded: turnEndTelemetry(
      { executor: fixture.sql },
      app.config.bot,
    ),
  };
  const wakeConsumer = (
    deployed: AppContext,
    deployedTools: ToolDefinition[] | AdvanceTurnOptions["tools"],
  ) =>
    turnWakeConsumer(engineCtx, {
      app: deployed,
      client: client ?? emulatedModelClient(deployed, { nativeToolChanges }),
      bot: deployed.config.bot,
      tools:
        typeof deployedTools === "function"
          ? deployedTools
          : staticTools(deployedTools),
      attachmentStorage,
    });
  let wake = await wakeConsumer(app, tools);
  queue.mount(TURN_WAKE_TOPIC, {
    handler: (payload, metadata) => wake.handler(payload, metadata),
    retry: (error, metadata) => wake.retry(error, metadata),
  });
  queue.mount(
    TURN_ENDED_TOPIC,
    turnEndedConsumer(engineCtx, recording.delivery, app),
  );
  queue.mount(
    TURN_ENDED_TOPIC,
    automationTurnEndedConsumer(app, engineCtx, recording.delivery),
    "automations",
  );
  queue.mount(
    TURN_ENDED_TOPIC,
    slackReceiptTurnEndedConsumer(app, engineCtx),
    "slack",
  );
  queue.mount(
    DELIVERY_RETRY_TOPIC,
    deliveryRetryConsumer(
      app,
      engineCtx,
      recording.delivery,
      app.config.bot.userName,
    ),
  );

  const slackSource: Source = {
    kind: "slack",
    teamId: location.teamId,
    channelId: location.channelId,
    visibility: "public",
    threadTs,
  };
  const slackDestination: Destination = {
    platform: "slack",
    teamId: location.teamId,
    channelId: location.channelId,
    threadTs,
  };

  async function append(input: HarnessInput): Promise<AppendedInput> {
    const payload: TurnInputPayload = {
      text: input.text,
      actor: input.actor ?? ACTOR,
      ...(input.runtimeInput
        ? { runtimeInput: input.runtimeInput }
        : undefined),
      ...(input.slackReceiptTs ? { slackReceipt: true } : undefined),
      ...(input.storedAttachments
        ? { storedAttachments: input.storedAttachments }
        : undefined),
    };
    const idempotencyKey = `slack-event:${randomUUID()}`;
    const source =
      input.source ??
      (input.slackReceiptTs
        ? { ...slackSource, messageTs: input.slackReceiptTs }
        : slackSource);
    const actor = input.actorIdentityId ?? actorIdentityId;
    const destination =
      input.destination === undefined ? slackDestination : input.destination;
    await appendInput(engineCtx, {
      conversationId,
      actorIdentityId: actor,
      groupKey: turnGroupKey(actor, source),
      payload,
      idempotencyKey,
      sentAt: new Date(),
      source,
      destination,
      destinationKey: destination ? harnessDestinationKey(destination) : null,
      delivery: "interrupt",
    });
    const [row] = await db
      .select({ id: juniorTurnInbox.id })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.idempotencyKey, idempotencyKey));
    return { inputId: row!.id, idempotencyKey };
  }

  async function inputTurn(input: AppendedInput) {
    const turn = await findInputTurn(engineCtx, {
      conversationId,
      idempotencyKey: input.idempotencyKey,
    });
    return turn?.turnId;
  }

  async function send(input: HarnessInput): Promise<SentInput> {
    const appended = await append(input);
    await placeInputs(engineCtx, conversationId, createTurnPlacementRules(app));
    const turnId = await inputTurn(appended);
    if (!turnId) {
      throw new Error(`Input ${appended.inputId} still waits for a Turn`);
    }
    return { ...appended, turnId };
  }

  function withAppQueue(app: AppContext): AppContext {
    return { ...app, queue };
  }

  async function runWake() {
    if (!(await queue.deliverNext(TURN_WAKE_TOPIC))) {
      throw new Error("No wake is due");
    }
  }

  async function advanceTime(seconds: number) {
    queue.advanceTime(seconds);
    const back = sql`${seconds}::integer * interval '1 second'`;
    await db
      .update(juniorTurns)
      .set({
        notBefore: sql`${juniorTurns.notBefore} - ${back}`,
        waitUntil: sql`${juniorTurns.waitUntil} - ${back}`,
      })
      .where(
        and(
          eq(juniorTurns.conversationId, conversationId),
          or(
            isNotNull(juniorTurns.notBefore),
            isNotNull(juniorTurns.waitUntil),
          ),
        ),
      );
    await db
      .update(juniorTurnOutbox)
      .set({ nextAttemptAt: sql`${juniorTurnOutbox.nextAttemptAt} - ${back}` })
      .where(
        and(
          eq(juniorTurnOutbox.conversationId, conversationId),
          isNotNull(juniorTurnOutbox.nextAttemptAt),
        ),
      );
  }

  async function runUntilIdle() {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const wakes = await queue.runUntilIdle(TURN_WAKE_TOPIC);
      const ends = await queue.runUntilIdle(TURN_ENDED_TOPIC);
      const retries = await queue.runUntilIdle(DELIVERY_RETRY_TOPIC);
      if (wakes + ends + retries === 0) {
        return;
      }
    }
    throw new Error(`The Turn engine was not idle after ${MAX_ROUNDS} rounds`);
  }

  async function turn(turnId: string) {
    const [row] = await db
      .select()
      .from(juniorTurns)
      .where(eq(juniorTurns.id, turnId));
    if (!row) {
      throw new Error(`No Turn ${turnId}`);
    }
    return row;
  }

  const events = () =>
    createSqlConversationEventStore(fixture.sql, app.state).loadCurrentHistory(
      conversationId,
    );

  return {
    conversationId,
    location,
    engineCtx,
    queue,
    append,
    send,
    inputTurn,
    withAppQueue,
    runWake,
    runUntilIdle,
    advanceTime,
    turn,
    events,
    history: async () => projectConversationEvents(await events()).messages,
    deploy: async (deployed, deployedTools) => {
      wake = await wakeConsumer(deployed, deployedTools);
    },
    addActor,
    addParent,
    destination: slackDestination,
    sends: recording.sends,
    failNextSend: recording.failNext,
    holdNextSend: recording.holdNext,
    close: () => fixture.close(),
  };
}
