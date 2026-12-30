import { contract } from "@sendlit/api-contract";
import { createExpressEndpoints, initServer } from "@ts-rest/express";
import { Router } from "express";
import { isConfiguredOrganizationKey } from "../apikey/configured-keys";
import {
  createOrganizationApiKey,
  getOrganizationApiKeys,
  revokeOrganizationApiKey,
  updateOrganizationApiKey,
} from "../apikey/queries";
import { requireAuth } from "../auth/middleware";
import {
  createSendingDomain,
  listSendingDomains,
  revokeSendingDomain,
  serializeSendingDomain,
  verifySendingDomain,
} from "../billing/domains";
import { assertCapability, getOrganizationEntitlements } from "../billing/entitlements";
import { planGateHttp } from "../billing/errors";
import { requireBillingAction } from "../billing/security";
import { feedbackCapableProviders } from "../config/constants";
import { db } from "../db/client";
import {
  getEspGrantView,
  getOrganizationDeliveryPolicyView,
  transitionEspGrant,
  updateOrganizationDeliveryPolicy,
  upsertEspGrant,
} from "../delivery/queries";
import { getOrganizationQuotaUsage, serializeQuotaWindow } from "../delivery/quota";
import {
  refreshTeamSendingDomain,
  removeEspManagementCredentials,
  removeTeamSendingDomain,
  setEspManagementCredentials,
  setTeamSendingDomain,
  teamDomainErrorHttp,
  teamDomainStatus,
  teamDomainUsable,
} from "../delivery/team-sending-domain";
import {
  disableOrganizationFeedbackConnection,
  feedbackConnectionReadinessError,
  getActiveFeedbackConnectionForEspConfig,
  getFeedbackConnectionForOrganizationEsp,
  recordFeedbackConnectionVerified,
  upsertOrganizationFeedbackConnection,
} from "../delivery-feedback/feedback-connection-queries";
import {
  feedbackConnectionInputError,
  toPublicFeedbackConnection,
} from "../delivery-feedback/feedback-connection-shape";
import { warmupState } from "../mail/warmup";
import { captureEvent } from "../observability";
import { isEspDeleteBlocker } from "../settings/esp/delete-blockers";
import {
  canActivateForOrganization,
  requiresFeedbackForOrganization,
} from "../settings/esp/provider-capabilities";
import {
  createOrganizationEspConfig,
  deleteOrganizationEspConfig,
  type EspConfig,
  type EspProvider,
  getOrganizationEspConfigByEspId,
  listOrganizationEspConfigs,
  transitionEspConfig,
  updateOrganizationEspConfig,
} from "../settings/esp/queries";
import { testEspConfig } from "../settings/esp/test";
import {
  archiveTeam,
  createTeam,
  ensureTeamMembership,
  getTeamByTeamId,
  listMemberTeamIdsForUser,
  listTeamsForOrganization,
  renameTeam,
} from "../team/queries";
import { listOrganizationAuditEvents, recordOrganizationAuditEvent } from "./audit";
import { deleteOrganization } from "./delete";
import {
  getOrganizationMailActivity,
  type MailActivityRangeDays,
} from "./mail-activity";
import {
  abandonPendingOrganization,
  addOrganizationMemberByEmail,
  createOrganization,
  getOrganizationByPublicId,
  getOrganizationMembership,
  listOrganizationMembers,
  listOrganizationsForUser,
  type Organization,
  type OrganizationMember,
  removeOrganizationMember,
  serializeOrganization,
  updateOrganizationMemberRole,
  updateOrganizationName,
  userOwnsFreeOrganization,
} from "./queries";

const router = Router();
router.use("/organizations", requireAuth);
const s = initServer();

/** The response for an expected error, from its message to a status, or null. */
function errorHttp<S extends number>(
  error: unknown,
  statuses: Record<string, S>,
): { status: S; body: { error: string } } | null {
  const message = (error as Error | undefined)?.message;
  return message !== undefined && Object.hasOwn(statuses, message)
    ? { status: statuses[message], body: { error: message } }
    : null;
}

function serializeMember(
  member: Awaited<ReturnType<typeof listOrganizationMembers>>[number],
) {
  return {
    ...member,
    role: member.role as "owner" | "admin" | "member",
    createdAt: member.createdAt.toISOString(),
    updatedAt: member.updatedAt.toISOString(),
  };
}

function isHuman(req: any): boolean {
  return req.authKind === "session" || req.authKind === "oauth";
}

function actorOf(req: any): { type: "user" | "organization_key"; id: string } {
  return req.authKind === "organization_key"
    ? { type: "organization_key", id: req.organizationApiKeyId }
    : { type: "user", id: req.userId };
}

/** Records the minimal Phase 1 security activity log without ever copying
 * secrets, credential data, or internal IDs into metadata. */
