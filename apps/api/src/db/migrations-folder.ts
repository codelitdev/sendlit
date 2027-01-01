import { existsSync } from "node:fs";

/** Where this build's SQL migrations are, from the repository root (as in the
 * Docker image) or from `apps/api`. */
export const migrationsFolder =
  process.env.MIGRATIONS_FOLDER ||
  (existsSync("apps/api/drizzle") ? "apps/api/drizzle" : "drizzle");
