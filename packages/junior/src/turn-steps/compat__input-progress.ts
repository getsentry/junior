// Compat: exists only while main's readers read `execution_updated_at`;
// delete it with main's mailbox. Main's mailbox write moves that time for
// each saved input (chat/task-execution/store.ts:appendInboundMessage), so
// listAgents and `lastProgressAt` see queued work.
import { compat__recordCoreProgress } from "@/chat/conversations/sql/compat__core-work";
import type { EngineContext } from "@/core/engine-context";
import {
  appendInput,
  writeExclusiveInput,
  writeInput,
} from "@/core/turn/schedule";

type Input = Parameters<typeof writeInput>[1];

async function recordInputSaved(
  { executor }: Pick<EngineContext, "executor">,
  input: Input,
): Promise<void> {
  await compat__recordCoreProgress(
    executor.db(),
    input.conversationId,
    Date.now(),
  );
}

/** `writeInput`, which also moves main's execution time when it writes. */
export async function compat__writeInput(
  engine: Pick<EngineContext, "executor">,
  input: Input,
): Promise<{ duplicate: boolean }> {
  const written = await writeInput(engine, input);
  if (!written.duplicate) await recordInputSaved(engine, input);
  return written;
}

/** `writeExclusiveInput`, which also moves main's execution time. */
export async function compat__writeExclusiveInput(
  engine: Pick<EngineContext, "executor">,
  input: Input,
): Promise<Awaited<ReturnType<typeof writeExclusiveInput>>> {
  const written = await writeExclusiveInput(engine, input);
  if (written === "written") await recordInputSaved(engine, input);
  return written;
}

/** `appendInput`, which also moves main's execution time. */
export async function compat__appendInput(
  engine: Parameters<typeof appendInput>[0],
  input: Input,
): Promise<{ duplicate: boolean }> {
  const written = await appendInput(engine, input);
  if (!written.duplicate) await recordInputSaved(engine, input);
  return written;
}
