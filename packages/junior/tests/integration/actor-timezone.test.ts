import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/chat/actor";
import {
  readUserTimezone,
  saveSlackTimezone,
  upsertIdentity,
} from "@/chat/identities/sql";
import { findActorTimezone } from "@/chat/identities/timezone";
import type { JuniorDatabase } from "@/db/db";
import { juniorUsers } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  createJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "../fixtures/sql";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const TEAM_ID = `TTZ${Date.now()}`;
let fixture: LocalJuniorSqlFixture;

function db(): JuniorDatabase {
  return fixture.sql.db();
}

async function storeSlackTimezone(userId: string, timezone: string) {
  await saveSlackTimezone(db(), { teamId: TEAM_ID, userId }, timezone);
}

async function linkedSlackPerson(slackUserId: string): Promise<string> {
  const identity = await upsertIdentity(testApp(), fixture.sql, {
    email: `${slackUserId.toLowerCase()}@example.com`,
    emailVerified: true,
    kind: "user",
    provider: "slack",
    providerSubjectId: slackUserId,
    providerTenantId: TEAM_ID,
  });
  return identity.userId!;
}

async function find(actor: Actor, userId?: string) {
  return await findActorTimezone({
    actor,
    db: db(),
    nowMs: Date.now(),
    resolveUserId: async () => userId,
  });
}

describe("asker timezone", () => {
  beforeEach(async () => {
    fixture = await createJuniorSqlFixture();
  });

  afterEach(async () => {
    await fixture.close();
  });

  it("uses a Slack asker's profile and saves it on their user", async () => {
    const userId = await linkedSlackPerson("UTZSLACK");
    await storeSlackTimezone("UTZSLACK", "America/New_York");

    await expect(
      find({ platform: "slack", teamId: TEAM_ID, userId: "UTZSLACK" }, userId),
    ).resolves.toBe("America/New_York");
    await expect(readUserTimezone(db(), userId)).resolves.toBe(
      "America/New_York",
    );
  });

  it("uses the linked Slack profile for a web asker", async () => {
    const userId = await linkedSlackPerson("UTZWEB");
    await storeSlackTimezone("UTZWEB", "Europe/Vienna");

    await expect(
      find({ platform: "web", userId, email: "utzweb@example.com" }),
    ).resolves.toBe("Europe/Vienna");
    await expect(readUserTimezone(db(), userId)).resolves.toBe("Europe/Vienna");
  });

  it("uses the saved timezone when Slack has none", async () => {
    const userId = await linkedSlackPerson("UTZSAVED");
    await db()
      .update(juniorUsers)
      .set({ timezone: "Asia/Tokyo" })
      .where(eq(juniorUsers.id, userId));

    await expect(
      find({ platform: "web", userId, email: "utzsaved@example.com" }),
    ).resolves.toBe("Asia/Tokyo");
  });

  it("uses the timezone of a Slack asker who has no user", async () => {
    await upsertIdentity(testApp(), fixture.sql, {
      kind: "user",
      provider: "slack",
      providerSubjectId: "UTZGUEST",
      providerTenantId: TEAM_ID,
    });
    await storeSlackTimezone("UTZGUEST", "Asia/Kuala_Lumpur");

    await expect(
      find({ platform: "slack", teamId: TEAM_ID, userId: "UTZGUEST" }),
    ).resolves.toBe("Asia/Kuala_Lumpur");
  });

  it("returns nothing instead of the install default", async () => {
    const userId = await linkedSlackPerson("UTZNONE");

    await expect(
      find({ platform: "web", userId, email: "utznone@example.com" }),
    ).resolves.toBeUndefined();
    await expect(
      find({ platform: "local", userId: "local-user" }),
    ).resolves.toBeUndefined();
  });
});
