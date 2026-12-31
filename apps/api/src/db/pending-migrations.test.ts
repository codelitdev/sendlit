import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrationsFolder } from "./migrations-folder";

const captureError = mock();
const emailOperators = mock(async () => {});
mock.module("../observability", () => ({ captureError }));
mock.module("../operations/alerts", () => ({
  emailOperators,
  operatorRecipients: () => ["ops@example.com"],
}));

const { countPendingMigrations, reportPendingMigrations } = await import(
  "./pending-migrations"
);

const migrations = readMigrationFiles({ migrationsFolder });
const databaseAt = (latest: number | null) => ({
  // Postgres returns bigint values as strings.
  query: mock(async () => ({ rows: [{ latest: latest && String(latest) }] })),
});
const upToDate = migrations.at(-1)!.folderMillis;
const twoBehind = migrations.at(-3)!.folderMillis;

const nodeEnv = process.env.NODE_ENV;
beforeEach(() => {
  process.env.NODE_ENV = "production";
  captureError.mockClear();
  emailOperators.mockClear();
});
afterEach(() => {
  process.env.NODE_ENV = nodeEnv;
});

describe("pending migrations", () => {
  it("counts what the database hasn't had", async () => {
    expect(await countPendingMigrations(databaseAt(upToDate))).toBe(0);
    expect(await countPendingMigrations(databaseAt(twoBehind))).toBe(2);
    expect(await countPendingMigrations(databaseAt(null))).toBe(migrations.length);
  });

  it("stays quiet when the database is up to date", async () => {
    await reportPendingMigrations(databaseAt(upToDate));
    expect(captureError).not.toHaveBeenCalled();
    expect(emailOperators).not.toHaveBeenCalled();
  });

  it("reports and emails operators when the database is behind", async () => {
    await reportPendingMigrations(databaseAt(twoBehind));
    expect(captureError).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "service.pending_migrations",
        severity: "critical",
        context: { count: 2 },
      }),
    );
    expect(emailOperators).toHaveBeenCalledTimes(1);
  });

  it("never throws when the check itself fails", async () => {
    const query = mock(async () => {
      throw new Error("relation does not exist");
    });
    await reportPendingMigrations({ query });
    expect(captureError).toHaveBeenCalledTimes(1);
  });
});
