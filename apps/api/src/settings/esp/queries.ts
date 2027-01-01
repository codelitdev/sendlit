import type { DomainAuthentication, EspKeyCredentials } from "@sendlit/api-contract";
import { and, asc, eq, inArray, isNotNull, ne, notInArray, sql } from "drizzle-orm";
import { db } from "../../db/client";
import {
  espConfigs,
  espConfigTeamGrants,
  espFeedbackConnections,
  mailDispatchOutbox,
  outboundMessages,
  sequences,
  sharedEspSendingControls,
  teamDeliverySettings,
  transactionalEmails,
} from "../../db/schema";
import {
  encryptManagementCredentials,
  managementCredentialsOf,
  type SesManagementCredentials,
} from "../../delivery/domain-providers";
import { cancelQueuedWorkForGrantInTransaction } from "../../delivery/queries";
import { releaseReservedQuotaForGrantInTransaction } from "../../delivery/quota";
import {
  hasTeamSendingDomains,
  releaseTeamSendingDomains,
} from "../../delivery/team-sending-domain";
import { warmupValues } from "../../mail/warmup";
import { decryptSecret, encryptSecret } from "../../utils/secret-crypto";
import {
  checkDomainAuthentication,
  type ProviderDomainRecords,
  sendingDomainOf,
} from "./domain-auth";
import { isManualSesConnection, sesDomainRecords } from "./ses-setup";
import { sesSmtpConnection } from "./ses-smtp";

export type EspConfig = typeof espConfigs.$inferSelect;
export type EspOwnerScope = "organization" | "team";
export type EspProvider =
  | "smtp"
  | "sendgrid"
  | "mailgun"
  | "postmark"
  | "ses"
  | "resend";
export type EspStatus = "draft" | "active" | "suspended" | "draining" | "retired";

export interface EspConnectionInput {
  provider: EspProvider;
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  /** `undefined` keeps the existing secret; an empty string clears it. */
  password?: string;
  fromName?: string;
  fromEmail?: string;
  /** Default Reply-To; an empty string clears it. */
  replyTo?: string;
  /** Messages per second; `null` uses the provider default. */
  maxSendRate?: number | null;
  /** Daily marketing send cap; `null` removes it. */
  dailySendLimit?: number | null;
  warmupTargetDailyVolume?: number | null;
}

export interface CreateEspConfigInput extends EspConnectionInput {
  name: string;
}

export type UpdateEspConfigInput = Partial<CreateEspConfigInput>;
export type EspConfigInput = EspConnectionInput & { name?: string };

function encryptedSecretForInput(
  password: string | undefined,
  existing?: EspConfig | null,
): string | null {
  if (password === undefined) return existing?.encryptedSecret ?? null;
  if (password === "") return null;
  return encryptSecret(JSON.stringify({ password }));
}

export async function listEspConfigs(teamId: string): Promise<EspConfig[]> {
  return db
    .select()
    .from(espConfigs)
    .where(and(eq(espConfigs.ownerScope, "team"), eq(espConfigs.teamId, teamId)))
    .orderBy(asc(espConfigs.createdAt));
}

export async function listOrganizationEspConfigs(
  organizationId: string,
): Promise<EspConfig[]> {
  return db
    .select()
    .from(espConfigs)
    .where(
      and(
        eq(espConfigs.ownerScope, "organization"),
        eq(espConfigs.organizationId, organizationId),
      ),
    )
    .orderBy(asc(espConfigs.createdAt));
}

/** Returns the explicitly selected default team-owned ESP. */
export async function getEspConfig(teamId: string): Promise<EspConfig | null> {
  const [row] = await db
    .select({ esp: espConfigs })
    .from(teamDeliverySettings)
    .innerJoin(
      espConfigs,
      eq(espConfigs.id, teamDeliverySettings.defaultTeamEspConfigId),
    )
    .where(
      and(
        eq(teamDeliverySettings.teamId, teamId),
        eq(teamDeliverySettings.defaultSource, "team"),
        eq(espConfigs.ownerScope, "team"),
        eq(espConfigs.teamId, teamId),
      ),
    )
    .limit(1);
  return row?.esp ?? null;
}

