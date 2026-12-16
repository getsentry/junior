import { describe, expect, it } from "vitest";
import { readMigrationDatabaseUrl } from "@/cli/upgrade/database-url";

describe("readMigrationDatabaseUrl", () => {
  it("uses the direct Neon endpoint for a pooled URL", () => {
    expect(
      readMigrationDatabaseUrl(
        "postgresql://user:p%40ss@ep-cool-darkness-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
      ),
    ).toBe(
      "postgresql://user:p%40ss@ep-cool-darkness-123456.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require&options=-c+statement_timeout%3D0",
    );
  });

  it("turns the statement timeout off on other URLs", () => {
    for (const [databaseUrl, migrationUrl] of [
      [
        "postgresql://user:pass@ep-cool-darkness-123456.us-east-2.aws.neon.tech/neondb",
        "postgresql://user:pass@ep-cool-darkness-123456.us-east-2.aws.neon.tech/neondb?options=-c+statement_timeout%3D0",
      ],
      [
        "postgresql://user:pass@db-pooler.example.com/app?options=-c%20search_path%3Dapp",
        "postgresql://user:pass@db-pooler.example.com/app?options=-c+search_path%3Dapp+-c+statement_timeout%3D0",
      ],
      [
        "postgres://junior:junior@localhost:54322/junior",
        "postgres://junior:junior@localhost:54322/junior?options=-c+statement_timeout%3D0",
      ],
    ]) {
      expect(readMigrationDatabaseUrl(databaseUrl!)).toBe(migrationUrl);
    }
  });

  it("keeps URLs that it cannot parse", () => {
    const databaseUrl = "postgresql://junior@/junior?host=/var/run/postgresql";
    expect(readMigrationDatabaseUrl(databaseUrl)).toBe(databaseUrl);
  });
});
