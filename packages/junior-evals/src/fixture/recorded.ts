import type { AppContext } from "@/app/context";
import { readThreadEventRows } from "@/threads/sql/history";
import { juniorThreadEvents } from "@/db/schema";

const DROPPED_EVENT_TYPES: ReadonlySet<string> = new Set([
  "authorization_completed",
  "authorization_requested",
  "compaction_prepared",
  "compaction_requested",
  "guardian_action_reviewed",
  "history_base",
  "mcp_provider_connected",
  "mcp_provider_connected_unowned",
  "structured_event",
  "unknown",
]);

export interface RecordedEventRow {
  createdAtMs: number;
  historyVersion: number;
  idempotencyKey: string | null;
  payload: Record<string, unknown>;
  schemaVersion: number;
  seq: number;
  type: string;
}

export interface RecordedThread {
  surface: "slack" | "web";
  events: RecordedEventRow[];
  version: 1;
}

export function isRecordedThread(value: unknown): value is RecordedThread {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { version?: unknown }).version === 1
  );
}

const NAME_KEYS = new Set([
  "authorName",
  "displayName",
  "fullName",
  "realName",
  "userName",
]);

function webActorIds(rows: RecordedEventRow[]): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record["platform"] === "web" && typeof record["userId"] === "string") {
      ids.add(record["userId"]);
    }
    for (const item of Object.values(record)) visit(item);
  };
  for (const row of rows) {
    visit(row.payload);
  }
  return [...ids];
}

function createSanitizer(
  webUserIds: readonly string[],
): (value: unknown) => unknown {
  const replacements = new Map<string, string>();
  const replace = (
    value: string,
    prefix: string,
    make: (n: number) => string,
  ) => {
    const existing = replacements.get(value);
    if (existing) return existing;
    const count =
      [...replacements.values()].filter((entry) => entry.startsWith(prefix))
        .length + 1;
    const next = make(count);
    replacements.set(value, next);
    return next;
  };
  const sanitizeText = (text: string) =>
    webUserIds
      .reduce(
        (next, id) =>
          next.replaceAll(id, () =>
            replace(id, "web-user", (n) => `web-user${n}`),
          ),
        text,
      )
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (email) =>
        replace(email.toLowerCase(), "person", (n) => `person${n}@example.com`),
      )
      .replace(/\bdashboard:[a-f0-9]+\b/g, (id) =>
        replace(id, "dashboard:", (n) => `dashboard:person${n}`),
      )
      .replace(/\bT(?=[A-Z]*\d)[A-Z0-9]{6,}\b/g, "TEVAL")
      .replace(/\b[UW](?=[A-Z]*\d)[A-Z0-9]{6,}\b/g, (id) =>
        replace(id, "U0PERSON", (n) => `U0PERSON${n}`),
      );
  const replaceName = (name: string) =>
    replace(`name:${name}`, "Person ", (n) => `Person ${n}`);
  const sanitize = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") {
      if (key && NAME_KEYS.has(key)) return replaceName(value);
      if (/^[[{]/.test(value)) {
        try {
          return JSON.stringify(sanitize(JSON.parse(value)));
        } catch {}
      }
      return sanitizeText(value).replace(
        /\b(user_name|full_name): ([^\n]+)/g,
        (_, field: string, name: string) => `${field}: ${replaceName(name)}`,
      );
    }
    if (Array.isArray(value)) return value.map((entry) => sanitize(entry));
    if (!value || typeof value !== "object") return value;
    const isBot = (value as { isBot?: unknown }).isBot === true;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([entryKey]) => entryKey !== "authorIdentityId")
        .map(([entryKey, entry]) => [
          entryKey,
          isBot && NAME_KEYS.has(entryKey) ? entry : sanitize(entry, entryKey),
        ]),
    );
  };
  return (value) => sanitize(value);
}

export async function exportRecordedThread(
  app: AppContext,
  conversationId: string,
): Promise<RecordedThread> {
  const conversation = await app.stores.conversations.get({
    conversationId,
  });
  if (!conversation) {
    throw new Error(`Conversation ${conversationId} was not found`);
  }
  const rows = await readThreadEventRows(app.sql.db(), conversationId);
  return {
    version: 1,
    surface: conversation.destination?.platform === "slack" ? "slack" : "web",
    events: sanitizeRecordedEvents(
      rows.map((row) => ({
        createdAtMs: row.createdAt.getTime(),
        historyVersion: row.historyVersion,
        idempotencyKey: row.idempotencyKey,
        payload: row.payload,
        schemaVersion: row.schemaVersion,
        seq: row.seq,
        type: row.type,
      })),
    ),
  };
}

export function sanitizeRecordedEvents(
  rows: RecordedEventRow[],
): RecordedEventRow[] {
  const sanitize = createSanitizer(webActorIds(rows));
  return rows
    .filter((row) => !DROPPED_EVENT_TYPES.has(row.type))
    .map((row) => ({
      ...row,
      payload: sanitize(row.payload) as Record<string, unknown>,
    }));
}

export async function insertRecordedEvents(
  app: AppContext,
  conversationId: string,
  recording: RecordedThread,
): Promise<void> {
  if (recording.events.length === 0) return;
  await app.sql
    .db()
    .insert(juniorThreadEvents)
    .values(
      recording.events.map((row) => ({
        threadId: conversationId,
        createdAt: new Date(row.createdAtMs),
        historyVersion: row.historyVersion,
        idempotencyKey: row.idempotencyKey,
        payload: row.payload,
        schemaVersion: row.schemaVersion,
        seq: row.seq,
        type: row.type,
      })),
    );
}

export function recordedMessages(
  recording: RecordedThread,
): Array<{ role: "assistant" | "user"; text: string }> {
  return recording.events.flatMap((row) => {
    const payload = row.payload as { role?: unknown; text?: unknown };
    return row.type === "message" &&
      (payload.role === "assistant" || payload.role === "user") &&
      typeof payload.text === "string"
      ? [{ role: payload.role, text: payload.text }]
      : [];
  });
}
