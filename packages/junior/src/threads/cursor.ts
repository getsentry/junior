import { createHmac, timingSafeEqual } from "node:crypto";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";

const CURSOR_CONTEXT = "junior-conversation-report-cursor";

const threadCursorPayloadSchema = z
  .object({
    conversationId: z.string().min(1),
    seq: z.number().int().min(-1),
    /** Transcript version of the detail that issued an `appendCursor`. */
    transcript: z.string().min(1).optional(),
    version: z.literal(1),
  })
  .strict();

type ThreadCursorPayload = z.infer<typeof threadCursorPayloadSchema>;

function cursorSecret(app: Pick<AppContext, "config">): string {
  const secret = app.config.secrets.juniorSecret;
  if (!secret) {
    throw new Error("Cannot sign conversation cursor without JUNIOR_SECRET");
  }
  return secret;
}

/** Sign one encoded cursor with the domain-separated server secret. */
function signature(app: Pick<AppContext, "config">, payload: string): string {
  return createHmac("sha256", cursorSecret(app))
    .update(`${CURSOR_CONTEXT}:${payload}`)
    .digest("base64url");
}

/** Encode an authenticated, conversation-bound event position for an API cursor. */
export function encodeThreadCursor(
  app: Pick<AppContext, "config">,
  payload: Omit<ThreadCursorPayload, "version">,
): string {
  const encoded = Buffer.from(
    JSON.stringify({ ...payload, version: 1 }),
    "utf8",
  ).toString("base64url");
  return `${encoded}.${signature(app, encoded)}`;
}

/** Decode an authenticated reporting cursor for the expected conversation. */
export function decodeThreadCursor(
  app: Pick<AppContext, "config">,
  args: {
    conversationId: string;
    cursor: string;
  },
): { seq: number; transcript?: string } | undefined {
  const [encoded, actualSignature, extra] = args.cursor.split(".");
  if (!encoded || !actualSignature || extra !== undefined) return undefined;
  const expected = Buffer.from(signature(app, encoded));
  const actual = Buffer.from(actualSignature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return undefined;
  }

  try {
    const parsed = threadCursorPayloadSchema.parse(
      JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")),
    );
    if (parsed.conversationId !== args.conversationId) {
      return undefined;
    }
    return {
      seq: parsed.seq,
      ...(parsed.transcript ? { transcript: parsed.transcript } : undefined),
    };
  } catch {
    return undefined;
  }
}
