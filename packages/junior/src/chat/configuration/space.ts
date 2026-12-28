import type { BaseContext } from "@/base-context";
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
import { juniorThreads, juniorSpaceConfigurations } from "@/db/schema";

const rootThread = alias(juniorThreads, "space_config_root");

export interface SpaceConfigEntry {
  key: string;
  value: ConfigValue;
  updatedAt: Date;
}

export async function listSpaceConfiguration(
  app: Pick<BaseContext, "sql">,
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
  app: Pick<BaseContext, "sql">,
  args: {
    key: string;
    spaceId: string;
    updatedByUserId: string;
    value: ConfigValue;
  },
): Promise<string | undefined> {
  const error = validateConfigKey(args.key) ?? validateConfigValue(args.value);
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
  app: Pick<BaseContext, "sql">,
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

export async function readThreadSpaceConfiguration(
  app: Pick<BaseContext, "sql">,
  threadId: string,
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
        rootThread.threadId,
        sql`coalesce(${juniorThreads.rootThreadId}, ${juniorThreads.threadId})`,
      ),
    )
    .innerJoin(
      juniorSpaceConfigurations,
      eq(juniorSpaceConfigurations.spaceId, rootThread.spaceId),
    )
    .where(eq(juniorThreads.threadId, threadId));
  return Object.fromEntries(
    rows.map((row) => [
      row.key,
      configValueSchema.parse(JSON.parse(row.value)),
    ]),
  );
}
