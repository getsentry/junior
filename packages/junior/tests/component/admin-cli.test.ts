import { afterEach, describe, expect, it, vi } from "vitest";
import { runAdmin } from "@/cli/admin";
import { CLI_USAGE } from "@/cli/run";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { upsertIdentity, upsertLinkedIdentity } from "@/chat/identities/sql";
import {
  listAdminUsersFromSql,
  resolveViewerUserFromSql,
} from "@/chat/plugins/viewer";
import { createConfiguredJuniorSqlFixture, useDatabase } from "../fixtures/sql";
import { useAppContext } from "../fixtures/app-context";

useDatabase();

const testApp = useAppContext();

describe("junior admin CLI", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("grants, lists, and revokes the Junior-wide admin role", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await migrateSchema(fixture.sql);

      // Granting works before the person first signs in.
      await expect(
        runAdmin(["grant", "Person@Example.com"], process.env),
      ).resolves.toBe(0);
      await expect(
        resolveViewerUserFromSql(
          testApp(),
          testApp().sql.db(),
          "person@example.com",
        ),
      ).resolves.toMatchObject({ isAdmin: true });

      await expect(runAdmin(["list"], process.env)).resolves.toBe(0);
      expect(log).toHaveBeenLastCalledWith("Person@Example.com");

      // The list reads the identities of every admin in one query.
      const slack = await upsertIdentity(testApp(), fixture.sql, {
        email: "person@example.com",
        emailVerified: true,
        kind: "user",
        provider: "slack",
        providerSubjectId: "U123",
        providerTenantId: "T123",
      });
      await upsertLinkedIdentity(testApp(), fixture.sql, slack.userId!, {
        kind: "user",
        provider: "github",
        providerSubjectId: "42",
      });
      await expect(
        runAdmin(["grant", "other@example.com"], process.env),
      ).resolves.toBe(0);
      const admins = await listAdminUsersFromSql(testApp().sql.db());
      expect(
        admins.map((admin) => [
          admin.email,
          admin.identities.map((identity) => identity.provider),
        ]),
      ).toEqual([
        ["other@example.com", []],
        ["Person@Example.com", ["github", "slack"]],
      ]);
      await expect(
        runAdmin(["revoke", "other@example.com"], process.env),
      ).resolves.toBe(0);

      await expect(
        runAdmin(["revoke", "person@example.com"], process.env),
      ).resolves.toBe(0);
      const revoked = await resolveViewerUserFromSql(
        testApp(),
        testApp().sql.db(),
        "person@example.com",
      );
      expect(revoked?.isAdmin).toBeUndefined();

      // Revoking an unknown email fails without creating a user.
      await expect(
        runAdmin(["revoke", "nobody@example.com"], process.env),
      ).resolves.toBe(1);
      expect(error).toHaveBeenLastCalledWith(
        'No User has the email "nobody@example.com".',
      );
      // Bad arguments print usage before the CLI loads any config.
      await expect(runAdmin(["grant"], {})).resolves.toBe(1);
      expect(error).toHaveBeenLastCalledWith(CLI_USAGE);
    } finally {
      await fixture.close();
    }
  });
});
