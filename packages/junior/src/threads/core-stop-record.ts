import type { StateAdapter } from "chat";
import * as z from "zod";

// What a committed core stop owes its caller. The stop's cut commits before
// its host steps run, so when one of them fails, a retry finds no work to
// cut, and it reads the cut's result here instead.
const CORE_STOP_PREFIX = "junior:core_stop:v1";
const CORE_STOP_TTL_MS = 60 * 60 * 1000;

const coreStopRecordSchema = z.object({
  /** The Conversation's stop time after the stop committed. */
  stoppedAtMs: z.number(),
  runId: z.string(),
  /** The dropped person inputs that no attempt claimed. */
  inputIds: z.array(z.string()),
});

/** The result of a committed core stop, by the inputs that it dropped. */
export type CoreStopRecord = z.infer<typeof coreStopRecordSchema>;

const recordKey = (conversationId: string) =>
  `${CORE_STOP_PREFIX}:${conversationId}`;

/** Keep a committed stop's result until the stop returns it. */
export async function saveCoreStopRecord(
  state: StateAdapter,
  conversationId: string,
  record: CoreStopRecord,
): Promise<void> {
  await state.set(recordKey(conversationId), record, CORE_STOP_TTL_MS);
}

/**
 * The result of the stop that left the Conversation stopped at
 * `stoppedAtMs`, if that stop failed before it returned.
 */
export async function readCoreStopRecord(
  state: StateAdapter,
  conversationId: string,
  stoppedAtMs: number | undefined,
): Promise<CoreStopRecord | undefined> {
  if (stoppedAtMs === undefined) return undefined;
  const parsed = coreStopRecordSchema.safeParse(
    await state.get(recordKey(conversationId)),
  );
  return parsed.success && parsed.data.stoppedAtMs === stoppedAtMs
    ? parsed.data
    : undefined;
}

/** Forget a stop's result once the stop returned it. */
export async function deleteCoreStopRecord(
  state: StateAdapter,
  conversationId: string,
): Promise<void> {
  await state.delete(recordKey(conversationId));
}
