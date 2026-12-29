import { createHash, randomUUID } from "node:crypto";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  or,
} from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorAttachments,
  juniorThreads,
  juniorMessageAttachments,
} from "@/db/schema";
import type { SandboxFileUpload } from "@/chat/attachments/sandbox-file-upload";
import {
  threadDetailTouch,
  touchThreadDetail,
} from "@/db/thread-detail-version";
import { mapBounded } from "@/fan-out";
import {
  AttachmentSourceUnavailableError,
  type AttachmentSource,
  type AttachmentSourceFile,
} from "./source";
import { bufferBody, type AttachmentStorage } from "./storage";

const DAY_MS = 24 * 60 * 60 * 1000;
const ATTACHMENT_GC_BATCH_LIMIT = 200;

export const ATTACHMENT_RETENTION_MS = 30 * DAY_MS;

export interface StoredAttachment {
  id: string;
}

export interface AttachmentRecord {
  bytes: number;
  contentType: string;
  threadId: string;
  filename: string;
  id: string;
  source: AttachmentSource | null;
  storageKey: string | null;
  storageProvider: string;
}

export type StoredAttachmentRecord = AttachmentRecord & { storageKey: string };

export const isFileAttachment = eq(juniorAttachments.kind, "file");

export function fileFields(row: {
  bytes: number | null;
  contentType: string | null;
  id: string;
  storageProvider: string | null;
  title: string | null;
}): Pick<
  AttachmentRecord,
  "bytes" | "contentType" | "filename" | "storageProvider"
> {
  const { bytes, contentType, storageProvider, title } = row;
  if (
    bytes === null ||
    contentType === null ||
    storageProvider === null ||
    title === null
  ) {
    throw new Error(`Attachment ${row.id} has no file fields`);
  }
  return { bytes, contentType, filename: title, storageProvider };
}

export interface AttachmentGarbageCollectionResult {
  deleted: number;
}

export type AttachmentFile = {
  filename: string;
  mimeType: string;
} & (
  | { data: Buffer; source?: AttachmentSource }
  | {
      bytes: number;
      open: () => Promise<ReadableStream<Uint8Array>>;
      source: AttachmentSource;
    }
  | {
      bytes: number;
      deferred: true;
      source: AttachmentSource;
    }
);

type WritableAttachmentFile = Exclude<AttachmentFile, { deferred: true }>;

type AttachmentIdentity = AttachmentSource | { sha256: string };

function attachmentIdentity(file: AttachmentFile): AttachmentIdentity {
  if ("data" in file) {
    return (
      file.source ?? {
        sha256: createHash("sha256").update(file.data).digest("hex"),
      }
    );
  }
  return file.source;
}

function attachmentId(args: {
  threadId: string;
  contentType: string;
  filename: string;
  identity: AttachmentIdentity;
  storageProvider: string;
}): string {
  const identity =
    "sha256" in args.identity
      ? [
          args.threadId,
          args.storageProvider,
          args.identity.sha256,
          args.filename,
          args.contentType,
        ]
      : [
          args.threadId,
          args.storageProvider,
          args.filename,
          args.contentType,
          args.identity.provider,
          args.identity.id,
        ];
  return createHash("sha256").update(identity.join("\0")).digest("hex");
}

function attachmentKey(args: {
  attachmentId: string;
  threadId: string;
  filename: string;
  writeId: string;
}): string {
  return `conversations/${args.threadId}/attachments/${args.attachmentId}/${args.writeId}/${args.filename}`;
}

class AttachmentSizeError extends Error {
  constructor(bytes: number, expected: number, options?: ErrorOptions) {
    super(
      `Attachment body does not match its declared ${expected} bytes (read ${bytes})`,
      options,
    );
    this.name = "AttachmentSizeError";
  }
}

const WRITE_ATTEMPTS = 3;

async function bestEffortDelete(
  storage: AttachmentStorage,
  key: string | null,
): Promise<void> {
  if (key === null) return;
  try {
    await storage.delete([key]);
  } catch {}
}