async function auditOrganizationMutation(
  req: any,
  organizationId: string,
  action: string,
  refs: {
    teamId?: string;
    espConfigId?: string;
    espGrantId?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<void> {
  await recordOrganizationAuditEvent(db, {
    organizationId,
    actor: actorOf(req),
    action,
    ...refs,
  });
}

async function resolveAuthorization(
  req: any,
  publicOrganizationId: string,
): Promise<{
  organization: Organization;
  membership: OrganizationMember | null;
  keyScopes: string[] | null;
} | null> {
  const organization = await getOrganizationByPublicId(publicOrganizationId);
  // A deleted (closed) organization is gone for every caller.
  if (!organization || organization.status === "closed") return null;
  if (req.authKind === "organization_key") {
    if (req.organizationId !== organization.id) return null;
    return {
      organization,
      membership: null,
      keyScopes: req.organizationScopes,
    };
  }
  if (!isHuman(req) || !req.userId) return null;
  const membership = await getOrganizationMembership(organization.id, req.userId);
  if (!membership) return null;
  return { organization, membership, keyScopes: null };
}

function hasRole(
  authorization: NonNullable<Awaited<ReturnType<typeof resolveAuthorization>>>,
  roles: Array<"owner" | "admin" | "member">,
): boolean {
  return Boolean(
    authorization.membership &&
      roles.includes(authorization.membership.role as "owner" | "admin" | "member"),
  );
}

function serializeOrganizationKey(
  key: Awaited<ReturnType<typeof getOrganizationApiKeys>>[number],
) {
  return {
    keyId: key.organizationApiKeyId,
    name: key.name,
    keyPrefix: key.keyPrefix,
    scopes: key.scopes as Array<
      | "organization:read"
      | "delivery:read"
      | "delivery:manage"
      | "teams:provision"
      | "teams:read"
      | "teams:manage"
      | "teams:purge"
      | "teams:keys"
      | "esps:read"
      | "esps:manage"
      | "grants:manage"
      | "usage:read"
    >,
    expiresAt: key.expiresAt?.toISOString() ?? null,
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    createdAt: key.createdAt.toISOString(),
    managedByConfiguration: isConfiguredOrganizationKey(key),
  };
}

/** Organization-authorized view. Never reused for team/grant projections. */
function serializeOrganizationEsp(config: EspConfig) {
  return {
    espId: config.espId,
    name: config.name,
    provider: config.provider,
    host: config.host,
    port: config.port,
    secure: config.secure,
    username: config.username,
    hasPassword: Boolean(config.encryptedSecret),
    hasManagementCredentials: Boolean(config.encryptedManagementSecret),
    fromName: config.fromName,
    fromEmail: config.fromEmail,
    replyTo: config.replyTo,
    maxSendRate: config.maxSendRate,
    dailySendLimit: config.dailySendLimit,
    warmup: warmupState(config),
    status: config.status as "draft" | "active" | "suspended" | "draining" | "retired",
    secretVersion: config.secretVersion,
    lastTestedAt: config.lastTestedAt?.toISOString() ?? null,
    lastTestStatus: config.lastTestStatus as "success" | "failed" | null,
    lastTestError: config.lastTestError,
    activatedAt: config.activatedAt?.toISOString() ?? null,
    drainUntil: config.drainUntil?.toISOString() ?? null,
    retiredAt: config.retiredAt?.toISOString() ?? null,
    updatedAt: config.updatedAt.toISOString(),
  };
}

/** Owners and admins, or an organization key with `grants:manage`, acting
 * on one team's grant or sending domain. */
async function teamGrantAccess(
  req: any,
  params: { organizationId: string; teamId: string },
): Promise<
  | {
      authorization: NonNullable<Awaited<ReturnType<typeof resolveAuthorization>>>;
      team: NonNullable<Awaited<ReturnType<typeof getTeamByTeamId>>>;
    }
  | { status: 403 | 404; body: { error: string } }
> {
  const authorization = await resolveAuthorization(req, params.organizationId);
  if (!authorization) {
    return { status: 404, body: { error: "organization_not_found" } };
  }
  const allowed =
    hasRole(authorization, ["owner", "admin"]) ||
    Boolean(authorization.keyScopes?.includes("grants:manage"));
  if (!allowed) {
    return { status: 403, body: { error: "organization_permission_required" } };
  }
  const team = await getTeamByTeamId(params.teamId);
  if (!team || team.organizationId !== authorization.organization.id) {
    return { status: 404, body: { error: "team_not_found" } };
  }
  return { authorization, team };
}

function mayReadOrganizationEsp(
  authorization: NonNullable<Awaited<ReturnType<typeof resolveAuthorization>>>,
): boolean {
  return (
    hasRole(authorization, ["owner", "admin"]) ||
    Boolean(authorization.keyScopes?.includes("esps:read")) ||
    Boolean(authorization.keyScopes?.includes("esps:manage"))
  );
}

function mayManageOrganizationEsp(
  authorization: NonNullable<Awaited<ReturnType<typeof resolveAuthorization>>>,
): boolean {
  return (
    hasRole(authorization, ["owner", "admin"]) ||
    Boolean(authorization.keyScopes?.includes("esps:manage"))
  );
}

async function sharedMailboxGate(organizationId: string) {
  try {
    assertCapability(
      await getOrganizationEntitlements(organizationId),
      "shared_organization_mailbox",
    );
    return null;
  } catch (error) {
    const gated = planGateHttp(error);
    if (gated) return gated as any;
    throw error;
  }
}

function serializeDeliveryPolicy(
  view: NonNullable<Awaited<ReturnType<typeof getOrganizationDeliveryPolicyView>>>,
) {
  return {
    defaultEspId: view.defaultEspId,
    autoGrantDefaultEsp: view.policy.autoGrantDefaultEsp,
    defaultDailyLimit: view.policy.defaultDailyLimit,
    defaultMonthlyLimit: view.policy.defaultMonthlyLimit,
    aggregateDailyLimit: view.policy.aggregateDailyLimit,
    aggregateMonthlyLimit: view.policy.aggregateMonthlyLimit,
    teamEspEnabledByDefault: view.policy.teamEspEnabledByDefault,
    teamCanChangeDefault: view.policy.teamCanChangeDefault,
    requireTeamSendingDomain: view.policy.requireTeamSendingDomain as
      | "off"
      | "marketing"
      | "all",
    sharedDomainMonthlyLimit: view.policy.sharedDomainMonthlyLimit,
    updatedAt: view.policy.updatedAt.toISOString(),
  };
}

function serializeGrant(
  view: NonNullable<Awaited<ReturnType<typeof getEspGrantView>>>,
) {
  return {
    grantId: view.grant.grantId,
    teamId: view.teamPublicId,
    espId: view.espPublicId,
    status: view.grant.status as "active" | "draining" | "suspended" | "revoked",
    drainUntil: view.grant.drainUntil?.toISOString() ?? null,
    fromName: view.grant.fromName,
    replyTo: view.grant.replyTo,
    dailyLimit: view.grant.dailyLimit,
    monthlyLimit: view.grant.monthlyLimit,
    fromEmail: view.sendingDomain ? view.grant.fromEmail : null,
    sendingDomain: view.sendingDomain
      ? {
          domain: view.sendingDomain.domain,
          status: teamDomainStatus(view.sendingDomain),
          inUse: teamDomainUsable(view.sendingDomain, new Date()),
        }
      : null,
    createdAt: view.grant.createdAt.toISOString(),
    updatedAt: view.grant.updatedAt.toISOString(),
  };
}

function serializeTeam(
  team: {
    teamId: string;
    name: string;
    status: string;
    externalId: string | null;
    createdAt: Date | null;
    updatedAt: Date | null;
  },
  viewerIsMember?: boolean,
) {
  return {
    teamId: team.teamId,
    name: team.name,
    status: team.status as "active" | "sending_suspended" | "archived",
    externalId: team.externalId,
    createdAt: team.createdAt?.toISOString() ?? null,
    updatedAt: team.updatedAt?.toISOString() ?? null,
    ...(viewerIsMember === undefined ? {} : { viewerIsMember }),
  };
}

function mayReadTeams(
  authorization: NonNullable<Awaited<ReturnType<typeof resolveAuthorization>>>,
) {
  return (
    Boolean(authorization.membership) ||
    Boolean(authorization.keyScopes?.includes("teams:read")) ||
    Boolean(authorization.keyScopes?.includes("teams:manage"))
  );
}

function mayManageTeams(
  authorization: NonNullable<Awaited<ReturnType<typeof resolveAuthorization>>>,
) {
  return (
    hasRole(authorization, ["owner", "admin"]) ||
    Boolean(authorization.keyScopes?.includes("teams:manage"))
  );
}

const impl = s.router(contract.organizations, {
  list: async ({ req }) => {
    if (!isHuman(req as any)) {
      return {
        status: 403,
        body: { error: "user_auth_required" },
      };
    }
    const organizations = await listOrganizationsForUser((req as any).userId);
    return {
      status: 200,
      body: {
        items: organizations.map((organization) => ({
          ...serializeOrganization(organization),
          role: organization.role,
        })),
        ownsFreeOrganization: await userOwnsFreeOrganization((req as any).userId),
      },
    };
  },
  create: async ({ req, body }) => {
    if (!isHuman(req as any)) {
      return {
        status: 403,
        body: { error: "user_auth_required" },
      };
    }
    try {
      const organization = await createOrganization((req as any).userId, body.name, {
        createInitialTeam: true,
      });
      return { status: 201, body: serializeOrganization(organization) };
    } catch (error: any) {
      const mapped = errorHttp(error, {
        organization_name_already_exists: 409,
        free_organization_already_owned: 409,
      });
      if (mapped) return mapped;
      throw error;
    }
  },
  get: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (
      authorization.keyScopes &&
      !authorization.keyScopes.includes("organization:read")
    ) {
      return {
        status: 403,
        body: { error: "organization_scope_required" },
      };
    }
    return {
      status: 200,
      body: serializeOrganization(authorization.organization),
    };
  },
  update: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner", "admin"])) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    let updated: Organization | null;
    try {
      updated = await updateOrganizationName(
        authorization.organization.id,
        body.name,
        (req as any).userId,
      );
    } catch (error) {
      const mapped = errorHttp(error, {
        organization_name_already_exists: 409,
        organization_name_required: 400,
      });
      if (mapped) return mapped;
      throw error;
    }
    if (!updated) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "organization.renamed",
      { metadata: { name: updated.name } },
    );
    return { status: 200, body: serializeOrganization(updated) };
  },
  close: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    const boundary = await requireBillingAction(
      req,
      req.res,
      "organization_close",
      params.organizationId,
    );
    if (boundary) return boundary as any;
    try {
      await deleteOrganization(authorization.organization.id, {
        type: "user",
        id: (req as any).userId,
      });
    } catch (error: any) {
      const mapped = errorHttp(error, {
        active_subscription_exists: 409,
        billing_checkout_pending: 409,
      });
      if (mapped) return mapped;
      throw error;
    }
    return { status: 204, body: undefined };
  },
  abandon: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    const boundary = await requireBillingAction(
      req,
      req.res,
      "pending_hide",
      params.organizationId,
    );
    if (boundary) return boundary as any;
    try {
      await abandonPendingOrganization(
        authorization.organization.id,
        (req as any).userId,
      );
    } catch (error: any) {
      const mapped = errorHttp(error, { organization_not_pending_payment: 409 });
      if (mapped) return mapped;
      throw error;
    }
    return { status: 204, body: undefined };
  },
  listMembers: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!authorization.membership) {
      return {
        status: 403,
        body: { error: "organization_membership_required" },
      };
    }
    const members = await listOrganizationMembers(authorization.organization.id);
    return {
      status: 200,
      body: { items: members.map(serializeMember) },
    };
  },
  addMember: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const callerRole = authorization.membership?.role;
    if (
      !callerRole ||
      !["owner", "admin"].includes(callerRole) ||
      (body.role === "owner" && callerRole !== "owner")
    ) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    try {
      const member = await addOrganizationMemberByEmail(
        authorization.organization.id,
        body.email,
        body.role,
      );
      if (!member) {
        return { status: 404, body: { error: "user_not_found" } };
      }
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization.member_added",
        { metadata: { userId: member.userId, role: member.role } },
      );
      return { status: 201, body: serializeMember(member) };
    } catch (error: any) {
      if (error?.code === "23505") {
        return { status: 409, body: { error: "member_exists" } };
      }
      const mapped = errorHttp(error, { free_organization_already_owned: 409 });
      if (mapped) return mapped;
      throw error;
    }
  },
  updateMember: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const target = await getOrganizationMembership(
      authorization.organization.id,
      params.userId,
    );
    if (!target) {
      return { status: 404, body: { error: "member_not_found" } };
    }
    const callerRole = authorization.membership?.role;
    const ownerMutation = target.role === "owner" || body.role === "owner";
    if (
      !callerRole ||
      !["owner", "admin"].includes(callerRole) ||
      (ownerMutation && callerRole !== "owner")
    ) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    try {
      const member = await updateOrganizationMemberRole(
        authorization.organization.id,
        params.userId,
        body.role,
      );
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization.member_role_updated",
        { metadata: { userId: params.userId, role: body.role } },
      );
      return { status: 200, body: serializeMember(member!) };
    } catch (error: any) {
      const mapped = errorHttp(error, {
        last_organization_owner: 409,
        free_organization_already_owned: 409,
        billing_manager_required: 409,
      });
      if (mapped) return mapped;
      throw error;
    }
  },
  removeMember: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const target = await getOrganizationMembership(
      authorization.organization.id,
      params.userId,
    );
    if (!target) {
      return { status: 404, body: { error: "member_not_found" } };
    }
    const callerRole = authorization.membership?.role;
    if (
      !callerRole ||
      !["owner", "admin"].includes(callerRole) ||
      (target.role === "owner" && callerRole !== "owner")
    ) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    try {
      await removeOrganizationMember(authorization.organization.id, params.userId);
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization.member_removed",
        { metadata: { userId: params.userId } },
      );
      return { status: 204, body: undefined };
    } catch (error: any) {
      const mapped = errorHttp(error, {
        last_organization_owner: 409,
        billing_manager_required: 409,
      });
      if (mapped) return mapped;
      throw error;
    }
  },
  listTeams: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayReadTeams(authorization))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    const teams = await listTeamsForOrganization(authorization.organization.id);
    const memberTeamIds =
      isHuman(req as any) && (req as any).userId
        ? await listMemberTeamIdsForUser(
            (req as any).userId,
            teams.map((team) => team.id),
          )
        : new Set<string>();
    return {
      status: 200,
      body: {
        items: teams.map((team) => serializeTeam(team, memberTeamIds.has(team.id))),
      },
    };
  },
  createTeam: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayManageTeams(authorization))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    try {
      const team = await createTeam({
        organizationId: authorization.organization.id,
        creatorUserId: authorization.membership?.userId,
        name: body.name,
        createdBy: authorization.membership
          ? { type: "user", id: authorization.membership.userId }
          : { type: "organization_key" },
      });
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "team.created",
        { teamId: team.id, metadata: { name: team.name } },
      );
      return { status: 201, body: serializeTeam(team) };
    } catch (error: any) {
      const gated = planGateHttp(error);
      if (gated) return gated as any;
      return { status: 409, body: { error: error.message } };
    }
  },
  getTeam: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayReadTeams(authorization))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    const team = await getTeamByTeamId(params.teamId);
    if (!team || team.organizationId !== authorization.organization.id)
      return { status: 404, body: { error: "team_not_found" } };
    return { status: 200, body: serializeTeam(team) };
  },
  updateTeam: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayManageTeams(authorization))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    const team = await getTeamByTeamId(params.teamId);
    if (!team || team.organizationId !== authorization.organization.id)
      return { status: 404, body: { error: "team_not_found" } };
    const updated = await renameTeam(team.id, body.name);
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "team.renamed",
      { teamId: team.id, metadata: { name: updated?.name ?? body.name } },
    );
    return { status: 200, body: serializeTeam(updated!) };
  },
  archiveTeam: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayManageTeams(authorization))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    const team = await getTeamByTeamId(params.teamId);
    if (!team || team.organizationId !== authorization.organization.id)
      return { status: 404, body: { error: "team_not_found" } };
    await archiveTeam(team.id);
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "team.archived",
      { teamId: team.id },
    );
    return { status: 204, body: undefined };
  },
  listKeys: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    const keys = await getOrganizationApiKeys(authorization.organization.id);
    return {
      status: 200,
      body: { items: keys.map(serializeOrganizationKey) },
    };
  },
  createKey: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    try {
      assertCapability(
        await getOrganizationEntitlements(authorization.organization.id),
        "organization_api_keys",
      );
    } catch (error) {
      const gated = planGateHttp(error);
      if (gated) return gated as any;
      throw error;
    }
    const { apiKey, secret } = await createOrganizationApiKey(
      authorization.organization.id,
      body.name,
      body.scopes,
      (req as any).userId,
      body.expiresAt ? new Date(body.expiresAt) : null,
    );
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "organization_key.created",
      {
        metadata: {
          keyId: apiKey.organizationApiKeyId,
          name: apiKey.name,
          scopes: apiKey.scopes,
        },
      },
    );
    return {
      status: 201,
      body: { ...serializeOrganizationKey(apiKey), key: secret },
    };
  },
  updateKey: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    // Adding scopes needs the plan that creating a key does. Removing them
    // never does, so a downgraded organization can still tighten its keys.
    let gate: ReturnType<typeof planGateHttp> = null;
    try {
      assertCapability(
        await getOrganizationEntitlements(authorization.organization.id),
        "organization_api_keys",
      );
    } catch (error) {
      gate = planGateHttp(error);
      if (!gate) throw error;
    }
    const result = await updateOrganizationApiKey(
      authorization.organization.id,
      params.keyId,
      body,
      { mayAddScopes: gate === null, actorUserId: (req as any).userId },
    );
    switch (result.status) {
      case "not_found":
        return { status: 404, body: { error: "key_not_found" } };
      case "expired":
        return { status: 409, body: { error: "key_expired" } };
      case "configured":
        return { status: 409, body: { error: "key_managed_by_configuration" } };
      case "scopes_not_allowed":
        return gate as any;
      case "updated":
        captureEvent({
          event: "organization_key_updated",
          source: "organizations.keys.update",
          properties: { organization_id: authorization.organization.id },
        });
    }
    return { status: 200, body: serializeOrganizationKey(result.apiKey) };
  },
  revokeKey: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    const revoked = await revokeOrganizationApiKey(
      authorization.organization.id,
      params.keyId,
    );
    if (!revoked) {
      return { status: 404, body: { error: "key_not_found" } };
    }
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "organization_key.revoked",
      { metadata: { keyId: params.keyId } },
    );
    return { status: 204, body: undefined };
  },
  listEsps: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayReadOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const configs = await listOrganizationEspConfigs(authorization.organization.id);
    return {
      status: 200,
      body: { items: configs.map(serializeOrganizationEsp) },
    };
  },
  createEsp: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const gate = await sharedMailboxGate(authorization.organization.id);
    if (gate) return gate;
    const config = await createOrganizationEspConfig(
      authorization.organization.id,
      body,
    );
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "organization_esp.created",
      { espConfigId: config.id, metadata: { espId: config.espId } },
    );
    return { status: 201, body: serializeOrganizationEsp(config) };
  },
  getEsp: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayReadOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const config = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    return { status: 200, body: serializeOrganizationEsp(config) };
  },
  updateEsp: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const updateGate = await sharedMailboxGate(authorization.organization.id);
    if (updateGate) return updateGate;
    try {
      const config = await updateOrganizationEspConfig(
        authorization.organization.id,
        params.espId,
        body,
      );
      if (!config) return { status: 404, body: { error: "esp_not_found" } };
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization_esp.updated",
        { espConfigId: config.id, metadata: { espId: config.espId } },
      );
      return { status: 200, body: serializeOrganizationEsp(config) };
    } catch (error: any) {
      if (error.message === "esp_password_required") {
        return { status: 422, body: { error: error.message } };
      }
      if (error.message === "invalid_lifecycle_transition") {
        return {
          status: 409,
          body: { error: "invalid_lifecycle_transition" },
        };
      }
      throw error;
    }
  },
  testEsp: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const testGate = await sharedMailboxGate(authorization.organization.id);
    if (testGate) return testGate;
    const config = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    const result = await testEspConfig({
      config,
      to: body.to,
      account: (req as any).user,
      source: "organizations.esps.test",
    });
    if (result.noDestination) {
      return { status: 400, body: { error: result.error! } };
    }
    if (!result.success) {
      return {
        status: 502,
        body: { success: false, error: result.error },
      };
    }
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "organization_esp.test_succeeded",
      { espConfigId: config.id, metadata: { espId: config.espId } },
    );
    return { status: 200, body: { success: true } };
  },
  activateEsp: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const activateGate = await sharedMailboxGate(authorization.organization.id);
    if (activateGate) return activateGate;
    const config = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    if (!canActivateForOrganization(config.provider as EspProvider)) {
      return {
        status: 422,
        body: { error: "provider_capability_required" },
      };
    }
    if (requiresFeedbackForOrganization(config.provider as EspProvider)) {
      const feedback = await getActiveFeedbackConnectionForEspConfig(config.id);
      if (feedback?.status !== "healthy") {
        return {
          status: 422,
          body: { error: "feedback_verification_required" },
        };
      }
    }
    try {
      const updated = await transitionEspConfig(config, "activate");
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization_esp.activated",
        { espConfigId: updated.id, metadata: { espId: updated.espId } },
      );
      return { status: 200, body: serializeOrganizationEsp(updated) };
    } catch (error: any) {
      if (error.message === "esp_verification_required") {
        return {
          status: 422,
          body: { error: "esp_verification_required" },
        };
      }
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
  suspendEsp: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const config = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    try {
      const updated = await transitionEspConfig(config, "suspend");
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization_esp.suspended",
        { espConfigId: updated.id, metadata: { espId: updated.espId } },
      );
      return { status: 200, body: serializeOrganizationEsp(updated) };
    } catch {
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
  resumeEsp: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    }
    const resumeGate = await sharedMailboxGate(authorization.organization.id);
    if (resumeGate) return resumeGate;
    const config = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    try {
      const updated = await transitionEspConfig(config, "resume");
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization_esp.resumed",
        { espConfigId: updated.id, metadata: { espId: updated.espId } },
      );
      return { status: 200, body: serializeOrganizationEsp(updated) };
    } catch {
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
  retireEsp: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    const config = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    try {
      const updated = await transitionEspConfig(config, "retire", {
        cancel: body.transition === "cancel",
        drainUntil:
          body.transition === "drain" && body.drainUntil
            ? new Date(body.drainUntil)
            : undefined,
      });
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization_esp.retired",
        {
          espConfigId: updated.id,
          metadata: {
            espId: updated.espId,
            transition: body.transition,
          },
        },
      );
      return { status: 200, body: serializeOrganizationEsp(updated) };
    } catch {
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
  deleteEsp: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner"])) {
      return {
        status: 403,
        body: { error: "organization_owner_required" },
      };
    }
    const config = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    try {
      await deleteOrganizationEspConfig(authorization.organization.id, params.espId);
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization_esp.deleted",
        { metadata: { espId: config.espId } },
      );
      captureEvent({
        event: "organization_esp_deleted",
        source: "organizations.esps.delete",
        properties: {
          esp_id: config.espId,
          organization_id: authorization.organization.id,
        },
      });
      return { status: 204, body: undefined };
    } catch (error: any) {
      if (isEspDeleteBlocker(error.message)) {
        captureEvent({
          event: "esp_config_delete_blocked",
          source: "organizations.esps.delete",
          properties: {
            esp_id: config.espId,
            organization_id: authorization.organization.id,
            reason: error.message,
          },
        });
        return { status: 409, body: { error: error.message } };
      }
      throw error;
    }
  },
  getEspFeedback: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayReadOrganizationEsp(authorization))
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    const esp = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!esp) return { status: 404, body: { error: "esp_not_found" } };
    const connection = await getFeedbackConnectionForOrganizationEsp(
      authorization.organization.id,
      esp.id,
    );
    return {
      status: 200,
      body: connection ? toPublicFeedbackConnection(esp.espId, connection) : null,
    };
  },
  upsertEspFeedback: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayManageOrganizationEsp(authorization))
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    const gate = await sharedMailboxGate(authorization.organization.id);
    if (gate) return gate;
    const esp = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!esp) return { status: 404, body: { error: "esp_not_found" } };
    if (
      !feedbackCapableProviders.includes(
        esp.provider as (typeof feedbackCapableProviders)[number],
      )
    )
      return {
        status: 400,
        body: { error: "feedback_not_supported" },
      };
    const inputError = feedbackConnectionInputError(esp.provider, body);
    if (inputError) return { status: 400, body: { error: inputError } };
    const connection = await upsertOrganizationFeedbackConnection({
      organizationId: authorization.organization.id,
      espConfigId: esp.id,
      provider: esp.provider as (typeof feedbackCapableProviders)[number],
      credential: body.credential,
      expectedTopicArn: body.expectedTopicArn,
    });
    return {
      status: 200,
      body: toPublicFeedbackConnection(esp.espId, connection),
    };
  },
  rotateEspFeedback: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayManageOrganizationEsp(authorization))
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    const gate = await sharedMailboxGate(authorization.organization.id);
    if (gate) return gate;
    const esp = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!esp) return { status: 404, body: { error: "esp_not_found" } };
    const existing = await getFeedbackConnectionForOrganizationEsp(
      authorization.organization.id,
      esp.id,
    );
    if (!existing)
      return {
        status: 404,
        body: { error: "feedback_not_configured" },
      };
    const inputError = feedbackConnectionInputError(esp.provider, body);
    if (inputError) return { status: 400, body: { error: inputError } };
    const connection = await upsertOrganizationFeedbackConnection({
      organizationId: authorization.organization.id,
      espConfigId: esp.id,
      provider: esp.provider as (typeof feedbackCapableProviders)[number],
      credential: body.credential,
      expectedTopicArn: body.expectedTopicArn,
    });
    return {
      status: 200,
      body: toPublicFeedbackConnection(esp.espId, connection),
    };
  },
  testEspFeedback: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayManageOrganizationEsp(authorization))
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    const esp = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!esp) return { status: 404, body: { error: "esp_not_found" } };
    const connection = await getFeedbackConnectionForOrganizationEsp(
      authorization.organization.id,
      esp.id,
    );
    if (!connection)
      return {
        status: 404,
        body: { error: "feedback_not_configured" },
      };
    const readinessError = feedbackConnectionReadinessError(connection);
    if (readinessError)
      return {
        status: 200,
        body: { success: false, error: readinessError },
      };
    await recordFeedbackConnectionVerified(connection.id);
    return { status: 200, body: { success: true } };
  },
  removeEspFeedback: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!mayManageOrganizationEsp(authorization))
      return {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      };
    const esp = await getOrganizationEspConfigByEspId(
      authorization.organization.id,
      params.espId,
    );
    if (!esp) return { status: 404, body: { error: "esp_not_found" } };
    const disabled = await disableOrganizationFeedbackConnection(
      authorization.organization.id,
      esp.id,
    );
    if (!disabled)
      return {
        status: 404,
        body: { error: "feedback_not_configured" },
      };
    return { status: 204, body: undefined };
  },
  getDeliveryPolicy: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const mayRead =
      hasRole(authorization, ["owner", "admin"]) ||
      Boolean(authorization.keyScopes?.includes("delivery:read"));
    if (!mayRead) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    const view = await getOrganizationDeliveryPolicyView(authorization.organization.id);
    if (!view) {
      return {
        status: 404,
        body: { error: "delivery_policy_not_found" },
      };
    }
    return { status: 200, body: serializeDeliveryPolicy(view) };
  },
  updateDeliveryPolicy: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const mayManage =
      hasRole(authorization, ["owner", "admin"]) ||
      Boolean(authorization.keyScopes?.includes("delivery:manage"));
    if (!mayManage) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    if (body.defaultEspId || body.autoGrantDefaultEsp) {
      const gate = await sharedMailboxGate(authorization.organization.id);
      if (gate) return gate;
    }
    try {
      const view = await updateOrganizationDeliveryPolicy(
        authorization.organization.id,
        body,
      );
      if (!view) {
        return {
          status: 404,
          body: { error: "delivery_policy_not_found" },
        };
      }
      await auditOrganizationMutation(
        req,
        authorization.organization.id,
        "organization_delivery_policy.updated",
      );
      return { status: 200, body: serializeDeliveryPolicy(view) };
    } catch (error: any) {
      if (error.message === "organization_esp_unavailable") {
        return {
          status: 422,
          body: { error: "organization_esp_unavailable" },
        };
      }
      throw error;
    }
  },
  getUsage: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const mayRead =
      hasRole(authorization, ["owner", "admin"]) ||
      Boolean(authorization.keyScopes?.includes("usage:read"));
    if (!mayRead) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    const usage = await getOrganizationQuotaUsage(authorization.organization.id);
    return {
      status: 200,
      body: {
        day: serializeQuotaWindow(usage.day),
        month: serializeQuotaWindow(usage.month),
      },
    };
  },
  getMailActivity: async ({ req, params, query }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const mayRead =
      hasRole(authorization, ["owner", "admin"]) ||
      Boolean(authorization.keyScopes?.includes("usage:read"));
    if (!mayRead) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    const rangeDays = (query.rangeDays ?? 7) as MailActivityRangeDays;
    const activity = await getOrganizationMailActivity(
      authorization.organization.id,
      rangeDays,
    );
    return { status: 200, body: activity };
  },
  enterTeam: async ({ req, params }) => {
    if (!isHuman(req) || !(req as any).userId) {
      return { status: 403, body: { error: "user_auth_required" } };
    }
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!hasRole(authorization, ["owner", "admin"])) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    const team = await getTeamByTeamId(params.teamId);
    if (!team || team.organizationId !== authorization.organization.id) {
      return { status: 404, body: { error: "team_not_found" } };
    }
    if (team.status === "archived") {
      return { status: 422, body: { error: "team_archived" } };
    }
    const { membership, created } = await ensureTeamMembership({
      teamId: team.id,
      userId: (req as any).userId,
      role: "admin",
    });
    await auditOrganizationMutation(
      req,
      authorization.organization.id,
      "team.entered",
      {
        teamId: team.id,
        metadata: { role: "admin", created },
      },
    );
    return {
      status: 200,
      body: {
        teamId: team.teamId,
        role: membership.role as "admin" | "member",
        created,
      },
    };
  },
  listAuditEvents: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    const mayRead =
      hasRole(authorization, ["owner", "admin"]) ||
      Boolean(authorization.keyScopes?.includes("organization:read"));
    if (!mayRead) {
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    }
    const events = await listOrganizationAuditEvents(authorization.organization.id);
    return {
      status: 200,
      body: {
        items: events.map((event) => ({
          ...event,
          createdAt: event.createdAt.toISOString(),
        })),
      },
    };
  },
  getTeamSendingDomain: async ({ req, params }) => {
    const access = await teamGrantAccess(req, params);
    if ("status" in access) return access;
    try {
      return { status: 200, body: await refreshTeamSendingDomain(access.team.id) };
    } catch (error) {
      const mapped = teamDomainErrorHttp(error);
      if (mapped) return mapped as any;
      throw error;
    }
  },
  setTeamSendingDomain: async ({ req, params, body }) => {
    const access = await teamGrantAccess(req, params);
    if ("status" in access) return access;
    try {
      const view = await setTeamSendingDomain(
        access.authorization.organization.id,
        access.team.id,
        body,
        actorOf(req),
      );
      return { status: 200, body: view };
    } catch (error) {
      const mapped = teamDomainErrorHttp(error);
      if (mapped) return mapped as any;
      throw error;
    }
  },
  removeTeamSendingDomain: async ({ req, params }) => {
    const access = await teamGrantAccess(req, params);
    if ("status" in access) return access;
    const removed = await removeTeamSendingDomain(
      access.authorization.organization.id,
      access.team.id,
      actorOf(req),
    );
    if (!removed) return { status: 404, body: { error: "sending_domain_not_found" } };
    return { status: 204, body: undefined };
  },
  setEspManagementCredentials: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return { status: 403, body: { error: "organization_esp_permission_required" } };
    }
    try {
      const esp = await setEspManagementCredentials(
        authorization.organization.id,
        params.espId,
        body,
        actorOf(req),
      );
      return { status: 200, body: serializeOrganizationEsp(esp) };
    } catch (error) {
      const mapped = teamDomainErrorHttp(error);
      if (mapped) return mapped as any;
      throw error;
    }
  },
  removeEspManagementCredentials: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization) {
      return { status: 404, body: { error: "organization_not_found" } };
    }
    if (!mayManageOrganizationEsp(authorization)) {
      return { status: 403, body: { error: "organization_esp_permission_required" } };
    }
    try {
      const esp = await removeEspManagementCredentials(
        authorization.organization.id,
        params.espId,
        actorOf(req),
      );
      return { status: 200, body: serializeOrganizationEsp(esp) };
    } catch (error) {
      const mapped = teamDomainErrorHttp(error);
      if (mapped) return mapped as any;
      throw error;
    }
  },
  getEspGrant: async ({ req, params }) => {
    const access = await teamGrantAccess(req, params);
    if ("status" in access) return access;
    const { authorization, team } = access;
    const view = await getEspGrantView(authorization.organization.id, team.id);
    return {
      status: 200,
      body: view ? serializeGrant(view) : null,
    };
  },
  upsertEspGrant: async ({ req, params, body }) => {
    const access = await teamGrantAccess(req, params);
    if ("status" in access) return access;
    const { authorization, team } = access;
    const gate = await sharedMailboxGate(authorization.organization.id);
    if (gate) return gate;
    try {
      const view = await upsertEspGrant(
        authorization.organization.id,
        team.id,
        body,
        actorOf(req),
      );
      return { status: 200, body: serializeGrant(view!) };
    } catch (error: any) {
      const mapped = errorHttp(error, {
        organization_esp_unavailable: 422,
        delivery_source_in_use: 409,
      });
      if (mapped) return mapped;
      throw error;
    }
  },
  transitionEspGrant: async ({ req, params, body }) => {
    const access = await teamGrantAccess(req, params);
    if ("status" in access) return access;
    const { authorization, team } = access;
    let drainUntil: Date | undefined;
    if (body.action === "drain" && body.drainUntil) {
      drainUntil = new Date(body.drainUntil);
      const duration = drainUntil.getTime() - Date.now();
      if (duration < 5 * 60 * 1000 || duration > 7 * 24 * 60 * 60 * 1000) {
        return {
          status: 409,
          body: { error: "invalid_lifecycle_transition" },
        };
      }
    }
    try {
      const view = await transitionEspGrant(
        authorization.organization.id,
        team.id,
        body.action,
        drainUntil,
        actorOf(req),
      );
      if (!view) {
        return { status: 404, body: { error: "grant_not_found" } };
      }
      return { status: 200, body: serializeGrant(view) };
    } catch (error: any) {
      if (error.message === "grant_not_found") {
        return { status: 404, body: { error: "grant_not_found" } };
      }
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
  listSendingDomains: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!hasRole(authorization, ["owner", "admin"]))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    return {
      status: 200,
      body: {
        items: (await listSendingDomains(authorization.organization.id)).map((row) =>
          serializeSendingDomain(row),
        ),
      },
    };
  },
  createSendingDomain: async ({ req, params, body }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!hasRole(authorization, ["owner", "admin"]))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    try {
      const result = await createSendingDomain(
        authorization.organization.id,
        body.domain,
      );
      return {
        status: 201,
        body: serializeSendingDomain(result.row, result.token),
      };
    } catch (error: any) {
      if (error?.code === "23505")
        return { status: 409, body: { error: "domain_exists" } };
      if (error?.message === "domain_in_use")
        return { status: 409, body: { error: "domain_in_use" } };
      if (
        error?.message === "domain_invalid" ||
        error?.message === "domain_public_suffix"
      )
        return { status: 400, body: { error: error.message } };
      throw error;
    }
  },
  verifySendingDomain: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!hasRole(authorization, ["owner", "admin"]))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    const result = await verifySendingDomain(
      authorization.organization.id,
      params.domainId,
    );
    if (!result) return { status: 404, body: { error: "domain_not_found" } };
    return result.verified
      ? { status: 200, body: serializeSendingDomain(result.row) }
      : ({
          status: 422,
          body: {
            error: "domain_verification_pending",
            ...serializeSendingDomain(result.row),
          },
        } as any);
  },
  revokeSendingDomain: async ({ req, params }) => {
    const authorization = await resolveAuthorization(req, params.organizationId);
    if (!authorization)
      return { status: 404, body: { error: "organization_not_found" } };
    if (!hasRole(authorization, ["owner", "admin"]))
      return {
        status: 403,
        body: { error: "organization_permission_required" },
      };
    if (!(await revokeSendingDomain(authorization.organization.id, params.domainId)))
      return { status: 404, body: { error: "domain_not_found" } };
    return { status: 204, body: undefined };
  },
});

createExpressEndpoints(contract.organizations, impl, router);

export default router;
