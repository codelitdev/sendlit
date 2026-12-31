import { observability, productEvents } from "./instance";

export { createSendLitObservability, logger, shutdownObservability } from "./instance";

type Severity = "error" | "warning" | "critical";

const SYSTEM_TEAM_ID = "system";

/** Teams are SendLit's telemetry subject; work outside a team reports as `system`. */
export function getTeamId(teamId?: unknown) {
  if (teamId === null || teamId === undefined) return SYSTEM_TEAM_ID;
  const normalized = String(teamId).trim();
  return normalized || SYSTEM_TEAM_ID;
}

/** The driver's code for a failed query (`42P01` is a missing table, `23505` a
 * duplicate). Drizzle wraps the driver error, so its own message only repeats
 * the SQL. */
export function databaseErrorCode(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" ? cause.code : undefined;
}

export function captureError({
  error,
  source,
  teamId,
  severity = "error",
  context = {},
}: {
  error: unknown;
  source: string;
  teamId?: unknown;
  severity?: Severity;
  context?: Record<string, unknown>;
}) {
  const subjectId = getTeamId(teamId);
  const errorCode = databaseErrorCode(error);
  observability.captureException({
    error,
    source,
    subjectId,
    severity,
    context: {
      ...(errorCode ? { error_code: errorCode } : {}),
      ...context,
      team_id: subjectId,
    },
  });
}

export function captureEvent({
  event,
  source,
  teamId,
  properties = {},
}: {
  event: string;
  source: string;
  teamId?: unknown;
  properties?: Record<string, unknown>;
}) {
  const subjectId = getTeamId(teamId);
  productEvents.captureEvent({
    event,
    source,
    subjectId,
    properties: { ...properties, team_id: subjectId },
  });
}
