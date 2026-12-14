import type { StateAdapter } from "chat";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { topLevelThread } from "./listed";
import {
  assertThreadTakesDestination,
  keepsStoredDestination,
} from "../destination-rule";
import { rootSpaceIdSql } from "@/spaces/tree-space";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import { recordThreadParticipant } from "./participants";
import { readThreadRunMetrics, replaceThreadMetrics } from "../metrics";
import type { StoredSlackActor } from "@/chat/actor";
import {
  normalizeSessionSource,
  parseSessionSource,
  type SessionSource,
} from "@/chat/source";
import type { JuniorSqlDatabase } from "@/db/db";
import type {
  Thread,
  ThreadExecution,
  ThreadRunMetrics,
  ChildThreadKind,
  ThreadSource,
  ThreadStore,
  TopLevelThreadKind,
} from "../store";
import {
  juniorThreads,
  juniorDestinations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import {
  destinationUpsertFromDestination,
  upsertDestination,
} from "./destination-upsert";
import {
  bindProviderThread,
  claimProviderThreadOwner,
  getThreadIdByProviderThread,
  type ProviderThreadBinding,
  type ProviderThreadReference,
} from "./bindings";
import {
  actorFromIdentityRow,
  resolveThreadActorIdentityId,
  mergeActor,
} from "./actor-identity";
import { locationForWrite, locationFromRow } from "./location";
import { threadKindFromRow, ensureThreadRow } from "./thread-row";
import { nextDetailVersion } from "./detail-version";
import { compat__coreWorkOpen } from "./compat__core-work";
import { mainExecutionIsActiveSql } from "./status";
import { setThreadStatus } from "./stored-status";
import {
  destinationFromRow,
  executionStatusFromValue,
  msFromDate,
  requiredMsFromDate,
  sourceFromValue,
} from "./row-decode";
import {
  copiesRootVisibility,
  isTopLevel,
  keepsStoredParent,
  kindAllowsParent,
} from "@/threads/kind-behavior";
import {
  fillMissingTreeVisibility,
  resolveRootVisibility,
} from "@/threads/sql/privacy";
type ThreadRow = typeof juniorThreads.$inferSelect;
type DestinationRow = typeof juniorDestinations.$inferSelect;
type IdentityRow = typeof juniorIdentities.$inferSelect;
interface ThreadReadRow {
  conversation: ThreadRow;
  destination: DestinationRow | null;
  actorIdentity: IdentityRow | null;
  actorUserDisplayName: string | null;
  treeSpaceId: string | null;
}

const treeSpaceIdColumn = rootSpaceIdSql(juniorThreads);

const CONVERSATION_MUTATION_LOCK_PREFIX = "junior_conversation";

export async function withThreadMutationLock<T>(
  executor: JuniorSqlDatabase,
  conversationId: string,
  callback: () => Promise<T>,
): Promise<T> {
  return await executor.transaction(
    async () =>
      await executor.withLock(
        `${CONVERSATION_MUTATION_LOCK_PREFIX}:${conversationId}`,
        callback,
      ),
  );
}

function now(): number {
  return Date.now();
}
function dateFromMs(ms: number): Date {
  return new Date(ms);
}
function tenantId(value: string | undefined): string {
  return value ?? "";
}

function threadFromRow(readRow: ThreadReadRow): Thread {
  const row = readRow.conversation;
  const visibility = row.visibility ?? undefined;
  if (row.schemaVersion !== 1) {
    throw new Error("Conversation record schema version is invalid");
  }
  if (row.destination !== null && readRow.destination === null) {
    throw new Error("Conversation legacy destination is not migrated");
  }
  if (row.actor !== null && readRow.actorIdentity === null) {
    throw new Error("Conversation legacy actor is not migrated");
  }
  const destination = destinationFromRow(readRow.destination);
  const actor = actorFromIdentityRow(
    readRow.actorIdentity,
    readRow.actorUserDisplayName,
  );
  if (readRow.destination !== null && !destination) {
    throw new Error("Conversation record destination is invalid");
  }
  const source =
    row.source === undefined || row.source === null
      ? undefined
      : sourceFromValue(row.source);
  if (row.source !== undefined && row.source !== null && !source) {
    throw new Error("Conversation record source is invalid");
  }
  const sessionSource =
    row.sessionSource === undefined || row.sessionSource === null
      ? undefined
      : parseSessionSource(row.sessionSource);
  if (
    row.sessionSource !== undefined &&
    row.sessionSource !== null &&
    !sessionSource
  ) {
    throw new Error("Conversation record session source is invalid");
  }
  const execution: ThreadExecution = {
    status: executionStatusFromValue(row.executionStatus),
    lastCheckpointAtMs: msFromDate(row.lastCheckpointAt),
    lastEnqueuedAtMs: msFromDate(row.lastEnqueuedAt),
    ...(row.runId ? { runId: row.runId } : undefined),
    updatedAtMs:
      msFromDate(row.executionUpdatedAt) ?? requiredMsFromDate(row.updatedAt),
  };
  const location = locationFromRow(
    row.location,
    readRow.destination,
    sessionSource,
  );
  const spaceId = row.spaceId ?? readRow.treeSpaceId;

  return {
    schemaVersion: 1,
    conversationId: row.conversationId,
    createdAtMs: requiredMsFromDate(row.createdAt),
    lastActivityAtMs: requiredMsFromDate(row.lastActivityAt),
    updatedAtMs: requiredMsFromDate(row.updatedAt),
    execution,
    executionMetrics: {
      durationMs: row.executionDurationMs,
      ...(row.metricRunId ? { runId: row.metricRunId } : undefined),
      ...(row.executionUsage ? { usage: row.executionUsage } : undefined),
    },
    kind: threadKindFromRow(row),
    ...(row.parentConversationId
      ? { parentConversationId: row.parentConversationId }
      : undefined),
    ...(row.rootConversationId
      ? { rootConversationId: row.rootConversationId }
      : undefined),
    ...(spaceId ? { spaceId } : undefined),
    ...(row.archivedAt
      ? { archivedAtMs: row.archivedAt.getTime() }
      : undefined),
    ...(destination ? { destination } : undefined),
    ...(location ? { location } : undefined),
    ...(actor ? { actor } : undefined),
    ...(row.channelName ? { channelName: row.channelName } : undefined),
    ...(source ? { source } : undefined),
    ...(sessionSource ? { sessionSource } : undefined),
    ...(row.title ? { title: row.title } : undefined),
    ...(row.summary ? { summary: row.summary } : undefined),
    ...(msFromDate(row.transcriptPurgedAt) !== undefined
      ? { transcriptPurgedAtMs: msFromDate(row.transcriptPurgedAt) }
      : undefined),
    ...(msFromDate(row.stoppedAt) !== undefined
      ? { stoppedAtMs: msFromDate(row.stoppedAt) }
      : undefined),
    ...(msFromDate(row.deliveryPausedAt) !== undefined
      ? { deliveryPausedAtMs: msFromDate(row.deliveryPausedAt) }
      : undefined),
    ...(visibility ? { visibility } : undefined),
  };
}

function emptyThread(args: {
  conversationId: string;
  destination?: Destination | undefined;
  kind?: TopLevelThreadKind | undefined;
  nowMs: number;
  source?: ThreadSource | undefined;
  sessionSource?: SessionSource;
}): Thread {
  return {
    schemaVersion: 1,
    conversationId: args.conversationId,
    createdAtMs: args.nowMs,
    kind: args.kind ?? "thread",
    lastActivityAtMs: args.nowMs,
    updatedAtMs: args.nowMs,
    ...(args.destination ? { destination: args.destination } : undefined),
    ...(args.source ? { source: args.source } : undefined),
    ...(args.sessionSource ? { sessionSource: args.sessionSource } : undefined),
    execution: {
      status: "idle",
      updatedAtMs: args.nowMs,
    },
  };
}

export class SqlStore implements ThreadStore {
  private readonly executor: JuniorSqlDatabase;
  private readonly app: { state: StateAdapter };

  constructor(executor: JuniorSqlDatabase, state: StateAdapter) {
    this.executor = executor;
    this.app = { state };
  }

  async getConversationIdByProviderConversation(
    args: ProviderThreadReference,
  ): Promise<string | undefined> {
    return await getThreadIdByProviderThread(this.executor, args);
  }

  async bindProviderConversation(args: ProviderThreadBinding): Promise<void> {
    await bindProviderThread(this.executor, args);
  }

  async claimProviderConversation(
    args: ProviderThreadBinding & { atMs: number },
  ): Promise<string> {
    const { atMs, ...binding } = args;
    return await this.executor.transaction(async () => {
      await ensureThreadRow(this.executor, binding.conversationId, atMs, {
        activity: "preserve",
      });
      return await claimProviderThreadOwner(this.executor, binding);
    });
  }

  async createChild(args: {
    childConversationId: string;
    kind: ChildThreadKind;
    parentConversationId: string;
    nowMs?: number;
    source?: ThreadSource;
    title?: string;
  }): Promise<void> {
    const nowMs = args.nowMs ?? now();
    await this.withConversationMutation(args.parentConversationId, async () => {
      await this.withConversationMutation(
        args.childConversationId,
        async () => {
          const existing = await this.get({
            conversationId: args.childConversationId,
          });
          if (existing) {
            if (existing.parentConversationId !== args.parentConversationId) {
              throw new Error(
                `Conversation parent changed for ${args.childConversationId}`,
              );
            }
            if (existing.kind !== args.kind) {
              throw new Error(
                `Conversation kind changed for ${args.childConversationId}`,
              );
            }
            return;
          }
          const parentRow = await this.readConversationRow(
            args.parentConversationId,
          );
          if (!parentRow) {
            throw new Error(
              `Conversation parent is missing for ${args.childConversationId}`,
            );
          }
          const { location } = threadFromRow(parentRow);
          const child: Thread = {
            ...emptyThread({
              conversationId: args.childConversationId,
              nowMs,
              source: args.source,
            }),
            kind: args.kind,
            parentConversationId: args.parentConversationId,
            ...(location ? { location } : undefined),
            ...(args.title ? { title: args.title } : undefined),
          };
          await this.upsertConversation({
            conversation: child,
            destinationId: parentRow.conversation.destinationId ?? undefined,
          });
        },
      );
    });
  }

  async get(args: { conversationId: string }): Promise<Thread | undefined> {
    const row = await this.readConversationRow(args.conversationId);
    if (!row) {
      return undefined;
    }
    return threadFromRow(row);
  }

  async getRunMetrics(args: {
    conversationId: string;
    runId: string;
  }): Promise<ThreadRunMetrics | undefined> {
    return await readThreadRunMetrics(this.executor, args);
  }

  async recordActivity(args: {
    activityAtMs?: number;
    channelName?: string;
    conversationId: string;
    destination?: Destination | undefined;
    nowMs?: number;
    actor?: StoredSlackActor;
    source?: ThreadSource;
    sessionSource?: Source;
    title?: string;
    visibility?: ThreadPrivacy;
    kind?: TopLevelThreadKind;
  }): Promise<void> {
    const nowMs = args.nowMs ?? now();
    const activityAtMs = args.activityAtMs ?? nowMs;
    const sessionSource = normalizeSessionSource(args.sessionSource);
    await this.withConversationMutation(args.conversationId, async () => {
      const stored = await this.readConversationRow(args.conversationId);
      const existing = stored ? threadFromRow(stored) : undefined;
      if (args.destination) {
        assertThreadTakesDestination(existing, args.destination);
      }
      const current =
        existing ??
        emptyThread({
          conversationId: args.conversationId,
          destination: args.destination,
          kind: args.kind,
          nowMs,
          source: args.source,
          ...(sessionSource ? { sessionSource } : undefined),
        });
      const {
        sessionSource: _persistedSessionSource,
        spaceId: _persistedSpaceId,
        visibility: _persistedVisibility,
        ...currentWithoutPersistedSignals
      } = current;
      await this.upsertConversation({
        conversation: {
          ...currentWithoutPersistedSignals,
          destination: current.destination ?? args.destination,
          source: current.source ?? args.source,
          ...(sessionSource ? { sessionSource } : undefined),
          channelName: current.channelName ?? args.channelName,
          actor: mergeActor(current.actor, args.actor),
          title: current.title ?? args.title,
          lastActivityAtMs: Math.max(current.lastActivityAtMs, activityAtMs),
          updatedAtMs: nowMs,
          execution: {
            ...current.execution,
            updatedAtMs: current.execution.updatedAtMs ?? nowMs,
          },
          ...(args.visibility ? { visibility: args.visibility } : undefined),
        },
        stored,
      });
    });
  }
  async recordExecution(args: {
    actorIdentityId?: string | undefined;
    channelName?: string;
    conversationId: string;
    createdAtMs: number;
    destination?: Destination | undefined;
    execution: ThreadExecution;
    lastActivityAtMs: number;
    metrics: ThreadRunMetrics | null;
    actor?: StoredSlackActor;
    source?: ThreadSource;
    title?: string;
    updatedAtMs: number;
    visibility?: ThreadPrivacy;
  }): Promise<void> {
    if (args.metrics && !args.execution.runId) {
      throw new Error("Conversation Run metrics require a Run id");
    }
    await this.withConversationMutation(args.conversationId, async () => {
      const existingRow = await this.readConversationRow(args.conversationId);
      const existing = existingRow ? threadFromRow(existingRow) : undefined;
      if (!existing && !args.destination) {
        return;
      }
      const incomingExecutionAt =
        args.execution.updatedAtMs ?? args.updatedAtMs;
      const existingExecutionAt =
        existing?.execution.updatedAtMs ?? existing?.updatedAtMs ?? 0;
      const latestMetricRunId = existing?.executionMetrics?.runId;
      const olderRunFinished =
        args.metrics !== null &&
        args.execution.runId !== undefined &&
        latestMetricRunId !== undefined &&
        latestMetricRunId !== args.execution.runId &&
        (args.execution.status === "idle" ||
          args.execution.status === "failed") &&
        (await readThreadRunMetrics(this.executor, {
          conversationId: args.conversationId,
          runId: args.execution.runId,
        })) !== undefined;
      const incomingIsFresh =
        !olderRunFinished && incomingExecutionAt >= existingExecutionAt;
      const execution = incomingIsFresh
        ? args.execution
        : (existing?.execution ?? args.execution);
      const actor = mergeActor(existing?.actor, args.actor);
      const source = existing?.source ?? args.source;
      await this.upsertConversation({
        conversation: {
          schemaVersion: 1,
          conversationId: args.conversationId,
          createdAtMs: args.createdAtMs,
          kind: existing?.kind ?? "thread",
          lastActivityAtMs: args.lastActivityAtMs,
          updatedAtMs: args.updatedAtMs,
          ...(existing?.parentConversationId
            ? { parentConversationId: existing.parentConversationId }
            : undefined),
          ...(existing?.location ? { location: existing.location } : undefined),
          ...(args.channelName ? { channelName: args.channelName } : undefined),
          ...(args.destination && !keepsStoredDestination(existing)
            ? { destination: args.destination }
            : undefined),
          ...(actor ? { actor } : undefined),
          ...(source ? { source } : undefined),
          ...(args.title ? { title: args.title } : undefined),
          ...(args.visibility ? { visibility: args.visibility } : undefined),
          execution,
        },
        stored: existingRow,
      });
      if (args.metrics && args.execution.runId) {
        await replaceThreadMetrics(this.executor, {
          actorIdentityId: args.actorIdentityId,
          conversationId: args.conversationId,
          runId: args.execution.runId,
          occurredAtMs: args.createdAtMs,
          updatedAtMs: incomingExecutionAt,
          ...args.metrics,
        });
        if (incomingIsFresh) {
          await this.executor
            .db()
            .update(juniorThreads)
            .set({
              metricRunId: args.execution.runId,
              executionDurationMs: args.metrics.durationMs,
              executionUsage: args.metrics.usage ?? null,
              detailVersion: nextDetailVersion,
            })
            .where(eq(juniorThreads.conversationId, args.conversationId));
        }
      }
    });
  }
  async failLostExecution(args: { conversationId: string }): Promise<void> {
    const conversation = juniorThreads;
    await this.executor.transaction(async () => {
      const db = this.executor.db();
      const failed = await db
        .update(conversation)
        .set({ executionStatus: "failed", detailVersion: nextDetailVersion })
        .where(
          and(
            eq(conversation.conversationId, args.conversationId),
            mainExecutionIsActiveSql(conversation),
          ),
        )
        .returning({ conversationId: conversation.conversationId });
      await setThreadStatus(
        db,
        failed.map((row) => row.conversationId),
        { status: "failed", replaces: "working" },
      );
    });
  }
  async listByActivity(
    args: {
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<Thread[]> {
    const rows = await this.executor
      .db()
      .select({
        conversation: juniorThreads,
        destination: juniorDestinations,
        actorIdentity: juniorIdentities,
        actorUserDisplayName: juniorUsers.displayName,
        treeSpaceId: treeSpaceIdColumn,
      })
      .from(juniorThreads)
      .leftJoin(
        juniorDestinations,
        eq(juniorDestinations.id, juniorThreads.destinationId),
      )
      .leftJoin(
        juniorIdentities,
        eq(juniorIdentities.id, juniorThreads.actorIdentityId),
      )
      .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
      .where(topLevelThread())
      .orderBy(
        desc(juniorThreads.lastActivityAt),
        asc(juniorThreads.conversationId),
      )
      .limit(Math.max(0, args.limit ?? 10_000))
      .offset(Math.max(0, args.offset ?? 0));
    const conversations: Thread[] = [];
    for (const row of rows) {
      conversations.push(threadFromRow(row));
    }
    return conversations;
  }

  async getDestinationVisibility(args: {
    provider: string;
    providerDestinationId: string;
    providerTenantId?: string;
  }): Promise<ThreadPrivacy | undefined> {
    const rows = await this.executor
      .db()
      .select({
        visibility: juniorDestinations.visibility,
      })
      .from(juniorDestinations)
      .where(
        and(
          eq(juniorDestinations.provider, args.provider),
          eq(
            juniorDestinations.providerTenantId,
            tenantId(args.providerTenantId),
          ),
          eq(
            juniorDestinations.providerDestinationId,
            args.providerDestinationId,
          ),
        ),
      );
    const row = rows[0];
    if (!row) {
      return undefined;
    }
    if (row.visibility === "public" || row.visibility === "private") {
      return row.visibility;
    }
    return undefined;
  }

  async recordDestinationVisibility(args: {
    channelName?: string;
    destination: Destination;
    nowMs?: number;
    visibility: ThreadPrivacy;
  }): Promise<void> {
    await upsertDestination(
      this.executor.db(),
      destinationUpsertFromDestination(args),
      args.nowMs ?? Date.now(),
    );
  }

  async findSlackDestinationByName(args: {
    channelName: string;
    teamId: string;
  }): Promise<{ channelId: string; channelName?: string } | undefined> {
    const normalized = args.channelName.trim().replace(/^#/, "").toLowerCase();
    if (!normalized) {
      return undefined;
    }

    const rows = await this.executor
      .db()
      .select({
        channelId: juniorDestinations.providerDestinationId,
        channelName: juniorDestinations.displayName,
      })
      .from(juniorDestinations)
      .where(
        and(
          eq(juniorDestinations.provider, "slack"),
          eq(juniorDestinations.providerTenantId, tenantId(args.teamId)),
          eq(juniorDestinations.kind, "channel"),
          sql`lower(ltrim(${juniorDestinations.displayName}, '#')) = ${normalized}`,
        ),
      )
      .limit(2);

    if (rows.length !== 1) {
      return undefined;
    }
    const row = rows[0];
    if (!row?.channelId) {
      return undefined;
    }
    return {
      channelId: row.channelId,
      ...(row.channelName ? { channelName: row.channelName } : undefined),
    };
  }

  private async withConversationMutation<T>(
    conversationId: string,
    callback: () => Promise<T>,
  ): Promise<T> {
    return await withThreadMutationLock(
      this.executor,
      conversationId,
      callback,
    );
  }

  private async readConversationRow(
    conversationId: string,
  ): Promise<ThreadReadRow | undefined> {
    const rows = await this.executor
      .db()
      .select({
        conversation: juniorThreads,
        destination: juniorDestinations,
        actorIdentity: juniorIdentities,
        actorUserDisplayName: juniorUsers.displayName,
        treeSpaceId: treeSpaceIdColumn,
      })
      .from(juniorThreads)
      .leftJoin(
        juniorDestinations,
        eq(juniorDestinations.id, juniorThreads.destinationId),
      )
      .leftJoin(
        juniorIdentities,
        eq(juniorIdentities.id, juniorThreads.actorIdentityId),
      )
      .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
      .where(eq(juniorThreads.conversationId, conversationId));
    return rows[0];
  }

  private async upsertConversation(args: {
    conversation: Thread;
    destinationId?: string | undefined;
    stored?: ThreadReadRow | undefined;
  }): Promise<void> {
    const { conversation, stored } = args;
    if (
      !kindAllowsParent(conversation.kind, !!conversation.parentConversationId)
    ) {
      throw new Error(
        `Conversation ${conversation.conversationId} kind does not match its parent`,
      );
    }
    if (!conversation.parentConversationId && !conversation.destination) {
      if (!stored && !(await this.get(conversation))) {
        throw new Error(
          `Conversation ${conversation.conversationId} requires a destination at create`,
        );
      }
    }
    const incomingExecutionVersion = sql`coalesce(excluded.execution_updated_at, excluded.updated_at)`;
    const currentExecutionVersion = sql`coalesce(${juniorThreads.executionUpdatedAt}, ${juniorThreads.updatedAt})`;
    const incomingExecutionIsFresh = sql`${incomingExecutionVersion} >= ${currentExecutionVersion}`;
    const upsertedDestination = await upsertDestination(
      this.executor.db(),
      destinationUpsertFromDestination({
        channelName: conversation.channelName,
        conversationId: conversation.conversationId,
        destination: conversation.destination,
        ...(conversation.visibility
          ? { visibility: conversation.visibility }
          : undefined),
      }),
      conversation.updatedAtMs,
      stored?.destination,
    );
    const destinationId = upsertedDestination?.id ?? args.destinationId;
    const visibility = copiesRootVisibility(conversation)
      ? (
          await resolveRootVisibility(
            this.executor,
            conversation.parentConversationId ?? conversation.conversationId,
          )
        ).visibility
      : (upsertedDestination?.visibility ?? null);
    const location = locationForWrite({
      destination: conversation.destination,
      destinationId,
      location: conversation.location,
      sessionSource: conversation.sessionSource,
    });
    const actorIdentityId = await resolveThreadActorIdentityId(
      this.app,
      this.executor,
      conversation,
      stored?.conversation,
    );
    const rootConversationId = conversation.parentConversationId
      ? sql<string | null>`(
          select parent.root_conversation_id
          from junior_conversations parent
          where parent.conversation_id = ${conversation.parentConversationId}
        )`
      : conversation.conversationId;
    const agentConfig = sql`(
      select case when parent.space_id is not null then '{}'::jsonb end
      from junior_conversations parent
      where parent.conversation_id = ${conversation.parentConversationId ?? null}
    )`;
    const spaceId = isTopLevel(conversation)
      ? (conversation.spaceId ?? null)
      : null;
    const db = this.executor.db();
    const prior = db.$with("prior_conversation").as(
      db
        .select({
          actorIdentityId: juniorThreads.actorIdentityId,
          executionStatus: juniorThreads.executionStatus,
          visibility: juniorThreads.visibility,
        })
        .from(juniorThreads)
        .where(eq(juniorThreads.conversationId, conversation.conversationId)),
    );
    const rows = await db
      .with(prior)
      .insert(juniorThreads)
      .values({
        conversationId: conversation.conversationId,
        schemaVersion: 1,
        source: conversation.source ?? null,
        sessionSource: conversation.sessionSource ?? null,
        location: location ?? null,
        destinationId: destinationId ?? null,
        destination: null,
        actorIdentityId: actorIdentityId ?? null,
        creatorIdentityId: null,
        credentialSubjectIdentityId: null,
        actor: null,
        channelName: conversation.channelName ?? null,
        title: conversation.title ?? null,
        createdAt: dateFromMs(conversation.createdAtMs),
        lastActivityAt: dateFromMs(conversation.lastActivityAtMs),
        updatedAt: dateFromMs(conversation.updatedAtMs),
        executionUpdatedAt:
          conversation.execution.updatedAtMs === undefined
            ? null
            : dateFromMs(conversation.execution.updatedAtMs),
        executionStatus: conversation.execution.status,
        runId: conversation.execution.runId ?? null,
        lastCheckpointAt:
          conversation.execution.lastCheckpointAtMs === undefined
            ? null
            : dateFromMs(conversation.execution.lastCheckpointAtMs),
        lastEnqueuedAt:
          conversation.execution.lastEnqueuedAtMs === undefined
            ? null
            : dateFromMs(conversation.execution.lastEnqueuedAtMs),
        parentConversationId: conversation.parentConversationId ?? null,
        kind: conversation.kind,
        agentConfig,
        rootConversationId,
        spaceId,
        visibility,
      })
      .onConflictDoUpdate({
        target: juniorThreads.conversationId,
        set: {
          source: sql`coalesce(${juniorThreads.source}, excluded.source)`,
          sessionSource: sql`coalesce(${juniorThreads.sessionSource}, excluded.source_json)`,
          location: sql`coalesce(excluded.location_json, ${juniorThreads.location})`,
          destinationId: sql`coalesce(excluded.destination_id, ${juniorThreads.destinationId})`,
          actorIdentityId: sql`coalesce(${juniorThreads.actorIdentityId}, excluded.actor_identity_id)`,
          creatorIdentityId: sql`coalesce(excluded.creator_identity_id, ${juniorThreads.creatorIdentityId})`,
          credentialSubjectIdentityId: sql`coalesce(excluded.credential_subject_identity_id, ${juniorThreads.credentialSubjectIdentityId})`,
          channelName: sql`coalesce(excluded.channel_name, ${juniorThreads.channelName})`,
          title: sql`coalesce(excluded.title, ${juniorThreads.title})`,
          createdAt: sql`least(${juniorThreads.createdAt}, excluded.created_at)`,
          lastActivityAt: sql`greatest(${juniorThreads.lastActivityAt}, excluded.last_activity_at)`,
          updatedAt: sql`greatest(${juniorThreads.updatedAt}, excluded.updated_at)`,
          executionUpdatedAt: sql`case when ${incomingExecutionIsFresh} then excluded.execution_updated_at else ${juniorThreads.executionUpdatedAt} end`,
          executionStatus: sql`case when ${incomingExecutionIsFresh} then excluded.execution_status else ${juniorThreads.executionStatus} end`,
          runId: sql`case when ${incomingExecutionIsFresh} then excluded.run_id else ${juniorThreads.runId} end`,
          lastCheckpointAt: sql`case when ${incomingExecutionIsFresh} then coalesce(excluded.last_checkpoint_at, ${juniorThreads.lastCheckpointAt}) else ${juniorThreads.lastCheckpointAt} end`,
          lastEnqueuedAt: sql`case when ${incomingExecutionIsFresh} then coalesce(excluded.last_enqueued_at, ${juniorThreads.lastEnqueuedAt}) else ${juniorThreads.lastEnqueuedAt} end`,
          rootConversationId: sql`coalesce(${juniorThreads.rootConversationId}, excluded.root_conversation_id)`,
          kind: sql`coalesce(${juniorThreads.kind}, excluded.kind)`,
          spaceId: sql`coalesce(${juniorThreads.spaceId}, excluded.space_id)`,
          visibility: sql`coalesce(${juniorThreads.visibility}, excluded.visibility)`,
          detailVersion: nextDetailVersion,
        },
      })
      .returning({
        actorIdentityId: juniorThreads.actorIdentityId,
        executionStatus: juniorThreads.executionStatus,
        parentConversationId: juniorThreads.parentConversationId,
        rootConversationId: juniorThreads.rootConversationId,
        visibility: juniorThreads.visibility,
        filledVisibility: sql<boolean>`exists (select 1 from ${prior} where ${prior.visibility} is null)`,
        setActor: sql<boolean>`not exists (select 1 from ${prior} where ${prior.actorIdentityId} is not null)`,
        queuedWork: sql<boolean>`${mainExecutionIsActiveSql(juniorThreads)} and not exists (select 1 from ${prior} where ${mainExecutionIsActiveSql(prior)})`,
        endedWork: sql<boolean>`not ${mainExecutionIsActiveSql(juniorThreads)} and exists (select 1 from ${prior} where ${mainExecutionIsActiveSql(prior)})`,
      });
    const row = rows[0];
    if (!row?.rootConversationId) {
      throw new Error("Conversation parent is missing its persisted root");
    }
    if (
      !copiesRootVisibility(conversation) &&
      row.visibility &&
      row.filledVisibility
    ) {
      await fillMissingTreeVisibility(
        this.executor,
        row.rootConversationId,
        row.visibility,
      );
    }
    if (
      !keepsStoredParent(
        row.parentConversationId,
        conversation.parentConversationId,
      )
    ) {
      throw new Error(
        `Conversation parent changed for ${conversation.conversationId}`,
      );
    }
    if (row.queuedWork) {
      await setThreadStatus(db, [conversation.conversationId], {
        status: "working",
      });
    }
    if (
      row.endedWork &&
      !(await compat__coreWorkOpen(db, conversation.conversationId))
    ) {
      await setThreadStatus(db, [conversation.conversationId], {
        status: row.executionStatus === "failed" ? "failed" : "idle",
        replaces: "working",
      });
    }
    if (
      row.actorIdentityId &&
      row.setActor &&
      row.parentConversationId === null
    ) {
      await recordThreadParticipant(this.executor, {
        actorIdentityId: row.actorIdentityId,
        conversationId: conversation.conversationId,
        atMs: conversation.lastActivityAtMs,
      });
    }
  }
}

export function createSqlStore(
  executor: JuniorSqlDatabase,
  state: StateAdapter,
): SqlStore {
  return new SqlStore(executor, state);
}
