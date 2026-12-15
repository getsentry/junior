import { compat__recordCoreProgress } from "@/threads/sql/compat__core-work";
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

export async function compat__writeInput(
  engine: Pick<EngineContext, "executor">,
  input: Input,
): Promise<{ duplicate: boolean }> {
  const written = await writeInput(engine, input);
  if (!written.duplicate) await recordInputSaved(engine, input);
  return written;
}

export async function compat__writeExclusiveInput(
  engine: Pick<EngineContext, "executor">,
  input: Input,
): Promise<Awaited<ReturnType<typeof writeExclusiveInput>>> {
  const written = await writeExclusiveInput(engine, input);
  if (written === "written") await recordInputSaved(engine, input);
  return written;
}

export async function compat__appendInput(
  engine: Parameters<typeof appendInput>[0],
  input: Input,
): Promise<{ duplicate: boolean }> {
  const written = await appendInput(engine, input);
  if (!written.duplicate) await recordInputSaved(engine, input);
  return written;
}
