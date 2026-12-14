import type { AppContext } from "@/app/context-types";
import { and, asc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  configValueSchema,
  type ConfigValue,
} from "@/chat/configuration/types";
import {
  validateConfigKey,
  validateConfigValue,
} from "@/chat/configuration/validation";
import {
  juniorThreads,
  juniorSpaceConfigurations,
  juniorSpaces,
} from "@/db/schema";

const rootThread = alias(juniorThreads, "space_config_root");

export interface SpaceConfigEntry {
  key: string;
  value: ConfigValue;
  updatedAt: Date;
}

export async function listSpaceConfiguration(
  app: Pick<AppContext, "sql">,
  spaceId: string,
): Promise<SpaceConfigEntry[]> {
  const rows = await app.sql
    .db()
    .select({
      key: juniorSpaceConfigurations.key,
      value: juniorSpaceConfigurations.value,
      updatedAt: juniorSpaceConfigurations.updatedAt,
    })
    .from(juniorSpaceConfigurations)
    .where(eq(juniorSpaceConfigurations.spaceId, spaceId))
    .orderBy(asc(juniorSpaceConfigurations.key));
  return rows.map((row) => ({
    ...row,
    value: configValueSchema.parse(JSON.parse(row.value)),
  }));
}

export async function setSpaceConfiguration(
  app: Pick<AppContext, "sql">,
  args: {
    key: string;
    spaceId: string;
    updatedByUserId: string;
    value: ConfigValue;
  },
): Promise<string | undefined> {
  const error =
    validateConfigKey(args.key) ?? validateConfigValue(args.key, args.value);
  if (error) return error;
  const values = {
    value: JSON.stringify(args.value),
    updatedAt: new Date(),
    updatedByUserId: args.updatedByUserId,
  };
  await app.sql
    .db()
    .insert(juniorSpaceConfigurations)
    .values({ spaceId: args.spaceId, key: args.key, ...values })
    .onConflictDoUpdate({
      target: [
        juniorSpaceConfigurations.spaceId,
        juniorSpaceConfigurations.key,
      ],
      set: values,
    });
  return undefined;
}

export async function unsetSpaceConfiguration(
  app: Pick<AppContext, "sql">,
  spaceId: string,
  key: string,
): Promise<void> {
  await app.sql
    .db()
    .delete(juniorSpaceConfigurations)
    .where(
      and(
        eq(juniorSpaceConfigurations.spaceId, spaceId),
        eq(juniorSpaceConfigurations.key, key),
      ),
    );
}

export interface ThreadSpace {
  id: string;
  name: string;
  instructions: string | null;
}

export async function readThreadSpace(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<ThreadSpace | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      id: juniorSpaces.id,
      name: sql<string>`coalesce(${rootThread.title}, '')`,
      instructions: juniorSpaces.instructions,
    })
    .from(juniorThreads)
    .innerJoin(
      rootThread,
      eq(
        rootThread.conversationId,
        sql`coalesce(${juniorThreads.rootConversationId}, ${juniorThreads.conversationId})`,
      ),
    )
    .innerJoin(juniorSpaces, eq(juniorSpaces.id, rootThread.spaceId))
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  return row;
}

export async function readThreadSpaceConfiguration(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<Record<string, ConfigValue>> {
  const rows = await app.sql
    .db()
    .select({
      key: juniorSpaceConfigurations.key,
      value: juniorSpaceConfigurations.value,
    })
    .from(juniorThreads)
    .innerJoin(
      rootThread,
      eq(
        rootThread.conversationId,
        sql`coalesce(${juniorThreads.rootConversationId}, ${juniorThreads.conversationId})`,
      ),
    )
    .innerJoin(
      juniorSpaceConfigurations,
      eq(juniorSpaceConfigurations.spaceId, rootThread.spaceId),
    )
    .where(eq(juniorThreads.conversationId, conversationId));
  return Object.fromEntries(
    rows.map((row) => [
      row.key,
      configValueSchema.parse(JSON.parse(row.value)),
    ]),
  );
}
