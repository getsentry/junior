import { and, eq, gte, lte, sql } from "drizzle-orm";
import { microUsdToUsd } from "@/db/micro-usd";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadMetrics,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import type { PersonalSpendReport } from "./schema/person";
import { turnMetricColumns } from "./person-report";
import { verifiedActorWhere } from "@/chat/identities/verified-user";
import { normalizeEmail } from "@/chat/identities/verified-user";

const SEVEN_DAY_OFFSET = 6;
const THIRTY_DAY_OFFSET = 29;

function spendWindow(nowMs: number) {
  const end = new Date(nowMs);
  const currentDay = new Date(end);
  currentDay.setUTCHours(0, 0, 0, 0);
  const sevenDayStart = new Date(currentDay);
  sevenDayStart.setUTCDate(sevenDayStart.getUTCDate() - SEVEN_DAY_OFFSET);
  const thirtyDayStart = new Date(currentDay);
  thirtyDayStart.setUTCDate(thirtyDayStart.getUTCDate() - THIRTY_DAY_OFFSET);
  return { currentDay, end, sevenDayStart, thirtyDayStart };
}

function viewerWindowWhere(email: string, nowMs: number) {
  const normalizedEmail = normalizeEmail(email);
  const { end, thirtyDayStart } = spendWindow(nowMs);
  return normalizedEmail
    ? and(
        verifiedActorWhere(normalizedEmail),
        eq(juniorThreadMetrics.metric, "cost_micro_usd"),
        gte(juniorThreadMetrics.occurredAt, thirtyDayStart),
        lte(juniorThreadMetrics.occurredAt, end),
      )
    : sql`false`;
}

function personalSpendDaysQuery(
  db: JuniorDatabase,
  email: string,
  nowMs: number,
) {
  const date = sql<string>`TO_CHAR(
    ${juniorThreadMetrics.occurredAt} AT TIME ZONE 'UTC',
    'YYYY-MM-DD'
  )`;
  return db
    .select({ costMicroUsd: turnMetricColumns.costMicroUsd, date })
    .from(juniorThreadMetrics)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreadMetrics.actorIdentityId),
    )
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(viewerWindowWhere(email, nowMs))
    .groupBy(date);
}

export function personalSpendVersionQuery(
  db: JuniorDatabase,
  email: string,
  nowMs: number,
) {
  const { sevenDayStart, thirtyDayStart } = spendWindow(nowMs);
  return db
    .select({
      version: sql<string>`concat_ws(':',
        ${thirtyDayStart.toISOString().slice(0, 10)}::text,
        sum(${juniorThreadMetrics.value})::bigint,
        (sum(${juniorThreadMetrics.value}) filter (
          where ${juniorThreadMetrics.occurredAt} >= ${sevenDayStart}
        ))::bigint
      )`,
    })
    .from(juniorThreadMetrics)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreadMetrics.actorIdentityId),
    )
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(viewerWindowWhere(email, nowMs));
}

export async function readPersonalSpendFromSql(
  db: JuniorDatabase,
  email: string,
  nowMs = Date.now(),
): Promise<PersonalSpendReport> {
  const { currentDay, sevenDayStart, thirtyDayStart } = spendWindow(nowMs);
  const rows = await personalSpendDaysQuery(db, email, nowMs);

  const sevenDayStartDate = sevenDayStart.toISOString().slice(0, 10);
  let sevenDaysMicroUsd = 0;
  let thirtyDaysMicroUsd = 0;
  for (const row of rows) {
    if (row.costMicroUsd === null) continue;
    thirtyDaysMicroUsd += row.costMicroUsd;
    if (row.date >= sevenDayStartDate) {
      sevenDaysMicroUsd += row.costMicroUsd;
    }
  }

  return {
    generatedAt: new Date(nowMs).toISOString(),
    sevenDaysUsd: microUsdToUsd(sevenDaysMicroUsd),
    source: "conversation_index",
    thirtyDaysUsd: microUsdToUsd(thirtyDaysMicroUsd),
    windowEnd: currentDay.toISOString(),
    windowStart: thirtyDayStart.toISOString(),
  };
}