async function writeAttachmentObject(args: {
  file: WritableAttachmentFile;
  key: string;
  storage: AttachmentStorage;
}): Promise<{ bytes: number; sha256: string }> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- Retry with a fresh body only after the try before fails.
      return await writeAttachmentObjectOnce(args);
    } catch (error) {
      if (
        error instanceof AttachmentSizeError ||
        error instanceof AttachmentSourceUnavailableError ||
        attempt >= WRITE_ATTEMPTS
      ) {
        // oxlint-disable-next-line no-await-in-loop -- This runs once, when the retry loop stops.
        await bestEffortDelete(args.storage, args.key);
        throw error;
      }
    }
  }
}

async function writeAttachmentObjectOnce(args: {
  file: WritableAttachmentFile;
  key: string;
  storage: AttachmentStorage;
}): Promise<{ bytes: number; sha256: string }> {
  const { file } = args;
  const expected = "data" in file ? file.data.byteLength : file.bytes;
  const source = "data" in file ? bufferBody(file.data) : await file.open();
  const hash = createHash("sha256");
  let bytes = 0;
  const body = source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > expected) {
          throw new AttachmentSizeError(bytes, expected);
        }
        hash.update(chunk);
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    await args.storage.put({
      body,
      bytes: expected,
      contentType: file.mimeType,
      key: args.key,
    });
  } catch (error) {
    if (bytes > expected) {
      throw new AttachmentSizeError(bytes, expected, { cause: error });
    }
    throw error;
  }
  if (bytes !== expected) {
    throw new AttachmentSizeError(bytes, expected);
  }
  return { bytes, sha256: hash.digest("hex") };
}

