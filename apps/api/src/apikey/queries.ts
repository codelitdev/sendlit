import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import { db } from "../db/client";
import { organizationApiKeys, teamApiKeys } from "../db/schema";
import { captureError } from "../observability";
import { recordOrganizationAuditEvent } from "../organization/audit";
import logger from "../services/log";
import { isConfiguredOrganizationKey } from "./configured-keys";
import {
  displayPrefix,
  generateApiKeySecret,
  generateOrganizationApiKeySecret,
  hashApiKeySecret,
  isOrganizationApiKeySecret,
} from "./secret";

export type ApiKey = typeof teamApiKeys.$inferSelect;
export type OrganizationApiKey = typeof organizationApiKeys.$inferSelect;

export type CreatedApiKey = {
  apiKey: ApiKey;
  /** The full `sl_live_...` secret. Only available here, at creation — it
   * is stored hashed, so it can never be shown again. */
  secret: string;
};

/** A key authenticates as exactly one team (see `db/schema.ts`'s comment on
 * `apiKeys`) — a team can have several, independently named/revocable. */
export async function createApiKey(
  teamId: string,
  name: string,
  attribution: {
    createdByType: "user" | "organization_key" | "system";
    createdById?: string;
  } = { createdByType: "user" },
  executor: Pick<typeof db, "insert"> = db,
): Promise<CreatedApiKey> {
  const secret = generateApiKeySecret();
  const [apiKey] = await executor
    .insert(teamApiKeys)
    .values({
      teamId,
      name,
      keyHash: hashApiKeySecret(secret),
      keyPrefix: displayPrefix(secret),
      createdByType: attribution.createdByType,
      createdById: attribution.createdById,
    })
    .returning();
  return { apiKey, secret };
}

/** `last_used_at` is refreshed at most this often, so a busy integration does
 * not write the key row on every request. */
const LAST_USED_RESOLUTION_MS = 60_000;

/** Record that a key just authenticated a request. A failure here is reported
 * but never fails the request the key authenticated. */
async function touchLastUsed(
  table: typeof teamApiKeys | typeof organizationApiKeys,
  id: string,
  lastUsedAt: Date | null,
): Promise<void> {
  const now = new Date();
  if (lastUsedAt && now.getTime() - lastUsedAt.getTime() < LAST_USED_RESOLUTION_MS) {
    return;
  }
  const staleBefore = new Date(now.getTime() - LAST_USED_RESOLUTION_MS);
  try {
    await db
      .update(table)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(table.id, id),
          or(isNull(table.lastUsedAt), lt(table.lastUsedAt, staleBefore)),
        ),
      );
  } catch (error) {
    captureError({ error, source: "apikey.touch_last_used", severity: "warning" });
  }
}

export async function getApiKeyBySecret(secret: string): Promise<ApiKey | null> {
  const [row] = await db
    .select()
    .from(teamApiKeys)
    .where(
      and(
        eq(teamApiKeys.keyHash, hashApiKeySecret(secret)),
        isNull(teamApiKeys.revokedAt),
        or(isNull(teamApiKeys.expiresAt), gt(teamApiKeys.expiresAt, new Date())),
      ),
    )
    .limit(1);
  if (!row) return null;
  await touchLastUsed(teamApiKeys, row.id, row.lastUsedAt);
  return row;
}

/** The team's active keys. Revoked keys are kept for audit but never listed. */
export async function getApiKeysByTeamId(teamId: string): Promise<ApiKey[]> {
  return db
    .select()
    .from(teamApiKeys)
    .where(and(eq(teamApiKeys.teamId, teamId), isNull(teamApiKeys.revokedAt)));
}

export async function deleteApiKey(teamId: string, keyId: string): Promise<void> {
  await db
    .update(teamApiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(teamApiKeys.teamId, teamId), eq(teamApiKeys.teamApiKeyId, keyId)));
}

export async function createOrganizationApiKey(
  organizationId: string,
  name: string,
  scopes: string[],
  createdByUserId?: string,
  expiresAt?: Date | null,
): Promise<{ apiKey: OrganizationApiKey; secret: string }> {
  const secret = generateOrganizationApiKeySecret();
  const [apiKey] = await db
    .insert(organizationApiKeys)
    .values({
      organizationId,
      name,
      scopes,
      keyHash: hashApiKeySecret(secret),
      keyPrefix: displayPrefix(secret),
      createdByUserId,
      expiresAt,
    })
    .returning();
  return { apiKey, secret };
}

/** Register an operator-supplied organization key without ever returning or
 * logging its plaintext. Re-running bootstrap with the same secret and role
 * is a no-op; a revoked, expired, or cross-organization key fails closed
 * instead of being silently repaired. A key whose stored scopes differ also
 * fails closed, unless the caller passes `reconcileScopes` and the key carries
 * the same `name`: bootstrap owns the scopes of the keys it registers, so a
 * newer release can widen them on restart. A key created for another role, or
 * by hand, whose secret ends up in that setting still fails closed. */
