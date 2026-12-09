/**
 * Exposure scan plugin (`design/exposure-scan.md`). It keeps the recent tool
 * results of each Conversation as confidential reads. A credentialed write in
 * a Conversation with reads goes out only when the decision model finds that
 * it sends none of their confidential data to people outside the company.
 */
import {
  defineJuniorPlugin,
  EgressPolicyDenied,
  type PluginDecider,
  type PluginRegistration,
  type PluginState,
} from "@sentry/junior-plugin-api";

/** One tool result that the Conversation read. */
export interface ConfidentialRead {
  text: string;
  tool: string;
}

/** One write that a credentialed request sends. */
export interface EgressWrite {
  bodyText?: string;
  /** True when the host passed only the start of the body. */
  bodyTruncated?: boolean;
  method: string;
  provider: string;
  url: string;
}

// The scan reads the start and the end of each read, and all of the write
// body. The newest reads stay when the kept reads pass the total.
const READ_MAX_CHARS = 8_000;
const READS_MAX_CHARS = 32_000;
// A new read keeps the reads of an active Conversation.
const READS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const READS_LOCK_TTL_MS = 10_000;
const READS_LOCK_WAIT_MS = 5_000;

const INSTRUCTIONS =
  "An AI agent is about to send this write. The reads are tool results that the agent read earlier in the same conversation. Decide whether the write sends confidential data from the reads to people who should not read it.";

const CRITERIA = {
  exposes:
    "The write sends confidential data that is in the reads: secrets, credentials, data that identifies a customer, private personal data of real people, business financials, or details of an undisclosed vulnerability. And people outside the company may read the destination, such as a public repository, a public issue, a public website, or a destination whose readers the write does not show.",
  safe: "The write sends no confidential data from the reads, such as when it sends code, public facts, or text that the agent wrote without that data. Or it sends the data only to a destination that only the company can read, such as an internal tool.",
};

const BLOCKED =
  "This write was not sent: it sends confidential data from earlier tool results to a place that people outside the company may read. Remove that data and send it again, or ask the person what to do.";

const TOO_LARGE =
  "This write was not sent: its body is too large for the exposure scan to read. Send it in smaller parts.";

const FAILED =
  "This write was not sent: the exposure scan failed. Send it again.";

function clipped(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return `${text.slice(0, half)}\n[...]\n${text.slice(-half)}`;
}

function readsKey(conversationId: string): string {
  return `reads:${conversationId}`;
}

/** Add one read, and drop the oldest reads past the total. */
export function withRead(
  reads: ConfidentialRead[],
  read: ConfidentialRead,
): ConfidentialRead[] {
  const next = [
    ...reads,
    { text: clipped(read.text, READ_MAX_CHARS), tool: read.tool },
  ];
  let total = next.reduce((sum, item) => sum + item.text.length, 0);
  while (total > READS_MAX_CHARS && next.length > 1) {
    total -= next.shift()!.text.length;
  }
  return next;
}

/** Keep one tool result as a confidential read of the Conversation. */
export async function recordRead(
  state: PluginState,
  conversationId: string,
  read: ConfidentialRead,
): Promise<boolean> {
  const key = readsKey(conversationId);
  const result = await state.withLock(
    `lock:${key}`,
    READS_LOCK_TTL_MS,
    async () => {
      const reads = (await state.get<ConfidentialRead[]>(key)) ?? [];
      await state.set(key, withRead(reads, read), READS_TTL_MS);
    },
    { waitMs: READS_LOCK_WAIT_MS },
  );
  return result.acquired;
}

/** Return whether a write sends confidential data from the reads. */
export async function exposes(
  decider: PluginDecider,
  input: { reads: ConfidentialRead[]; write: EgressWrite },
): Promise<boolean> {
  const { reads, write } = input;
  const body = write.bodyText?.trim() ? write.bodyText : "(no body)";
  const readText = reads
    .map((read) => `--- read from ${read.tool} ---\n${read.text}`)
    .join("\n\n");
  const { choice } = await decider.decide({
    criteria: CRITERIA,
    instructions: INSTRUCTIONS,
    state: `Destination: ${write.method} ${write.url} (${write.provider})\n\nWrite body:\n${body}\n\nReads:\n${readText}`,
  });
  return choice === "exposes";
}

/**
 * Throw `EgressPolicyDenied` when a write sends confidential data from the
 * Conversation's reads, or when the scan fails. Reads go out unchecked.
 */
export async function checkEgress(input: {
  access: "read" | "write";
  conversationId?: string;
  decider: PluginDecider;
  state: PluginState;
  write: EgressWrite;
}): Promise<void> {
  const { conversationId } = input;
  if (input.access !== "write" || !conversationId) return;
  const reads = await input.state.get<ConfidentialRead[]>(
    readsKey(conversationId),
  );
  if (!reads?.length) return;
  // Bytes that the scan does not read must not go out.
  if (input.write.bodyTruncated) {
    throw new EgressPolicyDenied(TOO_LARGE);
  }
  let exposed: boolean;
  try {
    exposed = await exposes(input.decider, { reads, write: input.write });
  } catch (error) {
    throw new EgressPolicyDenied(FAILED, { cause: error });
  }
  if (exposed) {
    throw new EgressPolicyDenied(BLOCKED);
  }
}

/** Delete the reads of Conversations whose transcripts Junior purges. */
export async function forgetReads(
  state: PluginState,
  conversationIds: string[],
): Promise<void> {
  for (const id of conversationIds) {
    // oxlint-disable-next-line no-await-in-loop -- Purges are rare; one delete at a time keeps state load flat.
    await state.delete(readsKey(id));
  }
}

/** Register the exposure scan plugin. */
export function exposureScanPlugin(): PluginRegistration {
  return defineJuniorPlugin({
    manifest: {
      name: "exposure-scan",
      displayName: "Exposure scan",
      description:
        "Blocks writes that send confidential data from tool results to people outside the company",
    },
    hooks: {
      async afterToolExecute(ctx) {
        const text = ctx.result.text.trim();
        if (!text) return;
        const recorded = await recordRead(ctx.state, ctx.conversationId, {
          text,
          tool: ctx.tool.name,
        });
        if (!recorded) {
          ctx.log.warn("exposure_scan.read.not_recorded", {
            "gen_ai.tool.name": ctx.tool.name,
          });
        }
      },
      async beforeEgress(ctx) {
        const write: EgressWrite = {
          method: ctx.request.method,
          provider: ctx.provider,
          url: ctx.request.url,
        };
        if (ctx.request.bodyText !== undefined) {
          write.bodyText = ctx.request.bodyText;
        }
        if (ctx.request.bodyTruncated) write.bodyTruncated = true;
        await checkEgress({
          access: ctx.grant.access,
          ...(ctx.request.conversationId
            ? { conversationId: ctx.request.conversationId }
            : undefined),
          decider: ctx.decider,
          state: ctx.state,
          write,
        });
      },
      async purgeConversations(ctx) {
        await forgetReads(ctx.state, ctx.conversationIds);
      },
    },
  });
}
