import { and, eq, notExists, sql } from "drizzle-orm";
import { db } from "../db/client";
import { teamApiKeys, teamMembers, teamPurges, teams } from "../db/schema";
import { recordOrganizationAuditEvent } from "../organization/audit";

export type TeamPurge = typeof teamPurges.$inferSelect;

/** What a purged team's row is called: the row outlives the team because
 * ledger, quota and audit rows point at it. */
export const PURGED_TEAM_NAME = "Deleted team";

/** How long after the request erasing starts. Archiving stops new sends at
 * once, so this only lets a send that was already talking to the ESP (up to a
 * minute of socket silence) finish and be counted. */
export const PURGE_SETTLE_MS = 2 * 60_000;

/** A `teams` condition: leaves out teams that were purged. */
export function notPurged() {
  return notExists(
    db.select({ one: sql`1` }).from(teamPurges).where(eq(teamPurges.teamId, teams.id)),
  );
}

export async function isTeamPurged(teamId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: teamPurges.id })
    .from(teamPurges)
    .where(eq(teamPurges.teamId, teamId))
    .limit(1);
  return Boolean(row);
}

/** The purge asked for a team of this organization, by public team id. */
export async function getTeamPurge(
  organizationId: string,
  publicTeamId: string,
): Promise<TeamPurge | null> {
  const [row] = await db
    .select({ purge: teamPurges })
    .from(teamPurges)
    .innerJoin(teams, eq(teams.id, teamPurges.teamId))
    .where(
      and(
        eq(teamPurges.organizationId, organizationId),
        eq(teams.teamId, publicTeamId),
      ),
    )
    .limit(1);
  return row?.purge ?? null;
}

/**
 * Irreversibly gives up a provisioned team (ADR 0016). In one transaction the
 * team stops sending, loses its keys and members, disappears from every API
 * and frees its external id; `purge-worker.ts` then erases its data. Asking
 * again returns the purge under way or done.
 *
 * Throws `team_not_found`, `team_not_provisioned` (made in the dashboard, not
 * by an integration) or `external_id_mismatch`.
 */
export async function requestTeamPurge(input: {
  organizationId: string;
  publicTeamId: string;
  externalId: string;
  organizationApiKeyId: string;
}): Promise<TeamPurge> {
  return db.transaction(async (tx) => {
    const [team] = await tx
      .select()
      .from(teams)
      .where(
        and(
          eq(teams.organizationId, input.organizationId),
          eq(teams.teamId, input.publicTeamId),
        ),
      )
      .limit(1)
      .for("update");
    if (!team) throw new Error("team_not_found");

    const [existing] = await tx
      .select()
      .from(teamPurges)
      .where(eq(teamPurges.teamId, team.id))
      .limit(1);
    const externalId = existing?.externalId ?? team.externalId;
    if (!externalId) throw new Error("team_not_provisioned");
    if (externalId !== input.externalId) throw new Error("external_id_mismatch");
    if (existing) return existing;

    const now = new Date();
    const [purge] = await tx
      .insert(teamPurges)
      .values({
        teamId: team.id,
        organizationId: team.organizationId,
        externalId,
        requestedAt: now,
        nextAttemptAt: new Date(now.getTime() + PURGE_SETTLE_MS),
      })
      .returning();
    await tx
      .update(teams)
      .set({
        name: PURGED_TEAM_NAME,
        externalId: null,
        provisioningRequestHash: null,
        status: "archived",
        updatedAt: now,
      })
      .where(eq(teams.id, team.id));
    await tx.delete(teamApiKeys).where(eq(teamApiKeys.teamId, team.id));
    await tx.delete(teamMembers).where(eq(teamMembers.teamId, team.id));
    await recordOrganizationAuditEvent(tx, {
      organizationId: team.organizationId,
      actor: { type: "organization_key", id: input.organizationApiKeyId },
      action: "team.purge_requested",
      teamId: team.id,
      metadata: { externalId },
    });
    return purge;
  });
}
