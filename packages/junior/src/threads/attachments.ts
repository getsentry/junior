import {
  INLINE_VIDEO_TYPES,
  INPUT_IMAGE_TYPES,
} from "@/chat/attachments/media";
import type { User } from "@sentry/junior-plugin-api";
import {
  AttachmentDownloadError,
  readAttachmentContent,
} from "@/chat/attachments/download";
import {
  readLiveAttachment,
  type AttachmentRecord,
} from "@/chat/attachments/store";
import type { AttachmentStorage, ByteRange } from "@/chat/attachments/storage";
import type { BaseContext } from "@/base-context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { ReadAttachmentSource } from "@/chat/attachments/source";
import type { JuniorDatabase } from "@/db/db";
import { throwApiError } from "@/operations/http";
import { readThreadAccessFromSql, type ThreadAccess } from "./access";

const INLINE_TYPES: readonly string[] = [
  ...INPUT_IMAGE_TYPES,
  ...INLINE_VIDEO_TYPES,
];

function contentDisposition(
  filename: string,
  contentType: string,
  download: boolean,
): string {
  const disposition =
    !download && INLINE_TYPES.includes(contentType) ? "inline" : "attachment";
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function parseRangeHeader(
  header: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | undefined {
  const match = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return undefined;
  const [, first = "", last = ""] = match;
  if (!first) {
    if (!last) return undefined;
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last ? Number(last) : Infinity;
  if (end < start) return undefined;
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

async function sourceFileResponse(args: {
  attachment: AttachmentRecord;
  download: boolean;
  headOnly: boolean;
  readAttachmentSource: ReadAttachmentSource | undefined;
  storage: AttachmentStorage;
}): Promise<Response> {
  const { attachment } = args;
  let file;
  try {
    const content = await readAttachmentContent({
      attachment,
      readAttachmentSource: args.readAttachmentSource,
      storage: args.storage,
    });
    file = {
      body: args.headOnly ? null : await content.open(),
      bytes: content.bytes,
    };
  } catch (error) {
    if (error instanceof AttachmentDownloadError) {
      throwApiError(409, error.message, error);
    }
    throw error;
  }
  return new Response(file.body, {
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": contentDisposition(
        attachment.filename,
        attachment.contentType,
        args.download,
      ),
      "content-length": String(file.bytes),
      "content-type": attachment.contentType,
      "x-content-type-options": "nosniff",
    },
  });
}

export async function threadAttachmentResponse(
  app: Pick<AttachmentsContext, "attachmentSource"> & Pick<BaseContext, "sql">,
  args: {
    attachmentId: string;
    threadId: string;
    download: boolean;
    headOnly: boolean;
    range: string | undefined;
    storage: AttachmentStorage;
    viewer?: User;
  },
): Promise<Response> {
  const access = await requireAttachmentAccess(
    app.sql.db(),
    args.threadId,
    args.viewer,
  );

  const attachment = await readLiveAttachment({
    attachmentId: args.attachmentId,
    threadId: args.threadId,
    db: app.sql,
  });
  if (!attachment || attachment.storageProvider !== args.storage.provider) {
    notFound();
  }
  if (attachment.storageKey === null) {
    if (!args.viewer) throwApiError(401, "Authentication required.");
    return await sourceFileResponse({
      attachment,
      download: args.download,
      headOnly: args.headOnly,
      readAttachmentSource:
        access.tenant && app.attachmentSource(access.tenant),
      storage: args.storage,
    });
  }

  const headers = new Headers({
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  const range = parseRangeHeader(args.range, attachment.bytes);
  if (range === "unsatisfiable") {
    headers.set("content-range", `bytes */${attachment.bytes}`);
    return new Response(null, { headers, status: 416 });
  }

  const body = await args.storage.get(attachment.storageKey, range);
  if (!body) notFound();

  headers.set(
    "content-disposition",
    contentDisposition(
      attachment.filename,
      attachment.contentType,
      args.download,
    ),
  );
  headers.set("content-type", attachment.contentType);
  if (!range) {
    headers.set("content-length", String(attachment.bytes));
    return new Response(body, { headers });
  }
  headers.set(
    "content-range",
    `bytes ${range.start}-${range.end}/${attachment.bytes}`,
  );
  headers.set("content-length", String(range.end - range.start + 1));
  return new Response(body, { headers, status: 206 });
}

async function requireAttachmentAccess(
  db: JuniorDatabase,
  threadId: string,
  viewer: User | undefined,
): Promise<ThreadAccess> {
  const access = (await readThreadAccessFromSql(db, [threadId], viewer)).get(
    threadId,
  );
  if (!access?.canViewPrivateContent) notFound();
  return access;
}

function notFound(): never {
  throwApiError(404, "Attachment not found.");
}