export async function registerConfiguredOrganizationApiKey(
  organizationId: string,
  name: string,
  scopes: string[],
  secret: string,
  createdByUserId?: string,
  options: { reconcileScopes?: boolean } = {},
): Promise<{ apiKey: OrganizationApiKey; created: boolean }> {
  if (!isOrganizationApiKeySecret(secret)) {
    throw new Error("configured_organization_api_key_invalid");
  }

  const keyHash = hashApiKeySecret(secret);
  const expectedScopes = [...new Set(scopes)].sort();
  const validateExisting = async (
    apiKey: OrganizationApiKey,
  ): Promise<{ apiKey: OrganizationApiKey; created: false }> => {
    if (apiKey.organizationId !== organizationId) {
      throw new Error("configured_organization_api_key_org_mismatch");
    }
    if (apiKey.revokedAt) {
      throw new Error("configured_organization_api_key_revoked");
    }
    if (apiKey.expiresAt && apiKey.expiresAt <= new Date()) {
      throw new Error("configured_organization_api_key_expired");
    }
    const actualScopes = [...new Set(apiKey.scopes)].sort();
    if (JSON.stringify(actualScopes) !== JSON.stringify(expectedScopes)) {
      if (!options.reconcileScopes || apiKey.name !== name) {
        throw new Error("configured_organization_api_key_scope_mismatch");
      }
      const [updated] = await db
        .update(organizationApiKeys)
        .set({ scopes: expectedScopes })
        .where(eq(organizationApiKeys.id, apiKey.id))
        .returning();
      logger.info(
        {
          organizationId,
          keyName: apiKey.name,
          previousScopes: actualScopes,
          scopes: expectedScopes,
        },
        "Reconciled configured organization API key scopes",
      );
      return {
        apiKey: updated ?? { ...apiKey, scopes: expectedScopes },
        created: false,
      };
    }
    return { apiKey, created: false };
  };

  const [existing] = await db
    .select()
    .from(organizationApiKeys)
    .where(eq(organizationApiKeys.keyHash, keyHash))
    .limit(1);
  if (existing) return await validateExisting(existing);

  const [created] = await db
    .insert(organizationApiKeys)
    .values({
      organizationId,
      name,
      scopes: expectedScopes,
      keyHash,
      keyPrefix: displayPrefix(secret),
      createdByUserId,
    })
    .onConflictDoNothing({ target: organizationApiKeys.keyHash })
    .returning();
  if (created) return { apiKey: created, created: true };

  // Another bootstrap process may have registered this hash concurrently.
  const [raced] = await db
    .select()
    .from(organizationApiKeys)
    .where(eq(organizationApiKeys.keyHash, keyHash))
    .limit(1);
  if (!raced) {
    throw new Error("configured_organization_api_key_registration_conflict");
  }
  return await validateExisting(raced);
}

export async function getOrganizationApiKeys(
  organizationId: string,
): Promise<OrganizationApiKey[]> {
  return db
    .select()
    .from(organizationApiKeys)
    .where(eq(organizationApiKeys.organizationId, organizationId));
}

export type UpdateOrganizationApiKeyResult =
  | {
      status: "updated" | "unchanged";
      apiKey: OrganizationApiKey;
    }
  | { status: "not_found" | "expired" | "configured" | "scopes_not_allowed" };

/** Rename a live key or change its scopes; the secret stays the same. Scopes
 * are read on every request, so a change applies to the key's next one. The
 * row is locked so concurrent edits each audit the scopes they replaced. */
export async function updateOrganizationApiKey(
  organizationId: string,
  keyId: string,
  changes: { name?: string; scopes?: string[] },
  options: { mayAddScopes: boolean; actorUserId?: string },
): Promise<UpdateOrganizationApiKeyResult> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(organizationApiKeys)
      .where(
        and(
          eq(organizationApiKeys.organizationId, organizationId),
          eq(organizationApiKeys.organizationApiKeyId, keyId),
          isNull(organizationApiKeys.revokedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!current) return { status: "not_found" as const };
    if (current.expiresAt && current.expiresAt <= new Date()) {
      return { status: "expired" as const };
    }
    if (isConfiguredOrganizationKey(current)) {
      return { status: "configured" as const };
    }

    const name = changes.name ?? current.name;
    const scopes = changes.scopes ? [...new Set(changes.scopes)] : current.scopes;
    const added = scopes.filter((scope) => !current.scopes.includes(scope));
    const removed = current.scopes.filter((scope) => !scopes.includes(scope));
    if (added.length > 0 && !options.mayAddScopes) {
      return { status: "scopes_not_allowed" as const };
    }
    if (name === current.name && added.length === 0 && removed.length === 0) {
      return { status: "unchanged" as const, apiKey: current };
    }

    const [apiKey] = await tx
      .update(organizationApiKeys)
      .set({ name, scopes })
      .where(eq(organizationApiKeys.id, current.id))
      .returning();
    await recordOrganizationAuditEvent(tx, {
      organizationId,
      actor: { type: "user", id: options.actorUserId },
      action: "organization_key.updated",
      metadata: {
        keyId,
        name,
        previousName: current.name,
        scopes,
        previousScopes: current.scopes,
      },
    });
    return { status: "updated" as const, apiKey: apiKey! };
  });
}

export async function revokeOrganizationApiKey(
  organizationId: string,
  keyId: string,
): Promise<boolean> {
  const rows = await db
    .update(organizationApiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(organizationApiKeys.organizationId, organizationId),
        eq(organizationApiKeys.organizationApiKeyId, keyId),
      ),
    )
    .returning({ id: organizationApiKeys.id });
  return rows.length > 0;
}

export async function getOrganizationApiKeyBySecret(
  secret: string,
): Promise<OrganizationApiKey | null> {
  const [row] = await db
    .select()
    .from(organizationApiKeys)
    .where(
      and(
        eq(organizationApiKeys.keyHash, hashApiKeySecret(secret)),
        isNull(organizationApiKeys.revokedAt),
        or(
          isNull(organizationApiKeys.expiresAt),
          gt(organizationApiKeys.expiresAt, new Date()),
        ),
      ),
    )
    .limit(1);
  if (!row) return null;
  await touchLastUsed(organizationApiKeys, row.id, row.lastUsedAt);
  return row;
}