export async function getEspConfigByEspId(
  teamId: string,
  espId: string,
): Promise<EspConfig | null> {
  const [row] = await db
    .select()
    .from(espConfigs)
    .where(
      and(
        eq(espConfigs.ownerScope, "team"),
        eq(espConfigs.teamId, teamId),
        eq(espConfigs.espId, espId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getOrganizationEspConfigByEspId(
  organizationId: string,
  espId: string,
): Promise<EspConfig | null> {
  const [row] = await db
    .select()
    .from(espConfigs)
    .where(
      and(
        eq(espConfigs.ownerScope, "organization"),
        eq(espConfigs.organizationId, organizationId),
        eq(espConfigs.espId, espId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Internal lookup used only after a delivery route has already been pinned. */
export async function getEspConfigById(
  id: string,
  teamId?: string,
): Promise<EspConfig | null> {
  const [row] = await db
    .select()
    .from(espConfigs)
    .where(
      teamId
        ? and(
            eq(espConfigs.id, id),
            eq(espConfigs.ownerScope, "team"),
            eq(espConfigs.teamId, teamId),
          )
        : eq(espConfigs.id, id),
    )
    .limit(1);
  return row ?? null;
}

export async function resolveEspConfig(
  teamId: string,
  espId?: string | null,
): Promise<EspConfig | null> {
  return espId ? getEspConfigByEspId(teamId, espId) : getEspConfig(teamId);
}

/** The team or organization an ESP belongs to, by internal id. */
export type EspOwner =
  | { ownerScope: "team"; teamId: string }
  | { ownerScope: "organization"; organizationId: string };

export function getOwnedEspConfig(
  owner: EspOwner,
  espId: string,
): Promise<EspConfig | null> {
  return owner.ownerScope === "team"
    ? getEspConfigByEspId(owner.teamId, espId)
    : getOrganizationEspConfigByEspId(owner.organizationId, espId);
}

function ownedBy(owner: EspOwner, espId: string) {
  return and(
    eq(espConfigs.ownerScope, owner.ownerScope),
    owner.ownerScope === "team"
      ? eq(espConfigs.teamId, owner.teamId)
      : eq(espConfigs.organizationId, owner.organizationId),
    eq(espConfigs.espId, espId),
  );
}

/** The columns an API key sets: the SMTP connection derived from it, and the
 * key itself, kept apart so that sending never reads it. */
function keyConnectionValues(credentials: EspKeyCredentials) {
  const { provider, ...key } = credentials;
  const { password, ...connection } = sesSmtpConnection(key);
  return {
    provider,
    connectionType: "api_key",
    ...connection,
    encryptedSecret: encryptedSecretForInput(password),
    encryptedManagementSecret: encryptManagementCredentials(key),
  };
}

/** Values that make an ESP a draft again, to be tested before it sends. */
function untestedValues(existing: EspConfig) {
  return {
    secretVersion: existing.secretVersion + 1,
    lastTestedAt: null,
    lastTestStatus: null,
    lastTestError: null,
    status: "draft",
  };
}

export async function insertKeyEspConfig(
  owner: EspOwner,
  input: { name: string; fromName?: string; fromEmail: string; replyTo?: string },
  credentials: EspKeyCredentials,
): Promise<EspConfig> {
  const [row] = await db
    .insert(espConfigs)
    .values({
      ...owner,
      ...keyConnectionValues(credentials),
      name: input.name,
      fromName: input.fromName || null,
      fromEmail: input.fromEmail,
      replyTo: input.replyTo || null,
    })
    .returning();
  return row;
}

/** Null when the owner has no such ESP. Throws `invalid_lifecycle_transition`
 * for a retired one. */
export async function replaceOwnedEspKey(
  owner: EspOwner,
  espId: string,
  credentials: EspKeyCredentials,
): Promise<EspConfig | null> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(espConfigs)
      .where(ownedBy(owner, espId))
      .limit(1)
      .for("update");
    if (!existing) return null;
    if (existing.status === "retired") {
      throw new Error("invalid_lifecycle_transition");
    }
    const [updated] = await tx
      .update(espConfigs)
      .set({
        ...keyConnectionValues(credentials),
        ...untestedValues(existing),
        updatedAt: new Date(),
      })
      .where(eq(espConfigs.id, existing.id))
      .returning();
    if (existing.provider !== credentials.provider) {
      await retireFeedbackConnection(tx, existing.id);
    } else {
      await forgetSesConfigurationSet(tx, existing.id);
    }
    return updated;
  });
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The set may not exist for another key's account or region, and SES refuses
 * mail that names a missing one. Setup saves it again. Until an event arrives
 * the new way, bounces aren't known to work, so it isn't `healthy` either. */
async function forgetSesConfigurationSet(tx: Transaction, espConfigId: string) {
  await tx
    .update(espFeedbackConnections)
    .set({ sesConfigurationSet: null, status: "pending", updatedAt: new Date() })
    .where(
      and(
        eq(espFeedbackConnections.espConfigId, espConfigId),
        isNotNull(espFeedbackConnections.sesConfigurationSet),
        notInArray(espFeedbackConnections.status, ["retiring", "disabled"]),
      ),
    );
}

/** Without the key, mail no longer names the configuration set, so nothing
 * reports to the topic SendLit made. One set up by hand carries on. */
async function retireOwnSesConnection(tx: Transaction, espConfigId: string) {
  const [connection] = await tx
    .select()
    .from(espFeedbackConnections)
    .where(
      and(
        eq(espFeedbackConnections.espConfigId, espConfigId),
        notInArray(espFeedbackConnections.status, ["retiring", "disabled"]),
      ),
    )
    .limit(1);
  if (connection && !isManualSesConnection(connection)) {
    await retireFeedbackConnection(tx, espConfigId);
  }
}

async function retireFeedbackConnection(tx: Transaction, espConfigId: string) {
  await tx
    .update(espFeedbackConnections)
    .set({ status: "retiring", updatedAt: new Date() })
    .where(
      and(
        eq(espFeedbackConnections.espConfigId, espConfigId),
        ne(espFeedbackConnections.status, "retiring"),
        ne(espFeedbackConnections.status, "disabled"),
      ),
    );
}

async function createOwnedEspConfig(
  owner: EspOwner,
  input: CreateEspConfigInput,
): Promise<EspConfig> {
  const [row] = await db
    .insert(espConfigs)
    .values({
      ...owner,
      name: input.name,
      provider: input.provider,
      host: input.host,
      port: input.port,
      secure: input.secure,
      username: input.username || null,
      encryptedSecret: encryptedSecretForInput(input.password),
      fromName: input.fromName || null,
      fromEmail: input.fromEmail || null,
      replyTo: input.replyTo || null,
      maxSendRate: input.maxSendRate ?? null,
      dailySendLimit: input.dailySendLimit ?? null,
      ...warmupValues(input.warmupTargetDailyVolume, null),
    })
    .returning();
  return row;
}

export function createEspConfig(
  teamId: string,
  input: CreateEspConfigInput,
): Promise<EspConfig> {
  return createOwnedEspConfig({ ownerScope: "team", teamId }, input);
}

export function createOrganizationEspConfig(
  organizationId: string,
  input: CreateEspConfigInput,
): Promise<EspConfig> {
  return createOwnedEspConfig({ ownerScope: "organization", organizationId }, input);
}

function transportChanged(existing: EspConfig, input: UpdateEspConfigInput): boolean {
  return (
    (input.provider !== undefined && input.provider !== existing.provider) ||
    (input.host !== undefined && input.host !== existing.host) ||
    (input.port !== undefined && input.port !== existing.port) ||
    (input.secure !== undefined && input.secure !== existing.secure) ||
    (input.username !== undefined && (input.username || null) !== existing.username) ||
    input.password !== undefined ||
    (input.fromEmail !== undefined && (input.fromEmail || null) !== existing.fromEmail)
  );
}

/** Whether the update would hand the saved password to a different server, or
 * to the same one over a different transport. The caller may not know that
 * password, so it has to be entered again. */
function redirectsSavedPassword(
  existing: EspConfig,
  input: UpdateEspConfigInput,
): boolean {
  return (
    existing.encryptedSecret !== null &&
    input.password === undefined &&
    ((input.host !== undefined && input.host !== existing.host) ||
      (input.port !== undefined && input.port !== existing.port) ||
      (input.secure !== undefined && input.secure !== existing.secure))
  );
}

/** Whether the update takes an API-key ESP off its key. SendLit runs that
 * connection, so it can only be replaced as a whole: throws
 * `esp_managed_by_key` when some of the SMTP settings are missing. */
function switchesToSmtp(existing: EspConfig, input: UpdateEspConfigInput): boolean {
  if (existing.connectionType !== "api_key") return false;
  const changes =
    (input.provider !== undefined && input.provider !== existing.provider) ||
    (input.host !== undefined && input.host !== existing.host) ||
    (input.port !== undefined && input.port !== existing.port) ||
    (input.secure !== undefined && input.secure !== existing.secure) ||
    (input.username !== undefined && input.username !== existing.username) ||
    input.password !== undefined;
  if (!changes) return false;
  if (
    input.host === undefined ||
    input.port === undefined ||
    input.secure === undefined ||
    !input.username ||
    !input.password
  ) {
    throw new Error("esp_managed_by_key");
  }
  return true;
}

/** Throws `invalid_lifecycle_transition` for a retired ESP,
 * `esp_password_required` when the SMTP server changes without a password,
 * `esp_managed_by_key` (see `switchesToSmtp`) and
 * `esp_management_credentials_in_use` when that would remove a key teams' own
 * domains still need. */
async function updateOwnedEspConfig(
  owner: EspOwner,
  espId: string,
  input: UpdateEspConfigInput,
): Promise<EspConfig | null> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(espConfigs)
      .where(ownedBy(owner, espId))
      .limit(1)
      .for("update");
    if (!existing) return null;
    if (existing.status === "retired") {
      throw new Error("invalid_lifecycle_transition");
    }
    const leavesKey = switchesToSmtp(existing, input);
    if (leavesKey && (await hasTeamSendingDomains(existing.id, tx))) {
      throw new Error("esp_management_credentials_in_use");
    }
    if (redirectsSavedPassword(existing, input)) {
      throw new Error("esp_password_required");
    }

    const invalidatesTest = transportChanged(existing, input);
    const values: Partial<typeof espConfigs.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.name !== undefined) values.name = input.name;
    if (input.provider !== undefined) values.provider = input.provider;
    if (input.host !== undefined) values.host = input.host;
    if (input.port !== undefined) values.port = input.port;
    if (input.secure !== undefined) values.secure = input.secure;
    if (input.username !== undefined) values.username = input.username || null;
    if (input.password !== undefined)
      values.encryptedSecret = encryptedSecretForInput(input.password, existing);
    if (input.fromName !== undefined) values.fromName = input.fromName || null;
    if (input.fromEmail !== undefined) values.fromEmail = input.fromEmail || null;
    if (input.replyTo !== undefined) values.replyTo = input.replyTo || null;
    if (input.maxSendRate !== undefined) values.maxSendRate = input.maxSendRate;
    if (input.dailySendLimit !== undefined)
      values.dailySendLimit = input.dailySendLimit;
    Object.assign(values, warmupValues(input.warmupTargetDailyVolume, existing));
    if (invalidatesTest) Object.assign(values, untestedValues(existing));
    if (leavesKey) {
      values.connectionType = "smtp";
      values.encryptedManagementSecret = null;
    }

    const [updated] = await tx
      .update(espConfigs)
      .set(values)
      .where(eq(espConfigs.id, existing.id))
      .returning();

    if (input.provider !== undefined && input.provider !== existing.provider) {
      await retireFeedbackConnection(tx, existing.id);
    } else if (leavesKey) {
      await retireOwnSesConnection(tx, existing.id);
    }
    return updated;
  });
}

export function updateEspConfig(
  teamId: string,
  espId: string,
  input: UpdateEspConfigInput,
): Promise<EspConfig | null> {
  return updateOwnedEspConfig({ ownerScope: "team", teamId }, espId, input);
}

export function updateOrganizationEspConfig(
  organizationId: string,
  espId: string,
  input: UpdateEspConfigInput,
): Promise<EspConfig | null> {
  return updateOwnedEspConfig(
    { ownerScope: "organization", organizationId },
    espId,
    input,
  );
}

/** Legacy singleton adapter; a newly created row is explicitly selected. */
export async function upsertEspConfig(
  teamId: string,
  input: EspConfigInput,
): Promise<EspConfig> {
  const existing = await getEspConfig(teamId);
  if (existing) {
    return (await updateEspConfig(teamId, existing.espId, input))!;
  }
  const created = await createEspConfig(teamId, {
    ...input,
    name: input.name || "Default ESP",
  });
  await db
    .update(teamDeliverySettings)
    .set({
      defaultSource: "team",
      defaultTeamEspConfigId: created.id,
      updatedAt: new Date(),
    })
    .where(eq(teamDeliverySettings.teamId, teamId));
  return created;
}

async function deleteOwnedEspConfig(config: EspConfig): Promise<boolean> {
  // Organization ESPs keep their stricter rule: only a never-activated
  // draft is deleted. Anything that has been live is retired instead.
  if (
    config.ownerScope === "organization" &&
    (config.status !== "draft" || config.activatedAt)
  ) {
    throw new Error("esp_retire_instead");
  }
  return db.transaction(async (tx) => {
    // A live team default can't vanish from under the team's sends. A
    // retired one no longer sends, so deleting it just clears the pointer.
    if (config.ownerScope === "team" && config.teamId && config.status !== "retired") {
      const [defaultFor] = await tx
        .select({ teamId: teamDeliverySettings.teamId })
        .from(teamDeliverySettings)
        .where(
          and(
            eq(teamDeliverySettings.teamId, config.teamId),
            eq(teamDeliverySettings.defaultTeamEspConfigId, config.id),
          ),
        )
        .limit(1);
      if (defaultFor) throw new Error("esp_is_default");
    }
    const [activeSequence] = await tx
      .select({ id: sequences.id })
      .from(sequences)
      .where(
        and(
          eq(sequences.outboxId, config.id),
          notInArray(sequences.status, ["draft", "paused", "completed"]),
        ),
      )
      .limit(1);
    const [queuedTransactional] = await tx
      .select({ id: transactionalEmails.id })
      .from(transactionalEmails)
      .where(
        and(
          eq(transactionalEmails.outboxId, config.id),
          eq(transactionalEmails.status, "queued"),
        ),
      )
      .limit(1);
    const [queuedOutbound] = await tx
      .select({ id: outboundMessages.id })
      .from(outboundMessages)
      .where(
        and(
          eq(outboundMessages.espConfigId, config.id),
          eq(outboundMessages.deliveryStatus, "queued"),
        ),
      )
      .limit(1);
    if (activeSequence || queuedTransactional || queuedOutbound) {
      throw new Error("delivery_source_in_use");
    }
    // Grants carry usage history, feedback connections own delivery events
    // (which cascade), and transactional email must keep its source. None
    // of these may be lost, so such an ESP is retired, not deleted.
    const [grant] = await tx
      .select({ id: espConfigTeamGrants.id })
      .from(espConfigTeamGrants)
      .where(eq(espConfigTeamGrants.espConfigId, config.id))
      .limit(1);
    const [feedback] = await tx
      .select({ id: espFeedbackConnections.id })
      .from(espFeedbackConnections)
      .where(eq(espFeedbackConnections.espConfigId, config.id))
      .limit(1);
    const [transactional] = await tx
      .select({ id: transactionalEmails.id })
      .from(transactionalEmails)
      .where(eq(transactionalEmails.outboxId, config.id))
      .limit(1);
    // A draft that was never live has only test events. Setup makes its
    // connection up front, and a draft can't be retired instead.
    const neverLive = config.status === "draft" && !config.activatedAt;
    const [sent] =
      feedback && neverLive
        ? await tx
            .select({ id: outboundMessages.id })
            .from(outboundMessages)
            .where(eq(outboundMessages.espConfigId, config.id))
            .limit(1)
        : [];
    if (grant || (feedback && (!neverLive || sent)) || transactional) {
      throw new Error("esp_has_delivery_history");
    }
    if (feedback) {
      await tx
        .delete(espFeedbackConnections)
        .where(eq(espFeedbackConnections.espConfigId, config.id));
    }

    // Draft and paused sequences resolve a fresh source when started or
    // resumed, and completed sequences no longer send. Remove their old
    // pin so the ESP can be deleted without a dangling foreign-key
    // reference.
    await tx
      .update(sequences)
      .set({
        deliverySourceIntent: null,
        deliverySourceType: null,
        outboxId: null,
        espGrantId: null,
        report: sql`coalesce(${sequences.report}, '{}'::jsonb) || '{"deliverySourceDeleted": true}'::jsonb`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(sequences.outboxId, config.id),
          inArray(sequences.status, ["draft", "paused", "completed"]),
        ),
      );

    // Keep terminal delivery history (including its provider snapshot),
    // but release its obsolete foreign-key pin. Queued rows were rejected
    // above and can never be detached.
    await tx
      .update(outboundMessages)
      .set({
        espConfigId: null,
        espGrantId: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(outboundMessages.espConfigId, config.id),
          ne(outboundMessages.deliveryStatus, "queued"),
        ),
      );

    if (config.ownerScope === "team" && config.teamId) {
      const [replacement] = await tx
        .select({ id: espConfigs.id })
        .from(espConfigs)
        .where(
          and(
            eq(espConfigs.ownerScope, "team"),
            eq(espConfigs.teamId, config.teamId),
            eq(espConfigs.status, "active"),
            ne(espConfigs.id, config.id),
          ),
        )
        .orderBy(asc(espConfigs.createdAt))
        .limit(1);

      await tx
        .update(teamDeliverySettings)
        .set({
          defaultSource: replacement ? "team" : null,
          defaultTeamEspConfigId: replacement?.id ?? null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(teamDeliverySettings.teamId, config.teamId),
            eq(teamDeliverySettings.defaultTeamEspConfigId, config.id),
          ),
        );
    }
    await tx
      .delete(sharedEspSendingControls)
      .where(eq(sharedEspSendingControls.espConfigId, config.id));
    const deleted = await tx
      .delete(espConfigs)
      .where(eq(espConfigs.id, config.id))
      .returning({ id: espConfigs.id });
    return deleted.length > 0;
  });
}

export async function deleteEspConfig(
  teamId: string,
  espId?: string,
): Promise<boolean> {
  const config = espId
    ? await getEspConfigByEspId(teamId, espId)
    : await getEspConfig(teamId);
  if (!config) return false;
  return deleteOwnedEspConfig(config);
}

export async function deleteOrganizationEspConfig(
  organizationId: string,
  espId: string,
): Promise<boolean> {
  const config = await getOrganizationEspConfigByEspId(organizationId, espId);
  if (!config) return false;
  return deleteOwnedEspConfig(config);
}

export interface DecryptedEspCredentials {
  provider: string;
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  password?: string;
  fromName?: string | null;
  fromEmail?: string | null;
  secretVersion: number;
  /** Refuse to log in over a connection that isn't encrypted. */
  requireTLS: boolean;
}

export function decryptEspCredentials(config: EspConfig): DecryptedEspCredentials {
  let password: string | undefined;
  if (config.encryptedSecret) {
    try {
      password = JSON.parse(decryptSecret(config.encryptedSecret)).password;
    } catch {
      password = undefined;
    }
  }
  return {
    provider: config.provider,
    host: config.host,
    port: config.port,
    secure: config.secure,
    username: config.username ?? undefined,
    password,
    fromName: config.fromName,
    fromEmail: config.fromEmail,
    secretVersion: config.secretVersion,
    requireTLS: config.connectionType === "api_key",
  };
}

export async function getDecryptedEspCredentials(
  teamId: string,
): Promise<DecryptedEspCredentials | null> {
  const config = await getEspConfig(teamId);
  return config ? decryptEspCredentials(config) : null;
}

export async function getDecryptedEspCredentialsById(
  teamId: string,
  id: string,
): Promise<DecryptedEspCredentials | null> {
  const config = await getEspConfigById(id);
  if (!config) return null;
  if (config.ownerScope === "team" && config.teamId !== teamId) return null;
  if (config.ownerScope === "organization") {
    const [grant] = await db
      .select({ id: espConfigTeamGrants.id })
      .from(espConfigTeamGrants)
      .where(
        and(
          eq(espConfigTeamGrants.teamId, teamId),
          eq(espConfigTeamGrants.espConfigId, config.id),
          inArray(espConfigTeamGrants.status, ["active", "draining"]),
        ),
      )
      .limit(1);
    if (!grant) return null;
  }
  return decryptEspCredentials(config);
}

export async function recordEspTestResult(
  ownerId: string,
  status: "success" | "failed",
  error?: string,
  espId?: string,
  ownerScope: EspOwnerScope = "team",
): Promise<void> {
  const config =
    ownerScope === "organization"
      ? espId
        ? await getOrganizationEspConfigByEspId(ownerId, espId)
        : null
      : espId
        ? await getEspConfigByEspId(ownerId, espId)
        : await getEspConfig(ownerId);
  if (!config) return;
  await db
    .update(espConfigs)
    .set({
      lastTestedAt: new Date(),
      lastTestStatus: status,
      lastTestError: error ?? null,
      updatedAt: new Date(),
    })
    .where(eq(espConfigs.id, config.id));
}

export async function transitionEspConfig(
  config: EspConfig,
  action: "activate" | "suspend" | "resume" | "retire",
  options?: { drainUntil?: Date; cancel?: boolean },
): Promise<EspConfig> {
  const now = new Date();
  const values: Partial<typeof espConfigs.$inferInsert> = {
    updatedAt: now,
  };
  if (action === "activate") {
    if (
      config.status !== "draft" ||
      config.lastTestStatus !== "success" ||
      !config.fromEmail
    ) {
      throw new Error("esp_verification_required");
    }
    values.status = "active";
    values.activatedAt = now;
  } else if (action === "suspend") {
    if (config.status !== "active") throw new Error("invalid_lifecycle_transition");
    values.status = "suspended";
  } else if (action === "resume") {
    if (config.status !== "suspended") throw new Error("invalid_lifecycle_transition");
    values.status = "active";
  } else {
    // An ESP that was once live and went back to draft (a credential
    // change does that) may still carry history, so it can be retired too.
    // A never-activated draft is deleted instead.
    const retirable =
      ["active", "suspended", "draining"].includes(config.status) ||
      (config.status === "draft" && config.activatedAt !== null);
    if (!retirable) {
      throw new Error("invalid_lifecycle_transition");
    }
    if (options?.cancel) {
      values.status = "retired";
      values.retiredAt = now;
      values.drainUntil = null;
      // Retirement is final, so nothing sends with the password again.
      values.encryptedSecret = null;
      // An organization's API key goes last, below: its teams' domains are
      // released with it.
      if (config.ownerScope === "team") values.encryptedManagementSecret = null;
    } else {
      values.status = "draining";
      values.drainUntil =
        options?.drainUntil ?? new Date(Date.now() + 24 * 60 * 60 * 1000);
    }
  }
  const retired = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(espConfigs)
      .set(values)
      .where(and(eq(espConfigs.id, config.id), ne(espConfigs.status, "retired")))
      .returning();
    if (!updated) throw new Error("invalid_lifecycle_transition");

    // A forced retirement is terminal. Revoke organization grants and
    // atomically cancel only their unaccepted queued work.
    if (action === "retire" && options?.cancel) {
      const grants = await tx
        .select({
          id: espConfigTeamGrants.id,
          teamId: espConfigTeamGrants.teamId,
        })
        .from(espConfigTeamGrants)
        .where(
          and(
            eq(espConfigTeamGrants.espConfigId, updated.id),
            ne(espConfigTeamGrants.status, "revoked"),
          ),
        )
        .for("update");
      for (const grant of grants) {
        await tx
          .update(espConfigTeamGrants)
          .set({
            status: "revoked",
            drainUntil: null,
            updatedAt: now,
          })
          .where(eq(espConfigTeamGrants.id, grant.id));
        await cancelQueuedWorkForGrantInTransaction(
          tx,
          grant.id,
          "delivery_source_retired",
        );
        await releaseReservedQuotaForGrantInTransaction(
          tx,
          grant.id,
          "delivery_source_retired",
        );
        await tx
          .update(teamDeliverySettings)
          .set({ defaultSource: null, updatedAt: now })
          .where(
            and(
              eq(teamDeliverySettings.teamId, grant.teamId),
              eq(teamDeliverySettings.defaultSource, "organization"),
            ),
          );
      }

      // Team-owned sources have no organization quota, but their queued
      // deliveries must still be made terminal before the worker sees a
      // retired credential.
      const queued = await tx
        .select({
          id: outboundMessages.id,
          transactionalEmailId: outboundMessages.transactionalEmailId,
        })
        .from(outboundMessages)
        .where(
          and(
            eq(outboundMessages.espConfigId, updated.id),
            eq(outboundMessages.deliveryStatus, "queued"),
          ),
        )
        .for("update");
      if (queued.length) {
        const outboundIds = queued.map((row) => row.id);
        const transactionalIds = queued
          .map((row) => row.transactionalEmailId)
          .filter((id): id is string => Boolean(id));
        await tx
          .update(outboundMessages)
          .set({ deliveryStatus: "cancelled", updatedAt: now })
          .where(inArray(outboundMessages.id, outboundIds));
        if (transactionalIds.length) {
          await tx
            .update(transactionalEmails)
            .set({
              status: "cancelled",
              error: "delivery_source_retired",
              updatedAt: now,
            })
            .where(
              and(
                inArray(transactionalEmails.id, transactionalIds),
                eq(transactionalEmails.status, "queued"),
              ),
            );
        }
        await tx
          .update(mailDispatchOutbox)
          .set({
            state: "cancelled",
            lastError: "delivery_source_retired",
            updatedAt: now,
          })
          .where(inArray(mailDispatchOutbox.outboundMessageId, outboundIds));
      }
    }
    return updated;
  });
  if (action === "retire" && options?.cancel && retired.ownerScope === "organization") {
    // Teams' own domains registered through this mailbox go with it, then
    // the provider API key that could manage them.
    await releaseTeamSendingDomains({ espConfigId: retired.id });
    await db
      .update(espConfigs)
      .set({ encryptedManagementSecret: null, updatedAt: new Date() })
      .where(eq(espConfigs.id, retired.id));
    retired.encryptedManagementSecret = null;
  }
  return retired;
}

