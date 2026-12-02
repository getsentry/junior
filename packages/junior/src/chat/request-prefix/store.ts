/**
 * The request prefix that each History version of a Conversation keeps:
 * the system prompt sections and tools of its first request. A prefix is
 * stored once by its hash. A missing record only costs a cache write: the
 * request keeps the current prefix.
 */
import { createHash } from "node:crypto";
import type { Tool } from "@earendil-works/pi-ai/compat";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { RequestPrefix } from "@/core/prompt/system-messages";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";

const KEY_PREFIX = "junior:request_prefix";
// A History version keeps its prefix for this long. The provider cache is
// gone long before, so a later request keeps the current prefix.
const KEPT_TTL_MS = JUNIOR_THREAD_STATE_TTL_MS;
// Longer than a kept record, so a prefix outlives the records that a
// deployment writes in its first weeks.
const PREFIX_TTL_MS = 4 * KEPT_TTL_MS;

const prefixKey = (hash: string) => `${KEY_PREFIX}:${hash}`;
const keptKey = (conversationId: string, historyVersion: number) =>
  `${KEY_PREFIX}:kept:${conversationId}:${historyVersion}`;

// Another release can write a record, so unknown fields are dropped.
const prefixSchema = z.object({
  sections: z.record(z.string(), z.string()),
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      parameters: z.record(z.string(), z.unknown()),
      constrainedSampling: z
        .custom<NonNullable<Tool["constrainedSampling"]>>()
        .optional(),
    }),
  ),
});

type PrefixApp = Pick<AppContext, "state" | "stores">;

function prefixHash(prefix: RequestPrefix): string {
  return createHash("sha256").update(JSON.stringify(prefix)).digest("hex");
}

async function readKept(
  app: PrefixApp,
  conversationId: string,
  historyVersion: number,
): Promise<RequestPrefix | undefined> {
  const hash = await app.state.get<string>(
    keptKey(conversationId, historyVersion),
  );
  const stored = hash ? await app.state.get(prefixKey(hash)) : null;
  return stored === null ? undefined : prefixSchema.parse(stored);
}

async function writeKept(
  app: PrefixApp,
  conversationId: string,
  historyVersion: number,
  prefix: RequestPrefix,
): Promise<void> {
  const hash = prefixHash(prefix);
  await app.state.setIfNotExists(prefixKey(hash), prefix, PREFIX_TTL_MS);
  await app.state.set(
    keptKey(conversationId, historyVersion),
    hash,
    KEPT_TTL_MS,
  );
}

/**
 * Return the prefix that the current History version of a Conversation
 * keeps. A version that keeps none keeps `current`. Tools in `current` are
 * declarations, from `toToolDeclaration`.
 */
export async function resolveRequestPrefix(
  app: PrefixApp,
  conversationId: string,
  current: RequestPrefix,
): Promise<RequestPrefix> {
  const historyVersion =
    await app.stores.events.loadCurrentHistoryVersion(conversationId);
  const kept = await readKept(app, conversationId, historyVersion);
  if (kept) return kept;
  await writeKept(app, conversationId, historyVersion, current);
  return current;
}

/**
 * Keep `prefix` for the current History version of a Conversation, after a
 * history replacement started it.
 */
export async function keepRequestPrefix(
  app: PrefixApp,
  conversationId: string,
  prefix: RequestPrefix,
): Promise<void> {
  await writeKept(
    app,
    conversationId,
    await app.stores.events.loadCurrentHistoryVersion(conversationId),
    prefix,
  );
}
