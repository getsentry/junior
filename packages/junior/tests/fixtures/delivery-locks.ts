// Delivery stream locks for tests: hold a stream's lock as a delivery that
// still sends does, and wait until a transaction waits for one.
import {
  exactDestinationKey,
  type Destination,
} from "@sentry/junior-plugin-api";
import { sql } from "drizzle-orm";
import * as z from "zod";
import type { EngineContext } from "@/core/engine-context";
import { deliveryStreamLockKey } from "@/delivery/retry";

/**
 * Holds the delivery lock of the Conversation's stream to `destinationKey`,
 * as a delivery that is still sending does, until the returned function is
 * called.
 */
export async function holdStreamLock(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  destinationKey: string,
): Promise<() => Promise<void>> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held!: () => void;
  const lockHeld = new Promise<void>((resolve) => {
    held = resolve;
  });
  const holder = executor.withLock(
    deliveryStreamLockKey({ conversationId, destinationKey }),
    async () => {
      held();
      await released;
    },
  );
  await lockHeld;
  return async () => {
    release();
    await holder;
  };
}

/** Holds the delivery lock of the Conversation's stream to `destination`. */
export function holdDeliveryLock(
  engineCtx: Pick<EngineContext, "executor">,
  conversationId: string,
  destination: Destination,
): Promise<() => Promise<void>> {
  return holdStreamLock(
    engineCtx,
    conversationId,
    exactDestinationKey(destination),
  );
}

const lockWaitsSchema = z.object({
  rows: z.array(z.object({ waiting: z.number() })).length(1),
});

/** Resolves once a transaction waits for an advisory lock. */
export async function waitForAdvisoryLockWait({
  executor,
}: Pick<EngineContext, "executor">) {
  for (let polls = 0; polls < 200; polls += 1) {
    const { rows } = lockWaitsSchema.parse(
      await executor
        .db()
        .execute(
          sql`select count(*)::int as waiting from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`,
        ),
    );
    if (rows[0]!.waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("No transaction waits for an advisory lock");
}
