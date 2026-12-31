import { readMigrationFiles } from "drizzle-orm/migrator";
import { captureError } from "../observability";
import { emailOperators, operatorRecipients } from "../operations/alerts";
import logger from "../services/log";
import { migrationsFolder } from "./migrations-folder";

type Queryable = {
  query(text: string): Promise<{ rows: Record<string, unknown>[] }>;
};

/** How many of this build's migrations the database hasn't had. Compares
 * times the way drizzle's migrator does, so both agree on what is pending. */
export async function countPendingMigrations(pool: Queryable): Promise<number> {
  const { rows } = await pool.query(
    "select max(created_at) as latest from drizzle.__drizzle_migrations",
  );
  const latest = Number(rows[0]?.latest ?? 0);
  return readMigrationFiles({ migrationsFolder }).filter(
    (migration) => migration.folderMillis > latest,
  ).length;
}

/**
 * Tells operators when the API starts on a database that is missing
 * migrations, e.g. a restarted pod that pulled a newer image. Queries on the
 * missing tables and columns fail until the migration job runs.
 *
 * It only reports: refusing to start would turn a partial outage into a full
 * one. Never throws.
 */
export async function reportPendingMigrations(pool: Queryable): Promise<void> {
  // Development databases may be built with `db:push`, which records nothing.
  if (process.env.NODE_ENV !== "production") return;
  try {
    const count = await countPendingMigrations(pool);
    if (count === 0) return;
    logger.error({ count }, "Database is missing migrations");
    captureError({
      error: new Error("Database is missing migrations"),
      source: "service.pending_migrations",
      severity: "critical",
      context: { count },
    });
    const operators = operatorRecipients("OPERATOR_ALERT_EMAIL");
    await emailOperators(
      operators.length ? operators : operatorRecipients("BILLING_ALERT_EMAIL"),
      "SendLit is running on an outdated database",
      `SendLit started, but its database is missing ${count} migration(s). Requests that need them will fail. Run the migration job for the deployed image.`,
    );
  } catch (error) {
    logger.error({ error: (error as Error).message }, "Pending migration check failed");
    captureError({ error, source: "service.pending_migrations" });
  }
}
