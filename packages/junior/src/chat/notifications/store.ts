import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorPushTokens, juniorUsers } from "@/db/schema";
import type { PUSH_TOKEN_KINDS } from "@/db/schema/push-tokens";
import { DEFAULT_NOTIFICATION_SCHEDULE } from "./schedule";
import type { NotificationSchedule } from "@/db/notification-schedule";
import { notificationScheduleSchema } from "@/db/notification-schedule";

export type ApnsEnvironment = "development" | "production";

export type PushTokenKind = (typeof PUSH_TOKEN_KINDS)[number];

export const NOTIFICATION_TOKEN_KINDS = ["web", "apns"] as const;

export interface PushDevice {
  addedAt: string;
  endpoint?: string;
  id: string;
  kind: (typeof NOTIFICATION_TOKEN_KINDS)[number];
  name?: string;
}

export type PushTokenInput =
  | { kind: "web"; endpoint: string; keys: { auth: string; p256dh: string } }
  | {
      kind: "apns" | "apns_widget" | "apns_live_activity_start";
      bundleId: string;
      deviceName?: string;
      environment: ApnsEnvironment;
      token: string;
    }
  | {
      kind: "apns_live_activity";
      bundleId: string;
      environment: ApnsEnvironment;
      threadId: string;
      token: string;
    };

export type StoredPushToken = PushTokenInput & { id: string };

export type StoredWebPushToken = Extract<StoredPushToken, { kind: "web" }>;

export type StoredApnsToken = StoredPushToken & { kind: "apns" };

const EMPTY_COLUMNS = {
  p256dh: null,
  auth: null,
  environment: null,
  bundleId: null,
  deviceName: null,
  threadId: null,
};

function tokenColumns(token: PushTokenInput) {
  switch (token.kind) {
    case "web":
      return {
        ...EMPTY_COLUMNS,
        kind: token.kind,
        address: token.endpoint,
        p256dh: token.keys.p256dh,
        auth: token.keys.auth,
      };
    case "apns_live_activity":
      return {
        ...EMPTY_COLUMNS,
        kind: token.kind,
        address: token.token,
        environment: token.environment,
        bundleId: token.bundleId,
        threadId: token.threadId,
      };
    default:
      return {
        ...EMPTY_COLUMNS,
        kind: token.kind,
        address: token.token,
        environment: token.environment,
        bundleId: token.bundleId,
        deviceName: token.deviceName ?? null,
      };
  }
}

function storedToken(
  row: typeof juniorPushTokens.$inferSelect,
): StoredPushToken | undefined {
  const { id, kind, address, p256dh, auth, environment, bundleId, threadId } =
    row;
  if (kind === "web") {
    return p256dh && auth
      ? { id, kind, endpoint: address, keys: { auth, p256dh } }
      : undefined;
  }
  if (!environment || !bundleId) return undefined;
  if (kind === "apns_live_activity") {
    return threadId
      ? { id, kind, bundleId, environment, threadId, token: address }
      : undefined;
  }
  return { id, kind, bundleId, environment, token: address };
}

export async function savePushToken(
  db: JuniorDatabase,
  userId: string,
  token: PushTokenInput,
  nowMs: number,
): Promise<void> {
  const now = new Date(nowMs);
  const columns = tokenColumns(token);
  await db
    .insert(juniorPushTokens)
    .values({
      id: randomUUID(),
      userId,
      ...columns,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [juniorPushTokens.kind, juniorPushTokens.address],
      set: { userId, ...columns, updatedAt: now },
    });
}

export async function deletePushToken(
  db: JuniorDatabase,
  userId: string,
  token: { kind: PushTokenKind; address: string },
): Promise<void> {
  await db
    .delete(juniorPushTokens)
    .where(
      and(
        eq(juniorPushTokens.userId, userId),
        eq(juniorPushTokens.kind, token.kind),
        eq(juniorPushTokens.address, token.address),
      ),
    );
}

export async function listPushDevices(
  db: JuniorDatabase,
  userId: string,
): Promise<PushDevice[]> {
  const rows = await db
    .select({
      address: juniorPushTokens.address,
      createdAt: juniorPushTokens.createdAt,
      deviceName: juniorPushTokens.deviceName,
      id: juniorPushTokens.id,
      kind: juniorPushTokens.kind,
    })
    .from(juniorPushTokens)
    .where(
      and(
        eq(juniorPushTokens.userId, userId),
        inArray(juniorPushTokens.kind, [...NOTIFICATION_TOKEN_KINDS]),
      ),
    )
    .orderBy(asc(juniorPushTokens.createdAt), asc(juniorPushTokens.id));
  return rows.flatMap<PushDevice>(
    ({ address, createdAt, deviceName, id, kind }) => {
      const addedAt = createdAt.toISOString();
      if (kind === "web") return [{ addedAt, endpoint: address, id, kind }];
      return kind === "apns"
        ? [
            {
              addedAt,
              id,
              kind,
              token: address,
              ...(deviceName && { name: deviceName }),
            },
          ]
        : [];
    },
  );
}

export async function deletePushDevice(
  db: JuniorDatabase,
  userId: string,
  id: string,
): Promise<void> {
  await db
    .delete(juniorPushTokens)
    .where(
      and(
        eq(juniorPushTokens.userId, userId),
        eq(juniorPushTokens.id, id),
        inArray(juniorPushTokens.kind, [...NOTIFICATION_TOKEN_KINDS]),
      ),
    );
}

export async function deletePushTokensById(
  db: JuniorDatabase,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .delete(juniorPushTokens)
    .where(inArray(juniorPushTokens.id, [...ids]));
}

export async function listPushTokens(
  db: JuniorDatabase,
  userId: string,
  kinds: readonly PushTokenKind[],
): Promise<StoredPushToken[]> {
  const rows = await db
    .select()
    .from(juniorPushTokens)
    .where(
      and(
        eq(juniorPushTokens.userId, userId),
        inArray(juniorPushTokens.kind, [...kinds]),
      ),
    );
  return rows.flatMap((row) => storedToken(row) ?? []);
}

export async function readNotificationSchedule(
  db: JuniorDatabase,
  userId: string,
): Promise<NotificationSchedule> {
  const rows = await db
    .select({ schedule: juniorUsers.notificationSchedule })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, userId))
    .limit(1);
  const parsed = notificationScheduleSchema.safeParse(rows[0]?.schedule);
  return parsed.success ? parsed.data : DEFAULT_NOTIFICATION_SCHEDULE;
}

export async function saveNotificationSchedule(
  db: JuniorDatabase,
  userId: string,
  schedule: NotificationSchedule,
  nowMs: number,
): Promise<boolean> {
  const rows = await db
    .update(juniorUsers)
    .set({ notificationSchedule: schedule, updatedAt: new Date(nowMs) })
    .where(eq(juniorUsers.id, userId))
    .returning({ id: juniorUsers.id });
  return rows.length > 0;
}
