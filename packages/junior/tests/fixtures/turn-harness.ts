import { saveSlackTimezone, upsertIdentity } from "@/chat/identities/sql";
import { createToolsFor } from "@/app/tool-support/create-tools";
import { staticToolDefinitions } from "@/app/tool-support/registry";
import { engineQueue } from "@/core/engine-context";
import { recordThreadInputsTaken } from "@/threads/sql/input-messages";
import { recordThreadTurnsChanged } from "@/threads/sql/stored-status";
import { randomInt, randomUUID } from "node:crypto";
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import { expect } from "vitest";
import { withFeatures, type AppContext } from "@/app/context";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  destinationSchema,
  exactDestinationKey,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import type { Location } from "@/records/location";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { projectThreadEvents } from "@/threads/pi-messages";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import { findInputTurn } from "@/core/turn/inbox";
import { appendInput, placeInputs } from "@/core/turn/schedule";
import type { ToolDefinition } from "@/core/tool";
import {
  MIN_STEP_BUDGET_MS,
  STEP_DEADLINE_BUFFER_MS,
} from "@/core/turn/advance";
import {
  juniorThreads,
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
import { turnEndTelemetry } from "@/turn-records/turn-end-telemetry";
import {
  LEASE_MS,
  staticTools,
  userText,
  withStepClient,
  type TestToolsBuilder,
} from "./turn-engine";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import { automationTurnEndedConsumer } from "@/automations/turn-ended";
import { slackReceiptTurnEndedConsumer } from "@/chat/providers/slack/turn-receipts";
import { deliverSlackSignIn } from "@/chat/slack/oauth-private-delivery";
import { deliveryRetryConsumer } from "@/delivery/deliver";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";
import { turnGroupKey } from "@/turn-inputs/group-key";
import type { TurnInputPayload } from "@/turn-records/input-payload";
import { emulatedModelClient } from "./ai-emulator";
import { createInProcessQueue, type InProcessQueue } from "./in-process-queue";
import {
  createRecordingDelivery,
  type RecordedSend,
} from "./recording-delivery";
import { buildJuniorSqlThread, createJuniorSqlFixture } from "./sql";
import {
  engineLogger,
  type HostEngineContext,
} from "@/turn-records/scheduling";
import { turnEndRecorder } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-records/tracer";

type SlackLocation = Extract<Location, { provider: "slack" }>;

const MAX_ROUNDS = 20;

export const ONE_STEP_LEASE_MS =
  STEP_DEADLINE_BUFFER_MS + MIN_STEP_BUDGET_MS - 1_000;

export function hostTurnTools(appContext: AppContext): TestToolsBuilder {
  const app = appContext;
  return createTurnTools(
    {
      createTools: createToolsFor(app),
      executor: appContext.sql,
      app,
      deliverSlackSignIn,
    },
    app.config.bot,
  );
}

export const ACTOR = {
  platform: "slack",
  teamId: "T123",
  userId: "U123",
} as const satisfies TurnInputPayload["actor"];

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

export function turnContext(...sections: string[]) {
  return userText(turnContextText(...sections));
}

export function capabilitySections() {
  return expect.objectContaining({
    role: "system",
    sections: expect.objectContaining({
      "available-skills": expect.stringContaining("<available-skills>"),
    }),
  });
}

export function instructionText(text: string): string {
  return `<current-instruction author_id="${ACTOR.userId}">\n${text}\n</current-instruction>`;
}

export function personText(text: string) {
  return userText(instructionText(text));
}

function harnessDestinationKey(destination: TurnDestination): string {
  const parsed = destinationSchema.safeParse(destination);
  return parsed.success
    ? exactDestinationKey(parsed.data)
    : JSON.stringify(destination);
}

type AppendedInput = { inputId: string; idempotencyKey: string };

type SentInput = AppendedInput & { turnId: string };

type HarnessInput = {
  text: string;
  actorIdentityId?: string;
  actor?: TurnInputPayload["actor"];
  runtimeInput?: TurnInputPayload["runtimeInput"];
  storedAttachments?: TurnInputPayload["storedAttachments"];
  source?: Source;
  destination?: TurnDestination | null;
  slackReceiptTs?: string;
};

export type TurnHarness = {
  threadId: string;
  location: SlackLocation;
  engineCtx: HostEngineContext;
  queue: InProcessQueue;
  append: (input: HarnessInput) => Promise<AppendedInput>;
  send: (input: HarnessInput) => Promise<SentInput>;
  inputTurn: (input: AppendedInput) => Promise<string | undefined>;
  withAppQueue: (app: AppContext) => AppContext;
  runWake: () => Promise<void>;
  runUntilIdle: () => Promise<void>;
  advanceTime: (seconds: number) => Promise<void>;
  turn: (turnId: string) => Promise<typeof juniorTurns.$inferSelect>;
  events: () => ReturnType<
    ReturnType<typeof createSqlThreadEventStore>["loadCurrentHistory"]
  >;
  history: () => Promise<ReturnType<typeof projectThreadEvents>["messages"]>;
  addActor: () => Promise<string>;
  addParent: () => Promise<string>;
  destination: Destination;
  sends: () => RecordedSend[];
  failNextSend: (error: Error) => void;
  holdNextSend: () => { started: Promise<void>; release: () => void };
  close: () => Promise<void>;
};

export async function storeActorTimezone(app: AppContext): Promise<void> {
  await upsertIdentity(app, app.sql, {
    kind: "user",
    provider: "slack",
    providerSubjectId: ACTOR.userId,
    providerTenantId: ACTOR.teamId,
  });
  await saveSlackTimezone(app.sql.db(), ACTOR, "America/Los_Angeles");
}

export async function createTurnHarness(
  app: AppContext,
  {
    tools = [],
    leaseMs = LEASE_MS,
    threadId: givenThreadId,
    attachmentStorage,
  }: {
    tools?: ToolDefinition[] | TestToolsBuilder;
    leaseMs?: number;
    threadId?: string;
    attachmentStorage?: AttachmentStorage;
  } = {},
): Promise<TurnHarness> {
  const fixture = await createJuniorSqlFixture();
  const db = fixture.sql.db();
  const threadTs = `${randomInt(1e9, 2e9)}.${randomInt(1e5, 1e6)}`;
  const threadId = givenThreadId ?? `slack:C123:${threadTs}`;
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
    const parentThreadId = `parent:${randomUUID()}`;
    await db.insert(juniorThreads).values(
      buildJuniorSqlThread({
        threadId: parentThreadId,
        kind: "thread",
        destination: null,
        actor: null,
      }),
    );
    await db
      .update(juniorThreads)
      .set({
        parentThreadId,
        rootThreadId: parentThreadId,
      })
      .where(eq(juniorThreads.threadId, threadId));
    return parentThreadId;
  }
  const actorIdentityId = await addActor();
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
  await db.insert(juniorThreads).values(
    buildJuniorSqlThread({
      threadId,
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
    queue: engineQueue(queue, TURN_WAKE_TOPIC),
    queueSecret: app.config.secrets.juniorSecret,
    state: app.state,
    log: engineLogger,
    tracer: engineTracer,
    owner: "worker-a",
    leaseMs,
    recordTurnEnd: turnEndRecorder(app),
    recordTurnsChanged: recordThreadTurnsChanged,
    recordInputsTaken: recordThreadInputsTaken,
    reportTurnEnded: turnEndTelemetry(
      { executor: fixture.sql, app },
      app.config.bot,
    ),
  };
  queue.mount(
    TURN_WAKE_TOPIC,
    await turnWakeConsumer(engineCtx, {
      listToolDefinitions: staticToolDefinitions,
      app: app,
      client: (wrapSend) => emulatedModelClient(app, wrapSend),
      bot: app.config.bot,
      tools: withStepClient(
        typeof tools === "function" ? tools : staticTools(tools),
      ),
      attachmentStorage,
      delivery: recording.delivery,
    }),
  );
  queue.mount(
    TURN_ENDED_TOPIC,
    turnEndedConsumer(engineCtx, recording.delivery, app),
  );
  queue.mount(
    TURN_SETTLED_TOPIC,
    automationTurnEndedConsumer(app, engineCtx),
    "automations",
  );
  queue.mount(
    TURN_SETTLED_TOPIC,
    slackReceiptTurnEndedConsumer(app, engineCtx),
    "slack",
  );
  queue.mount(
    DELIVERY_RETRY_TOPIC,
    deliveryRetryConsumer(
      app,
      engineCtx,
      recording.delivery,
      app.config.bot.name,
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
    const source =
      input.source ??
      (input.slackReceiptTs
        ? { ...slackSource, messageTs: input.slackReceiptTs }
        : slackSource);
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
    const actor = input.actorIdentityId ?? actorIdentityId;
    const destination =
      input.destination === undefined ? slackDestination : input.destination;
    await appendInput(engineCtx, {
      threadId,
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
      threadId,
      idempotencyKey: input.idempotencyKey,
    });
    return turn?.turnId;
  }

  async function send(input: HarnessInput): Promise<SentInput> {
    const appended = await append(input);
    await placeInputs(engineCtx, threadId, createTurnPlacementRules(app));
    const turnId = await inputTurn(appended);
    if (!turnId) {
      throw new Error(`Input ${appended.inputId} still waits for a Turn`);
    }
    return { ...appended, turnId };
  }

  function withAppQueue(app: AppContext): AppContext {
    return withFeatures({ ...app, queue });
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
          eq(juniorTurns.threadId, threadId),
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
          eq(juniorTurnOutbox.threadId, threadId),
          isNotNull(juniorTurnOutbox.nextAttemptAt),
        ),
      );
  }

  async function runUntilIdle() {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const wakes = await queue.runUntilIdle(TURN_WAKE_TOPIC);
      const ends = await queue.runUntilIdle(TURN_ENDED_TOPIC);
      const settled = await queue.runUntilIdle(TURN_SETTLED_TOPIC);
      const retries = await queue.runUntilIdle(DELIVERY_RETRY_TOPIC);
      if (wakes + ends + settled + retries === 0) {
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
    createSqlThreadEventStore(fixture.sql, app.state).loadCurrentHistory(
      threadId,
    );

  return {
    threadId,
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
    history: async () => projectThreadEvents(await events()).messages,
    addActor,
    addParent,
    destination: slackDestination,
    sends: recording.sends,
    failNextSend: recording.failNext,
    holdNextSend: recording.holdNext,
    close: () => fixture.close(),
  };
}
