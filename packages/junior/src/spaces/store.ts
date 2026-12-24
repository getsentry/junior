import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import { randomUUID } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { ThreadPrivacy } from "@/records/thread-values";
import { makeSpaceRoot } from "@/spaces/space-root";
import type { SpaceKind } from "./schema/space";
import { readSpace, type Space } from "@/threads/sql/spaces";
import { setThreadTitle } from "@/threads/sql/title";
import { webActorFromUser } from "@/chat/actor";
import { recordWebThreadActivity } from "@/threads/actions/web-input";
import { juniorThreads, juniorSpaces } from "@/db/schema";

export async function createSpace(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  args: {
    creator: Pick<User, "displayName" | "email" | "id">;
    name: string;
    instructions: string | null;
    visibility: ThreadPrivacy;
    kind?: SpaceKind;
  },
): Promise<Space> {
  const threadId = `local:web:${randomUUID()}`;
  const id = await app.sql.transaction(async () => {
    await recordWebThreadActivity(app, {
      actor: webActorFromUser(args.creator),
      threadId,
      nowMs: Date.now(),
      rootTitle: args.name,
      rootVisibility: args.visibility,
    });
    return await makeSpaceRoot(app, {
      threadId,
      creatorUserId: args.creator.id,
      instructions: args.instructions,
      kind: args.kind,
    });
  });
  const space = id ? await readSpace(app, args.creator.id, id) : undefined;
  if (!space) throw new Error("The Space was not saved");
  return space;
}

export async function updateSpace(
  app: Pick<BaseContext, "sql">,
  spaceId: string,
  changes: {
    name?: string | undefined;
    instructions?: string | null | undefined;
  },
): Promise<void> {
  const executor = app.sql;
  await executor.transaction(async () => {
    if (changes.name !== undefined) {
      const [root] = await executor
        .db()
        .select({ id: juniorThreads.threadId })
        .from(juniorThreads)
        .where(eq(juniorThreads.spaceId, spaceId))
        .limit(1);
      if (root) await setThreadTitle(executor, root.id, changes.name);
    }
    await executor
      .db()
      .update(juniorSpaces)
      .set({
        ...(changes.instructions !== undefined
          ? { instructions: changes.instructions }
          : undefined),
        updatedAt: new Date(),
      })
      .where(eq(juniorSpaces.id, spaceId));
  });
}
