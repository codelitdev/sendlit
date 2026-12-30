/** Drizzle wraps driver errors, so the Postgres code can sit on `cause`. */
export function isUniqueViolation(error: any): boolean {
  return error?.code === "23505" || error?.cause?.code === "23505";
}
