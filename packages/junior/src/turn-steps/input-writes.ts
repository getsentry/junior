import { eq, sql } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import {
  appendInput,
  writeExclusiveInput,
  writeInput,
} from "@/core/turn/schedule";
import { juniorThreads } from "@/db/schema";
import { nextDetailVersion } from "@/threads/sql/detail-version";

type Input = Parameters<typeof writeInput>[1];

async function touchThreadActivity(
  { executor }: Pick<EngineContext, "executor">,
  input: Input,
): Promise<void> {
  await executor
    .db()
    .update(juniorThreads)
    .set({
      detailVersion: nextDetailVersion,
      lastActivityAt: sql`greatest(${juniorThreads.lastActivityAt}, ${new Date().toISOString()}::timestamptz)`,
    })
    .where(eq(juniorThreads.threadId, input.threadId));
}

export async function writeThreadInput(
  engine: Pick<EngineContext, "executor">,
  input: Input,
): Promise<{ duplicate: boolean }> {
  const written = await writeInput(engine, input);
  if (!written.duplicate) await touchThreadActivity(engine, input);
  return written;
}

export async function writeExclusiveThreadInput(
  engine: Pick<EngineContext, "executor">,
  input: Input,
): Promise<Awaited<ReturnType<typeof writeExclusiveInput>>> {
  const written = await writeExclusiveInput(engine, input);
  if (written === "written") await touchThreadActivity(engine, input);
  return written;
}

export async function appendThreadInput(
  engine: Parameters<typeof appendInput>[0],
  input: Input,
): Promise<{ duplicate: boolean }> {
  const written = await appendInput(engine, input);
  if (!written.duplicate) await touchThreadActivity(engine, input);
  return written;
}
