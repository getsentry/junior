import { Hono } from "hono";
import type { AppContext } from "@/app/context";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import {
  acceptedThreadMessageSchema,
  attachmentUploadSchema,
  threadDetailReportSchema,
  spaceSchema,
} from "@/api/schema";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import type { InProcessWorkQueue } from "@junior-tests/fixtures/in-process-work-queue";
import { WEB_VIEWER_EMAIL } from "./history";
import type { FileInput, WebMessageInput } from "./inputs";
import { VIEWER_HEADER } from "./results";

export function createViewerApi(
  app: AppContext,
  queue: InProcessWorkQueue,
): Hono<JuniorApiEnv> {
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (request, next) => {
    const email = request.req.header(VIEWER_HEADER) ?? WEB_VIEWER_EMAIL;
    const viewer = await resolveViewerUser(app, email);
    if (!viewer) throw new Error(`No dashboard user for ${email}`);
    request.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app, conversationWorkQueue: queue }));
  return api;
}

async function uploadWebFiles(
  api: Hono<JuniorApiEnv>,
  message: {
    conversationId?: string;
    files: FileInput[];
    idempotencyKey: string;
    viewerEmail: string;
  },
): Promise<string[]> {
  const ids: string[] = [];
  /* oxlint-disable no-await-in-loop -- Upload in order, so upload ids keep a stable order across recorded runs. */
  for (const file of message.files) {
    if (!file.content) throw new Error(`File ${file.name} needs content`);
    const response = await api.request(
      "/api/attachment-uploads",
      jsonRequest(message.viewerEmail, {
        bytes: file.content.byteLength,
        contentType: file.mimeType,
        ...(message.conversationId
          ? { conversationId: message.conversationId }
          : undefined),
        filename: file.name,
        idempotencyKey: message.idempotencyKey,
      }),
    );
    if (response.status !== 200) {
      throw new Error(
        `Upload returned ${response.status}: ${await response.text()}`,
      );
    }
    const { target, uploadId } = attachmentUploadSchema.parse(
      await response.json(),
    );
    const body = new Uint8Array(file.content);
    const write = target.url.startsWith("/")
      ? await api.request(target.url, {
          body,
          headers: { ...target.headers, [VIEWER_HEADER]: message.viewerEmail },
          method: target.method,
        })
      : await fetch(target.url, {
          body,
          headers: target.headers,
          method: target.method,
        });
    if (!write.ok) throw new Error(`Upload write returned ${write.status}`);
    ids.push(uploadId);
  }
  /* oxlint-enable no-await-in-loop */
  return ids;
}

export function jsonRequest(viewerEmail: string, body: unknown): RequestInit {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VIEWER_HEADER]: viewerEmail,
    },
    body: JSON.stringify(body),
  };
}

async function expectAccepted(response: Response) {
  if (response.status !== 200) {
    throw new Error(
      `Web message returned ${response.status}: ${await response.text()}`,
    );
  }
  return acceptedThreadMessageSchema.parse(await response.json());
}

export async function postWebMessage(
  api: Hono<JuniorApiEnv>,
  message: {
    conversationId?: string | undefined;
    idempotencyKey: string;
    input: WebMessageInput;
    viewerEmail: string;
  },
): Promise<void> {
  const { conversationId, idempotencyKey, input, viewerEmail } = message;
  const uploadIds = input.files?.length
    ? await uploadWebFiles(api, {
        ...(conversationId ? { conversationId } : undefined),
        files: input.files,
        idempotencyKey,
        viewerEmail,
      })
    : undefined;
  await expectAccepted(
    await api.request(
      conversationId
        ? `/api/threads/${encodeURIComponent(conversationId)}/messages`
        : "/api/threads",
      jsonRequest(viewerEmail, {
        idempotencyKey,
        message: input.text,
        ...(uploadIds ? { uploadIds } : undefined),
      }),
    ),
  );
}

export async function createSpace(
  api: Hono<JuniorApiEnv>,
  viewerEmail: string,
  name: string,
  instructions?: string,
): Promise<{ id: string; rootThreadId: string }> {
  const created = await api.request(
    "/api/spaces",
    jsonRequest(viewerEmail, { name, instructions }),
  );
  if (created.status !== 201) {
    throw new Error(
      `Space create returned ${created.status}: ${await created.text()}`,
    );
  }
  return spaceSchema.parse(await created.json());
}

export async function readThreadSpace(
  api: Hono<JuniorApiEnv>,
  viewerEmail: string,
  conversationId: string,
): Promise<{ id: string; name: string } | null> {
  const response = await api.request(
    `/api/threads/${encodeURIComponent(conversationId)}`,
    { headers: { [VIEWER_HEADER]: viewerEmail } },
  );
  if (response.status !== 200) {
    throw new Error(
      `Conversation returned ${response.status}: ${await response.text()}`,
    );
  }
  return threadDetailReportSchema.parse(await response.json()).space ?? null;
}

export async function createLeadThread(
  api: Hono<JuniorApiEnv>,
  viewerEmail: string,
  instructions?: string,
): Promise<string> {
  return (await createSpace(api, viewerEmail, "Eval work", instructions))
    .rootThreadId;
}

export async function actOnInboxItem(
  api: Hono<JuniorApiEnv>,
  args: {
    action: "submit" | "dismiss";
    id: string;
    values?: Record<string, string[]>;
    viewerEmail: string;
  },
): Promise<void> {
  const response = await api.request(
    `/api/inbox-items/${encodeURIComponent(args.id)}/actions`,
    jsonRequest(args.viewerEmail, {
      action: args.action,
      ...(args.values ? { answer: { values: args.values } } : undefined),
    }),
  );
  if (response.status !== 200) {
    throw new Error(
      `Inbox item action returned ${response.status}: ${await response.text()}`,
    );
  }
}