async function isThreadPurged(
  db: JuniorSqlDatabase,
  threadId: string,
): Promise<boolean> {
  const [row] = await db
    .db()
    .select({
      transcriptPurgedAt: juniorThreads.transcriptPurgedAt,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return row?.transcriptPurgedAt != null;
}

function purgedThreadError(threadId: string): Error {
  return new Error(
    `Cannot store attachment for purged conversation ${threadId}`,
  );
}

async function assertThreadNotPurged(
  db: JuniorSqlDatabase,
  threadId: string,
): Promise<void> {
  if (await isThreadPurged(db, threadId)) {
    throw purgedThreadError(threadId);
  }
}

async function rejectPurgedAttachmentWrite(args: {
  threadId: string;
  db: JuniorSqlDatabase;
  id: string;
  now: Date;
  storage: AttachmentStorage;
  storageKey: string | null;
}): Promise<never> {
  const db = args.db.db();
  await db
    .with(threadDetailTouch(db, [args.threadId]))
    .update(juniorAttachments)
    .set({ deleteRequestedAt: args.now })
    .where(eq(juniorAttachments.id, args.id));
  await bestEffortDelete(args.storage, args.storageKey);
  throw purgedThreadError(args.threadId);
}

async function reuseLiveAttachment(args: {
  threadId: string;
  db: JuniorSqlDatabase;
  id: string;
  storage: AttachmentStorage;
  storageKey: string | null;
}): Promise<StoredAttachment> {
  await bestEffortDelete(args.storage, args.storageKey);
  await assertThreadNotPurged(args.db, args.threadId);
  return { id: args.id };
}

async function storeUnopenedAttachment(args: {
  db: JuniorSqlDatabase;
  file: WritableAttachmentFile;
  id: string;
  storage: AttachmentStorage;
  threadId: string;
}): Promise<void> {
  const { db, file, id, storage, threadId } = args;
  const attachment = await readLiveAttachment({
    attachmentId: id,
    threadId,
    db,
  });
  if (!attachment?.source) throw new Error(`Attachment ${id} has no source`);
  await storeDeferredAttachment({
    attachment: { ...attachment, source: attachment.source },
    db,
    file:
      "data" in file
        ? {
            bytes: file.data.byteLength,
            open: async () => bufferBody(file.data),
          }
        : file,
    storage,
  });
}

export async function storeAttachment(args: {
  threadId: string;
  db: JuniorSqlDatabase;
  file: AttachmentFile;
  nowMs?: number;
  storage: AttachmentStorage;
}): Promise<StoredAttachment> {
  const now = new Date(args.nowMs ?? Date.now());
  const identity = attachmentIdentity(args.file);
  const source = args.file.source;
  const id = attachmentId({
    threadId: args.threadId,
    contentType: args.file.mimeType,
    filename: args.file.filename,
    identity,
    storageProvider: args.storage.provider,
  });
  const [existing] = await args.db
    .db()
    .select({
      contentType: juniorAttachments.contentType,
      threadId: juniorAttachments.threadId,
      deleteRequestedAt: juniorAttachments.deleteRequestedAt,
      filename: juniorAttachments.title,
      id: juniorAttachments.id,
      provider: juniorAttachments.provider,
      providerId: juniorAttachments.providerId,
      storageProvider: juniorAttachments.storageProvider,
      sha256: juniorAttachments.sha256,
      storageKey: juniorAttachments.storageKey,
    })
    .from(juniorAttachments)
    .where(eq(juniorAttachments.id, id));
  if (existing) {
    if (
      existing.contentType !== args.file.mimeType ||
      existing.threadId !== args.threadId ||
      existing.filename !== args.file.filename ||
      existing.provider !== (source?.provider ?? null) ||
      existing.providerId !== (source?.id ?? null) ||
      existing.storageProvider !== args.storage.provider ||
      ("sha256" in identity && existing.sha256 !== identity.sha256)
    ) {
      throw new Error(`Attachment write conflicts with ${existing.id}`);
    }
    if (existing.deleteRequestedAt === null) {
      await assertThreadNotPurged(args.db, args.threadId);
      if (existing.storageKey === null && !("deferred" in args.file)) {
        await storeUnopenedAttachment({ ...args, id, file: args.file });
      }
      return { id: existing.id };
    }
  }

  await assertThreadNotPurged(args.db, args.threadId);

  const { file } = args;
  let storageKey: string | null = null;
  let written: { bytes: number; sha256: string | null };
  if ("deferred" in file) {
    written = { bytes: file.bytes, sha256: null };
  } else {
    storageKey = attachmentKey({
      attachmentId: id,
      threadId: args.threadId,
      filename: file.filename,
      writeId: randomUUID(),
    });
    written = await writeAttachmentObject({
      file,
      key: storageKey,
      storage: args.storage,
    });
  }

  if (existing?.deleteRequestedAt != null) {
    if (await isThreadPurged(args.db, args.threadId)) {
      await bestEffortDelete(args.storage, storageKey);
      throw purgedThreadError(args.threadId);
    }
    const oldStorageKey = existing.storageKey;
    const revived = await args.db
      .db()
      .with(threadDetailTouch(args.db.db(), [args.threadId]))
      .update(juniorAttachments)
      .set({
        ...written,
        deleteRequestedAt: null,
        storageKey,
      })
      .where(
        and(
          eq(juniorAttachments.id, id),
          isNotNull(juniorAttachments.deleteRequestedAt),
        ),
      )
      .returning({ id: juniorAttachments.id });
    if (revived.length > 0) {
      if (await isThreadPurged(args.db, args.threadId)) {
        await rejectPurgedAttachmentWrite({
          threadId: args.threadId,
          db: args.db,
          id,
          now,
          storage: args.storage,
          storageKey,
        });
      }
      if (oldStorageKey !== storageKey) {
        await bestEffortDelete(args.storage, oldStorageKey);
      }
      return { id };
    }
    const [afterRace] = await args.db
      .db()
      .select({
        deleteRequestedAt: juniorAttachments.deleteRequestedAt,
        id: juniorAttachments.id,
        storageKey: juniorAttachments.storageKey,
      })
      .from(juniorAttachments)
      .where(eq(juniorAttachments.id, id));
    if (afterRace?.deleteRequestedAt === null) {
      return reuseLiveAttachment({
        threadId: args.threadId,
        db: args.db,
        id: afterRace.id,
        storage: args.storage,
        storageKey,
      });
    }
  }

  let inserted: Array<{ id: string }> = [];
  try {
    inserted = await args.db
      .db()
      .with(threadDetailTouch(args.db.db(), [args.threadId]))
      .insert(juniorAttachments)
      .values({
        id,
        threadId: args.threadId,
        storageProvider: args.storage.provider,
        storageKey,
        provider: source?.provider,
        providerId: source?.id,
        title: args.file.filename,
        contentType: args.file.mimeType,
        ...written,
        createdAt: now,
      })
      .onConflictDoNothing({ target: juniorAttachments.id })
      .returning({ id: juniorAttachments.id });
  } catch (error) {
    await bestEffortDelete(args.storage, storageKey);
    throw error;
  }
  if (inserted.length > 0) {
    if (await isThreadPurged(args.db, args.threadId)) {
      await rejectPurgedAttachmentWrite({
        threadId: args.threadId,
        db: args.db,
        id,
        now,
        storage: args.storage,
        storageKey,
      });
    }
    return { id };
  }

  const [row] = await args.db
    .db()
    .select({
      deleteRequestedAt: juniorAttachments.deleteRequestedAt,
      id: juniorAttachments.id,
      storageKey: juniorAttachments.storageKey,
    })
    .from(juniorAttachments)
    .where(eq(juniorAttachments.id, id));
  if (!row) {
    await bestEffortDelete(args.storage, storageKey);
    throw new Error(`Attachment row missing after write for ${id}`);
  }
  if (row.deleteRequestedAt === null) {
    return reuseLiveAttachment({
      threadId: args.threadId,
      db: args.db,
      id: row.id,
      storage: args.storage,
      storageKey,
    });
  }

  if (await isThreadPurged(args.db, args.threadId)) {
    await bestEffortDelete(args.storage, storageKey);
    throw purgedThreadError(args.threadId);
  }

  const revived = await args.db
    .db()
    .with(threadDetailTouch(args.db.db(), [args.threadId]))
    .update(juniorAttachments)
    .set({
      ...written,
      deleteRequestedAt: null,
      storageKey,
    })
    .where(
      and(
        eq(juniorAttachments.id, id),
        isNotNull(juniorAttachments.deleteRequestedAt),
      ),
    )
    .returning({ id: juniorAttachments.id });
  if (revived.length > 0) {
    if (await isThreadPurged(args.db, args.threadId)) {
      await rejectPurgedAttachmentWrite({
        threadId: args.threadId,
        db: args.db,
        id,
        now,
        storage: args.storage,
        storageKey,
      });
    }
    if (row.storageKey !== storageKey) {
      await bestEffortDelete(args.storage, row.storageKey);
    }
    return { id };
  }

  const [afterRace] = await args.db
    .db()
    .select({
      deleteRequestedAt: juniorAttachments.deleteRequestedAt,
      id: juniorAttachments.id,
    })
    .from(juniorAttachments)
    .where(eq(juniorAttachments.id, id));
  if (afterRace?.deleteRequestedAt === null) {
    return reuseLiveAttachment({
      threadId: args.threadId,
      db: args.db,
      id: afterRace.id,
      storage: args.storage,
      storageKey,
    });
  }

  await bestEffortDelete(args.storage, storageKey);
  throw new Error(`Attachment ${id} disappeared while reviving`);
}

export async function recordUploadedAttachment(args: {
  attachment: Omit<
    AttachmentRecord,
    "source" | "storageKey" | "storageProvider"
  > & {
    sha256: string;
    storageKey: string;
  };
  db: JuniorSqlDatabase;
  nowMs: number;
  storage: AttachmentStorage;
}): Promise<void> {
  const { attachment } = args;
  const now = new Date(args.nowMs);
  await assertThreadNotPurged(args.db, attachment.threadId);
  const inserted = await args.db
    .db()
    .with(threadDetailTouch(args.db.db(), [attachment.threadId]))
    .insert(juniorAttachments)
    .values({
      bytes: attachment.bytes,
      contentType: attachment.contentType,
      threadId: attachment.threadId,
      createdAt: now,
      id: attachment.id,
      sha256: attachment.sha256,
      storageKey: attachment.storageKey,
      storageProvider: args.storage.provider,
      title: attachment.filename,
    })
    .onConflictDoNothing({ target: juniorAttachments.id })
    .returning({ id: juniorAttachments.id });
  if (
    inserted.length > 0 &&
    (await isThreadPurged(args.db, attachment.threadId))
  ) {
    await rejectPurgedAttachmentWrite({
      threadId: attachment.threadId,
      db: args.db,
      id: attachment.id,
      now,
      storage: args.storage,
      storageKey: attachment.storageKey,
    });
  }
}

export async function storeDeferredAttachment(args: {
  attachment: AttachmentRecord & { source: AttachmentSource };
  db: JuniorSqlDatabase;
  file: AttachmentSourceFile;
  storage: AttachmentStorage;
}): Promise<StoredAttachmentRecord | null> {
  const { attachment, storage } = args;
  const storageKey = attachmentKey({
    attachmentId: attachment.id,
    threadId: attachment.threadId,
    filename: attachment.filename,
    writeId: randomUUID(),
  });
  const written = await writeAttachmentObject({
    file: {
      bytes: args.file.bytes,
      filename: attachment.filename,
      mimeType: attachment.contentType,
      open: args.file.open,
      source: attachment.source,
    },
    key: storageKey,
    storage,
  });
  const db = args.db.db();
  const updated = await db
    .with(threadDetailTouch(db, [attachment.threadId]))
    .update(juniorAttachments)
    .set({ ...written, storageKey })
    .where(
      and(
        eq(juniorAttachments.id, attachment.id),
        eq(juniorAttachments.threadId, attachment.threadId),
        eq(juniorAttachments.storageProvider, storage.provider),
        isNull(juniorAttachments.storageKey),
        isNull(juniorAttachments.deleteRequestedAt),
        notExists(
          db
            .select({ id: juniorThreads.threadId })
            .from(juniorThreads)
            .where(
              and(
                eq(juniorThreads.threadId, attachment.threadId),
                isNotNull(juniorThreads.transcriptPurgedAt),
              ),
            ),
        ),
      ),
    )
    .returning({ id: juniorAttachments.id });
  if (updated.length > 0) {
    return { ...attachment, bytes: written.bytes, storageKey };
  }
  await bestEffortDelete(storage, storageKey);
  const current = await readLiveAttachment({
    attachmentId: attachment.id,
    threadId: attachment.threadId,
    db: args.db,
  });
  return current?.storageKey
    ? { ...current, storageKey: current.storageKey }
    : null;
}

export async function readLiveAttachment(args: {
  attachmentId: string;
  threadId: string;
  db: JuniorSqlDatabase;
}): Promise<AttachmentRecord | null> {
  const [row] = await args.db
    .db()
    .select({
      bytes: juniorAttachments.bytes,
      contentType: juniorAttachments.contentType,
      threadId: juniorAttachments.threadId,
      deleteRequestedAt: juniorAttachments.deleteRequestedAt,
      id: juniorAttachments.id,
      provider: juniorAttachments.provider,
      providerId: juniorAttachments.providerId,
      storageProvider: juniorAttachments.storageProvider,
      storageKey: juniorAttachments.storageKey,
      title: juniorAttachments.title,
    })
    .from(juniorAttachments)
    .where(
      and(
        eq(juniorAttachments.id, args.attachmentId),
        isFileAttachment,
        eq(juniorAttachments.threadId, args.threadId),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
  if (!row) return null;
  if (await isThreadPurged(args.db, args.threadId)) {
    return null;
  }
  return {
    ...fileFields(row),
    threadId: row.threadId,
    id: row.id,
    source:
      row.provider && row.providerId
        ? { id: row.providerId, provider: row.provider }
        : null,
    storageKey: row.storageKey,
  };
}

export async function storeAttachments(args: {
  threadId: string;
  db: JuniorSqlDatabase;
  files: readonly Pick<SandboxFileUpload, "data" | "filename" | "mimeType">[];
  nowMs?: number;
  storage: AttachmentStorage;
}): Promise<StoredAttachment[]> {
  return await mapBounded(args.files, (file) =>
    storeAttachment({
      threadId: args.threadId,
      db: args.db,
      file: {
        data: file.data,
        filename: file.filename,
        mimeType: file.mimeType,
      },
      ...(args.nowMs !== undefined ? { nowMs: args.nowMs } : undefined),
      storage: args.storage,
    }),
  );
}

export async function requestAttachmentDeletion(
  db: JuniorSqlDatabase,
  threadIds: string[],
  nowMs: number,
): Promise<void> {
  if (threadIds.length === 0) return;
  await db
    .db()
    .with(threadDetailTouch(db.db(), threadIds))
    .update(juniorAttachments)
    .set({ deleteRequestedAt: new Date(nowMs) })
    .where(
      and(
        inArray(juniorAttachments.threadId, threadIds),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
}

export async function collectAttachmentGarbage(args: {
  db: JuniorSqlDatabase;
  nowMs: number;
  storage: AttachmentStorage;
  limit?: number;
}): Promise<AttachmentGarbageCollectionResult> {
  const expiresBefore = new Date(args.nowMs - ATTACHMENT_RETENTION_MS);
  const purged = or(
    isNotNull(juniorAttachments.deleteRequestedAt),
    isNotNull(juniorThreads.transcriptPurgedAt),
  );
  const eligible = or(lte(juniorAttachments.createdAt, expiresBefore), purged);
  const isUrl = eq(juniorAttachments.kind, "url");
  const rows = await args.db
    .db()
    .select({
      id: juniorAttachments.id,
      storageKey: juniorAttachments.storageKey,
    })
    .from(juniorAttachments)
    .innerJoin(
      juniorThreads,
      eq(juniorAttachments.threadId, juniorThreads.threadId),
    )
    .where(
      or(
        and(
          eq(juniorAttachments.storageProvider, args.storage.provider),
          eligible,
        ),
        and(isUrl, purged),
      ),
    )
    .orderBy(asc(juniorAttachments.createdAt), asc(juniorAttachments.id))
    .limit(args.limit ?? ATTACHMENT_GC_BATCH_LIMIT);
  if (rows.length === 0) return { deleted: 0 };

  const keys = rows.flatMap((row) => (row.storageKey ? [row.storageKey] : []));
  if (keys.length > 0) await args.storage.delete(keys);
  const stillEligible = await args.db
    .db()
    .select({ id: juniorAttachments.id })
    .from(juniorAttachments)
    .innerJoin(
      juniorThreads,
      eq(juniorAttachments.threadId, juniorThreads.threadId),
    )
    .where(
      and(
        inArray(
          juniorAttachments.id,
          rows.map((row) => row.id),
        ),
        or(and(isFileAttachment, eligible), and(isUrl, purged)),
      ),
    );
  if (stillEligible.length === 0) return { deleted: 0 };
  const removed = await args.db
    .db()
    .delete(juniorAttachments)
    .where(
      inArray(
        juniorAttachments.id,
        stillEligible.map((row) => row.id),
      ),
    )
    .returning({
      threadId: juniorAttachments.threadId,
      id: juniorAttachments.id,
      kind: juniorAttachments.kind,
    });
  const urls = removed.filter((row) => row.kind === "url");
  if (urls.length > 0) {
    await args.db
      .db()
      .delete(juniorMessageAttachments)
      .where(
        and(
          inArray(
            juniorMessageAttachments.threadId,
            urls.map((row) => row.threadId),
          ),
          inArray(
            juniorMessageAttachments.attachmentId,
            urls.map((row) => row.id),
          ),
        ),
      );
  }
  await touchThreadDetail(
    args.db.db(),
    removed.map((row) => row.threadId),
  );
  return { deleted: removed.length };
}
