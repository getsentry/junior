import type { StateAdapter } from "chat";
import * as z from "zod";

const CORE_STOP_PREFIX = "junior:core_stop:v1";
const CORE_STOP_TTL_MS = 60 * 60 * 1000;

const coreStopRecordSchema = z.object({
  stoppedAtMs: z.number(),
  runId: z.string(),
  inputIds: z.array(z.string()),
});

export type CoreStopRecord = z.infer<typeof coreStopRecordSchema>;

const recordKey = (conversationId: string) =>
  `${CORE_STOP_PREFIX}:${conversationId}`;

export async function saveCoreStopRecord(
  state: StateAdapter,
  conversationId: string,
  record: CoreStopRecord,
): Promise<void> {
  await state.set(recordKey(conversationId), record, CORE_STOP_TTL_MS);
}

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

export async function deleteCoreStopRecord(
  state: StateAdapter,
  conversationId: string,
): Promise<void> {
  await state.delete(recordKey(conversationId));
}
