import { getAppContext } from "@/app/context";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { upsertIdentity, upsertLinkedIdentity } from "@/chat/identities/sql";
import {
  executeTool,
  lookupTool,
  seedLinkedIdentities,
} from "../fixtures/user-lookup";
import { juniorIdentities } from "@/db/schema";
import { usersInfoOk, usersListPage } from "../fixtures/slack/factories/api";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
  queueSlackApiError,
} from "../msw/handlers/slack-api";

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

describe("userLookup", () => {
  describe("provider slack", () => {
    it("returns a rich profile for a known user id", async () => {
      queueSlackApiResponse("users.info", {
        body: usersInfoOk({
          userId: "U039RR91S",
          userName: "dcramer",
          realName: "David Cramer",
          displayName: "David Cramer",
          title: "Co-founder & CTO",
          email: "david@sentry.io",
          fields: {
            Xf0123GITHUB: {
              value: "https://github.com/dcramer",
              alt: "dcramer",
              label: "GitHub",
            },
          },
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "U039RR91S",
      });

      expect(result).toMatchObject({
        provider: "slack",
        query: "U039RR91S",
        count: 1,
        mention: "<@U039RR91S>",
        user: {
          id: "U039RR91S",
          name: "dcramer",
          real_name: "David Cramer",
          display_name: "David Cramer",
          title: "Co-founder & CTO",
          email: "david@sentry.io",
          avatar_url: "https://avatars.slack-edge.com/U039RR91S_512.png",
          is_bot: false,
          is_deleted: false,
          mention: "<@U039RR91S>",
        },
      });

      expect(result.user.profile_fields).toHaveLength(1);
      expect(result.user.profile_fields[0]).toMatchObject({
        id: "Xf0123GITHUB",
        label: "GitHub",
        value: "https://github.com/dcramer",
      });

      expect(getCapturedSlackApiCalls("users.info")).toHaveLength(1);
      await expect(
        getAppContext()
          .sql.db()
          .select({ id: juniorIdentities.providerSubjectId })
          .from(juniorIdentities)
          .where(eq(juniorIdentities.providerSubjectId, "U039RR91S")),
      ).resolves.toEqual([]);
    });

    it("returns user without custom fields when none are set", async () => {
      queueSlackApiResponse("users.info", {
        body: usersInfoOk({
          userId: "U0BASIC",
          userName: "basic",
          realName: "Basic User",
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "U0BASIC",
      });

      expect(result).toMatchObject({
        provider: "slack",
        user: {
          id: "U0BASIC",
          name: "basic",
          real_name: "Basic User",
          status_text: "",
          status_emoji: "",
          is_bot: false,
        },
      });
      expect(result.user.profile_fields).toBeUndefined();
    });

    it("rejects malformed custom profile fields", async () => {
      queueSlackApiResponse("users.info", {
        body: {
          ok: true,
          user: {
            id: "U0BASIC",
            profile: { fields: { Xf0123: { value: 123 } } },
          },
        },
      });
      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "slack",
          query: "U0BASIC",
        }),
      ).rejects.toMatchObject({ name: "ZodError" });
    });

    it("handles user not found", async () => {
      queueSlackApiError("users.info", { error: "user_not_found" });

      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "slack",
          query: "U0NONEXISTENT",
        }),
      ).rejects.toMatchObject({
        name: "ToolInputError",
        message: "No Slack user found for the supplied user ID.",
        cause: {
          name: "SlackActionError",
          apiError: "user_not_found",
        },
      });
    });

    it("finds a user by email", async () => {
      queueSlackApiResponse("users.lookupByEmail", {
        body: usersInfoOk({
          userId: "U0EMAIL",
          userName: "emailuser",
          realName: "Email User",
          email: "emailuser@sentry.io",
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "emailuser@sentry.io",
      });

      expect(result).toMatchObject({
        provider: "slack",
        mention: "<@U0EMAIL>",
        user: {
          id: "U0EMAIL",
          name: "emailuser",
          email: "emailuser@sentry.io",
        },
      });

      expect(getCapturedSlackApiCalls("users.lookupByEmail")).toHaveLength(1);
    });

    it("uses a stored identity before asking Slack", async () => {
      await upsertIdentity(getAppContext(), getAppContext().sql, {
        kind: "user",
        provider: "slack",
        providerTenantId: "T0TEST",
        providerSubjectId: "U0STORED",
        email: "stored@sentry.io",
        emailVerified: true,
        displayName: "Stored User",
        handle: "stored",
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "stored@sentry.io",
      });

      expect(result).toMatchObject({
        mention: "<@U0STORED>",
        user: { id: "U0STORED", name: "stored" },
      });
      expect(getCapturedSlackApiCalls("users.lookupByEmail")).toHaveLength(0);
    });

    it("throws when several stored identities share an email", async () => {
      await upsertIdentity(getAppContext(), getAppContext().sql, {
        kind: "user",
        provider: "slack",
        providerTenantId: "T0TEST",
        providerSubjectId: "U0ONE",
        email: "shared@sentry.io",
        emailVerified: true,
        displayName: "One",
        handle: "one",
      });
      await upsertIdentity(getAppContext(), getAppContext().sql, {
        kind: "user",
        provider: "slack",
        providerTenantId: "T0TEST",
        providerSubjectId: "U0TWO",
        email: "shared@sentry.io",
        emailVerified: true,
        displayName: "Two",
        handle: "two",
      });

      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "slack",
          query: "shared@sentry.io",
        }),
      ).rejects.toThrow(
        "Multiple Slack users share verified email shared@sentry.io in workspace T0TEST",
      );
      expect(getCapturedSlackApiCalls("users.lookupByEmail")).toHaveLength(0);
    });

    it("returns error when email not found", async () => {
      queueSlackApiError("users.lookupByEmail", {
        error: "users_not_found",
      });

      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "slack",
          query: "nobody@example.com",
        }),
      ).rejects.toThrow("No Slack user found");
    });

    it("searches and ranks users by name", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            { id: "U1", name: "alice", realName: "Alice Smith" },
            { id: "U2", name: "bob", realName: "Bob Jones" },
            {
              id: "U3",
              name: "untitaker",
              realName: "Markus Unterwaditzer",
              displayName: "Markus",
            },
            { id: "U4", name: "charlie", realName: "Charlie Markus Brown" },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "markus",
      });

      expect(result).toMatchObject({
        provider: "slack",
        query: "markus",
      });

      expect(result.users.length).toBeGreaterThanOrEqual(1);
      expect(result.users[0]).toMatchObject({
        id: "U3",
        mention: "<@U3>",
      });
    });

    it("keeps ambiguous first-name hits multi-match", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            {
              id: "U_COLIN_CURTIN",
              name: "colin.curtin",
              realName: "Colin Curtin",
              displayName: "Colin Curtin (Square)",
            },
            {
              id: "U_COLIN_KAWAI",
              name: "colin.kawai",
              realName: "Colin Kawai",
              displayName: "Colin Kawai",
            },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "colin",
      });

      expect(result).toMatchObject({
        provider: "slack",
        query: "colin",
        count: 2,
      });
      expect(result.mention).toBeUndefined();
      expect(
        result.users.map((user: { id: string }) => user.id).sort(),
      ).toEqual(["U_COLIN_CURTIN", "U_COLIN_KAWAI"]);
    });

    it("ranks a multi-token name above another first-name match", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            {
              id: "U_OTHER_COLIN",
              name: "colin.curtin",
              realName: "Colin Curtin",
              displayName: "Colin Curtin",
            },
            {
              id: "U_FULL_COLIN",
              name: "colin.kawai",
              realName: "Colin Kawai",
              displayName: "Colin Kawai",
            },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "colin kawai",
      });

      expect(result).toMatchObject({
        count: 1,
        mention: "<@U_FULL_COLIN>",
        user: { id: "U_FULL_COLIN" },
      });
    });

    it("keeps accented last-name tokens intact", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            {
              id: "U_GARCIA",
              name: "maria.garcia",
              realName: "Maria García",
              displayName: "Maria García",
            },
            {
              id: "U_OTHER",
              name: "maria.other",
              realName: "Maria Other",
              displayName: "Maria Other",
            },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "garcía",
      });

      expect(result).toMatchObject({
        count: 1,
        mention: "<@U_GARCIA>",
        user: { id: "U_GARCIA" },
      });
    });

    it("ranks an exact name above a longer prefix hit", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            {
              id: "U_ALEX",
              name: "alex",
              realName: "Alex",
              displayName: "Alex",
            },
            {
              id: "U_ALEXANDRA",
              name: "alexandra",
              realName: "Alexandra",
              displayName: "Alexandra",
            },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "alex",
      });

      expect(result.users.map((user: { id: string }) => user.id)).toEqual([
        "U_ALEX",
        "U_ALEXANDRA",
      ]);
    });

    it("returns empty results when no match", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            { id: "U1", name: "alice", realName: "Alice Smith" },
            { id: "U2", name: "bob", realName: "Bob Jones" },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "zzzzzz",
      });

      expect(result).toMatchObject({
        provider: "slack",
        count: 0,
        users: [],
      });
    });

    it("skips bots by default", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            { id: "U1", name: "junior", realName: "Junior Bot", isBot: true },
            { id: "U2", name: "junior-human", realName: "Junior Person" },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "junior",
      });

      expect(result).toMatchObject({
        count: 1,
        mention: "<@U2>",
        user: { id: "U2" },
      });
    });

    it("reports truncated when the default page cap is reached", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [{ id: "U1", name: "alice", realName: "Alice Smith" }],
          nextCursor: "cursor_page2",
        }),
      });
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [{ id: "U2", name: "alice2", realName: "Alice Jones" }],
          nextCursor: "cursor_page3",
        }),
      });
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [{ id: "U3", name: "alice3", realName: "Alice Brown" }],
          nextCursor: "cursor_page4",
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "alice",
      });

      expect(result).toMatchObject({
        count: 3,
        searched_pages: 3,
        truncated: true,
      });
    });

    it("reports not truncated when pagination ends naturally", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [{ id: "U1", name: "alice", realName: "Alice Smith" }],
          nextCursor: "cursor_page2",
        }),
      });
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [{ id: "U2", name: "alice2", realName: "Alice Jones" }],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "alice",
      });

      expect(result).toMatchObject({
        count: 2,
        searched_pages: 2,
        truncated: false,
      });
    });

    it("reports a missing user scope with repair guidance", async () => {
      queueSlackApiError("users.list", {
        error: "missing_scope",
        needed: "users:read",
        provided: "chat:write",
      });

      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "slack",
          query: "alice",
        }),
      ).rejects.toMatchObject({
        name: "ToolInputError",
        message:
          "User lookup is unavailable because this installation is missing the `users:read` scope.",
        cause: {
          name: "SlackActionError",
          code: "missing_scope",
          needed: "users:read",
          provided: "chat:write",
        },
      });
    });

    it("leaves internal Slack failures unexpected", async () => {
      queueSlackApiError("users.list", { error: "fatal_error" });

      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "slack",
          query: "alice",
        }),
      ).rejects.toMatchObject({
        name: "SlackActionError",
        code: "internal_error",
        apiError: "fatal_error",
      });
    });

    it("skips deleted users", async () => {
      queueSlackApiResponse("users.list", {
        body: usersListPage({
          members: [
            {
              id: "U1",
              name: "deleteduser",
              realName: "Deleted User",
              deleted: true,
            },
            { id: "U2", name: "activeuser", realName: "Active User" },
          ],
        }),
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "user",
      });

      expect(result).toMatchObject({
        count: 1,
        mention: "<@U2>",
        user: { id: "U2" },
      });
    });
  });

  describe("provider github", () => {
    it("returns the linked Slack mention for a provider handle", async () => {
      await seedLinkedIdentities(getAppContext(), {
        githubId: "12345",
        githubHandle: "dcramer",
        slackUserId: "U039RR91S",
        slackHandle: "dcramer",
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "github",
        query: "dcramer",
      });

      expect(result).toMatchObject({
        provider: "github",
        query: "dcramer",
        count: 1,
        mention: "<@U039RR91S>",
        user: { id: "U039RR91S", name: "dcramer" },
      });
      expect(result.user).not.toHaveProperty("email");
      expect(getCapturedSlackApiCalls("users.list")).toHaveLength(0);
    });

    it("uses the latest trusted provider handle", async () => {
      const slackIdentity = await upsertIdentity(
        getAppContext(),
        getAppContext().sql,
        {
          kind: "user",
          provider: "slack",
          providerTenantId: "T0TEST",
          providerSubjectId: "U039RR91S",
          email: "dcramer@sentry.io",
          emailVerified: true,
          handle: "dcramer",
        },
      );
      if (!slackIdentity.userId) throw new Error("missing linked user");
      await upsertLinkedIdentity(
        getAppContext(),
        getAppContext().sql,
        slackIdentity.userId,
        {
          kind: "user",
          provider: "github",
          providerSubjectId: "12345",
          handle: "old-login",
        },
      );
      await upsertLinkedIdentity(
        getAppContext(),
        getAppContext().sql,
        slackIdentity.userId,
        {
          kind: "user",
          provider: "github",
          providerSubjectId: "12345",
          handle: "new-login",
        },
      );

      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "github",
          query: "old-login",
        }),
      ).resolves.toMatchObject({ count: 0, users: [] });
      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "github",
          query: "new-login",
        }),
      ).resolves.toMatchObject({
        count: 1,
        mention: "<@U039RR91S>",
      });
    });

    it("accepts the provider subject id", async () => {
      await seedLinkedIdentities(getAppContext(), {
        githubId: "12345",
        githubHandle: "dcramer",
        slackUserId: "U039RR91S",
        slackHandle: "dcramer",
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "github",
        query: "12345",
      });

      expect(result).toMatchObject({
        mention: "<@U039RR91S>",
        user: { id: "U039RR91S" },
      });
    });

    it("returns candidates when several provider identities share a handle", async () => {
      await seedLinkedIdentities(getAppContext(), {
        githubId: "1",
        githubHandle: "shared-login",
        slackUserId: "U1",
        slackHandle: "alice",
      });
      await seedLinkedIdentities(getAppContext(), {
        githubId: "2",
        githubHandle: "shared-login",
        slackUserId: "U2",
        slackHandle: "bob",
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "github",
        query: "shared-login",
      });

      expect(result).toMatchObject({
        provider: "github",
        query: "shared-login",
        count: 2,
      });
      expect(result.mention).toBeUndefined();
      expect(result.users).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "U1", mention: "<@U1>" }),
          expect.objectContaining({ id: "U2", mention: "<@U2>" }),
        ]),
      );
    });

    it("returns empty candidates when no stored provider identity matches", async () => {
      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "github",
        query: "nobody",
      });

      expect(result).toMatchObject({
        provider: "github",
        query: "nobody",
        count: 0,
        users: [],
      });
    });

    it("treats SQL pattern characters as literal provider handles", async () => {
      await seedLinkedIdentities(getAppContext(), {
        githubId: "12345",
        githubHandle: "dcramer",
        slackUserId: "U039RR91S",
        slackHandle: "dcramer",
      });

      for (const query of ["%", "_"]) {
        await expect(
          executeTool(lookupTool(getAppContext()), {
            provider: "github",
            query,
          }),
        ).resolves.toMatchObject({ count: 0, users: [] });
      }
    });

    it("does not return provider identities without a linked Slack identity", async () => {
      await upsertIdentity(getAppContext(), getAppContext().sql, {
        kind: "user",
        provider: "github",
        providerSubjectId: "orphan",
        handle: "orphan",
      });

      const result = await executeTool(lookupTool(getAppContext()), {
        provider: "github",
        query: "orphan",
      });

      expect(result).toMatchObject({ count: 0, users: [] });
    });

    it("lists the linked GitHub handle on a Slack lookup", async () => {
      await seedLinkedIdentities(getAppContext(), {
        githubId: "12345",
        githubHandle: "dcramer",
        slackUserId: "U039RR91S",
        slackHandle: "david",
      });
      queueSlackApiResponse("users.info", {
        body: usersInfoOk({ userId: "U039RR91S", userName: "david" }),
      });
      queueSlackApiResponse("users.info", {
        body: usersInfoOk({ userId: "U0UNLINKED", userName: "unlinked" }),
      });

      await expect(
        executeTool(lookupTool(getAppContext()), {
          provider: "slack",
          query: "U039RR91S",
        }),
      ).resolves.toMatchObject({
        user: {
          id: "U039RR91S",
          linked_identities: [{ provider: "github", handle: "dcramer" }],
        },
      });
      const unlinked = await executeTool(lookupTool(getAppContext()), {
        provider: "slack",
        query: "U0UNLINKED",
      });
      expect(unlinked.user).not.toHaveProperty("linked_identities");
    });
  });

  describe("input validation", () => {
    it("requires only query in the model-facing schema", async () => {
      const tool = lookupTool(getAppContext());

      expect(tool.annotations).toMatchObject({ readOnlyHint: true });
      expect(tool.inputSchema).toMatchObject({
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          provider: { enum: ["slack", "github"] },
          query: { type: "string" },
        },
      });
      expect(
        Object.keys(tool.inputSchema["properties"] as Record<string, unknown>),
      ).toEqual(["provider", "query"]);
    });

    it("rejects the previous mode/value fields", async () => {
      await expect(
        executeTool(lookupTool(getAppContext()), {
          mode: "user_id",
          value: "U123",
        }),
      ).rejects.toThrow("Invalid tool arguments");
    });
  });

  describe("registration", () => {
    it("is registered in createTools", async () => {
      const { createTools } = await import("@/chat/tool-support/create-tools");
      const tools = createTools(
        [],
        {},
        {
          app: getAppContext(),
          turnTools: rootTurnTools,
          conversationId: "slack:C0TEST:1700000000.100000",
          source: createSlackSource({
            teamId: "T0TEST",
            channelId: "C0TEST",

            visibility: "private",
          }),
          destination: {
            platform: "slack",
            teamId: "T0TEST",
            channelId: "C0TEST",
          },
          egress: {
            async fetch() {
              return new Response("ok");
            },
          },
          workspace: {} as any,
        },
      );

      expect(tools).toHaveProperty("userLookup");
      expect(tools["userLookup"]?.description).toContain("provider");
    });
  });
});