/** The DNS records the provider asks for, when SendLit holds an API key to
 * look them up with. Null when it can't be asked: the check still works,
 * without the account's own values. */
async function recordsFromProvider(
  config: Pick<EspConfig, "fromEmail"> &
    Partial<Pick<EspConfig, "connectionType" | "encryptedManagementSecret">>,
): Promise<ProviderDomainRecords | null> {
  const domain = sendingDomainOf(config.fromEmail);
  if (config.connectionType !== "api_key" || !config.encryptedManagementSecret) {
    return null;
  }
  if (!domain) return null;
  let credentials: SesManagementCredentials;
  try {
    credentials = managementCredentialsOf(config.encryptedManagementSecret);
  } catch {
    return null;
  }
  return sesDomainRecords(credentials, domain);
}

/**
 * The domain check as the dashboard, REST API and MCP run it: without a
 * selector it uses the one this ESP last confirmed, and a selector that
 * passes is saved so later checks (and reloads) keep finding the key.
 */
export async function checkAndRememberDomainAuthentication(
  config: Pick<EspConfig, "id" | "provider" | "host" | "fromEmail" | "dkimSelector"> &
    Partial<Pick<EspConfig, "connectionType" | "encryptedManagementSecret">>,
  dkimSelector?: string,
  /** DNS lookups to use instead of live ones (tests). */
  lookups: Omit<Parameters<typeof checkDomainAuthentication>[1], "dkimSelector"> = {},
): Promise<DomainAuthentication | null> {
  const selector = dkimSelector?.trim() || config.dkimSelector || undefined;
  const result = await checkDomainAuthentication(config, {
    fromProvider: await recordsFromProvider(config),
    ...lookups,
    dkimSelector: selector,
  });
  if (
    result?.dkim.status === "pass" &&
    selector &&
    result.dkim.selector === selector &&
    selector !== config.dkimSelector
  ) {
    await db
      .update(espConfigs)
      .set({ dkimSelector: selector })
      .where(eq(espConfigs.id, config.id));
  }
  return result;
}
