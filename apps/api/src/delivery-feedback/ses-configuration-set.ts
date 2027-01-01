import { and, eq, notInArray } from "drizzle-orm";
import { db } from "../db/client";
import { espConfigs, espFeedbackConnections } from "../db/schema";

const HEADER = "X-SES-CONFIGURATION-SET";

/**
 * Names the configuration set SendLit created on every message sent through
 * an SES ESP, so SES reports its bounces. SendLit's value replaces the
 * caller's. On a shared (organization) ESP without one, the caller's value is
 * dropped: a team could otherwise route its bounces away from the
 * organization's reputation guard.
 */
export async function withSesConfigurationSet(
  espConfigId: string,
  headers?: Record<string, string>,
): Promise<Record<string, string> | undefined> {
  const [esp] = await db
    .select({
      provider: espConfigs.provider,
      ownerScope: espConfigs.ownerScope,
      configurationSet: espFeedbackConnections.sesConfigurationSet,
    })
    .from(espConfigs)
    .leftJoin(
      espFeedbackConnections,
      and(
        eq(espFeedbackConnections.espConfigId, espConfigs.id),
        notInArray(espFeedbackConnections.status, ["retiring", "disabled"]),
      ),
    )
    .where(eq(espConfigs.id, espConfigId))
    .limit(1);
  if (esp?.provider !== "ses") return headers;
  if (!esp.configurationSet && esp.ownerScope !== "organization") return headers;
  return {
    ...Object.fromEntries(
      Object.entries(headers ?? {}).filter(
        ([name]) => name.trim().toLowerCase() !== HEADER.toLowerCase(),
      ),
    ),
    ...(esp.configurationSet ? { [HEADER]: esp.configurationSet } : {}),
  };
}
