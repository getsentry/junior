import { describe, expect, it } from "vitest";
import { pendingMigrations, type MigrationRecord } from "@/db/migrate";

const migrations = ["a", "b", "c", "d"].map((hash, index) => ({
  bps: true,
  folderMillis: (index + 1) * 10_000 + 123,
  hash,
  name: hash,
  sql: [],
}));
const [a, b, c, d] = migrations;
const row = (migration: (typeof migrations)[number]): MigrationRecord => ({
  createdAt: migration.folderMillis,
  hash: migration.hash,
  id: 0,
  name: null,
});
const named = (migration: (typeof migrations)[number]): MigrationRecord => ({
  ...row(migration),
  name: migration.name,
});

describe("pending migrations", () => {
  it.each([
    { name: "a new database", records: [], pending: [a, b, c, d] },
    {
      name: "a migration merged after a newer one",
      records: [row(a!), row(c!)],
      pending: [b, d],
    },
    {
      name: "a migration whose time moved",
      records: [row(a!), { ...row(b!), createdAt: 15_000 }],
      pending: [c, d],
    },
    {
      name: "a legacy schema that recorded only its newest migration",
      records: [row(c!)],
      pending: [d],
    },
    {
      name: "a row of a newer release",
      records: [
        row(a!),
        { createdAt: 90_000, hash: "newer", id: 0, name: null },
      ],
      pending: [b, c, d],
    },
    {
      name: "Drizzle v1 rows, which match by name only",
      records: [named(a!), { ...named(c!), createdAt: 0, hash: "edited" }],
      pending: [b, d],
    },
  ])("records only applied migrations for $name", ({ records, pending }) => {
    expect(pendingMigrations(migrations, records)).toEqual(pending);
  });

  it("matches a 0.x row to its Drizzle v1 migration", () => {
    const v1 = migrations.map((migration) => ({
      ...migration,
      folderMillis: Math.floor(migration.folderMillis / 1000) * 1000,
      hash: `${migration.hash}-edited`,
    }));
    expect(pendingMigrations(v1, migrations.slice(0, 3).map(row))).toEqual([
      v1[3],
    ]);
  });
});
