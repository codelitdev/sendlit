import { contract } from "@sendlit/api-contract";
import { createExpressEndpoints, initServer } from "@ts-rest/express";
import { Router } from "express";
import { requireAuth } from "../../auth/middleware";
import { requireTeam } from "../../auth/require-team";
import { dailySendCount } from "../../mail/rate-limit";
import { invalidateEspTransport, invalidateTeamTransport } from "../../mail/transport";
import { effectiveDailySendLimit, warmupState } from "../../mail/warmup";
import { captureEvent } from "../../observability";
import { canManageTeamEsp as canManageTeamEspFor } from "../../team/authority";
import {
  type ConnectedEsp,
  connectEsp,
  espConnectErrorHttp,
  replaceEspKey,
  runEspSetup,
} from "./connect";
import { isEspDeleteBlocker } from "./delete-blockers";
import {
  checkAndRememberDomainAuthentication,
  createEspConfig,
  deleteEspConfig,
  type EspConfig,
  getEspConfigByEspId,
  listEspConfigs,
  transitionEspConfig,
  updateEspConfig,
} from "./queries";
import { route53ZoneOf } from "./route53";
import { testEspConfig } from "./test";

const router = Router();
router.use(["/settings/esp", "/settings/esps"], requireAuth, requireTeam);
// No team: the organization's form uses it too.
router.use("/settings/dns-host", requireAuth);

const s = initServer();

const canManageTeamEsp = (req: any) => canManageTeamEspFor(req);

function toPublicShape(config: EspConfig) {
  return {
    espId: config.espId,
    name: config.name,
    provider: config.provider,
    connectionType: config.connectionType as "smtp" | "api_key",
    host: config.host,
    port: config.port,
    secure: config.secure,
    username: config.username,
    hasPassword: Boolean(config.encryptedSecret),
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
    updatedAt: config.updatedAt?.toISOString(),
  };
}

function captureUpsert(config: EspConfig, source: string): void {
  captureEvent({
    event: "esp_config_upserted",
    source,
    teamId: config.teamId,
    properties: {
      esp_id: config.espId,
      provider: config.provider,
      status: config.status,
      has_password: Boolean(config.encryptedSecret),
      has_from_email: Boolean(config.fromEmail),
      has_username: Boolean(config.username),
      secure: config.secure,
      port: config.port,
    },
  });
}

async function testConfig({
  config,
  to,
  account,
}: {
  config: EspConfig;
  to?: string;
  account: { name?: string; email?: string } | null;
}) {
  const result = await testEspConfig({
    config,
    to,
    account,
    source: "settings.esps.test",
  });
  if (result.noDestination) {
    return { status: 400 as const, body: { error: result.error! } };
  }
  if (!result.success) {
    return {
      status: 502 as const,
      body: { success: false, error: result.error },
    };
  }
  return { status: 200 as const, body: { success: true } };
}

const collectionImpl = s.router(contract.settings.esps, {
  list: async ({ req }) => {
    const configs = await listEspConfigs((req as any).teamId);
    const items = await Promise.all(
      configs.map(async (config) => ({
        ...toPublicShape(config),
        // Warm-up progress, for ESPs with a daily cap.
        sentToday:
          effectiveDailySendLimit(config) !== null || config.warmupTargetDaily
            ? await dailySendCount(config.id)
            : null,
      })),
    );
    return { status: 200, body: { items } };
  },
  create: async ({ body, req }) => {
    const teamId = (req as any).teamId;
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await createEspConfig(teamId, body);
    invalidateTeamTransport(teamId);
    captureUpsert(config, "settings.esps.create");
    return { status: 201, body: toPublicShape(config) };
  },
  connect: async ({ body, req }) => {
    const teamId = (req as any).teamId;
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    let connected: ConnectedEsp;
    try {
      connected = await connectEsp({ ownerScope: "team", teamId }, body);
    } catch (error) {
      const mapped = espConnectErrorHttp(error);
      if (mapped) return mapped as any;
      throw error;
    }
    invalidateTeamTransport(teamId);
    captureUpsert(connected.esp, "settings.esps.connect");
    return {
      status: 201,
      body: { esp: toPublicShape(connected.esp), setup: connected.setup },
    };
  },
  replaceKey: async ({ params, body, req }) => {
    const teamId = (req as any).teamId;
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    let connected: ConnectedEsp | null;
    try {
      connected = await replaceEspKey(
        { ownerScope: "team", teamId },
        params.espId,
        body.credentials,
      );
    } catch (error) {
      const mapped = espConnectErrorHttp(error);
      if (mapped) return mapped as any;
      throw error;
    }
    if (!connected) return { status: 404, body: { error: "ESP not found" } };
    invalidateEspTransport(teamId, connected.esp.id);
    captureUpsert(connected.esp, "settings.esps.replace_key");
    return {
      status: 200,
      body: { esp: toPublicShape(connected.esp), setup: connected.setup },
    };
  },
  dnsHost: async ({ query }) => ({
    status: 200,
    body: {
      domain: query.domain,
      host: (await route53ZoneOf(query.domain)) ? "route53" : null,
    },
  }),
  setup: async ({ params, body, req }) => {
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) return { status: 404, body: { error: "ESP not found" } };
    try {
      return { status: 200, body: await runEspSetup(config, body) };
    } catch (error) {
      const mapped = espConnectErrorHttp(error);
      if (mapped) return mapped as any;
      throw error;
    }
  },
  domainAuthentication: async ({ params, query, req }) => {
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) return { status: 404, body: { error: "ESP not found" } };
    const result = await checkAndRememberDomainAuthentication(
      config,
      query.dkimSelector,
    );
    if (!result) return { status: 422, body: { error: "from_email_missing" } };
    return { status: 200, body: result };
  },
  get: async ({ params, req }) => {
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) return { status: 404, body: { error: "ESP not found" } };
    return { status: 200, body: toPublicShape(config) };
  },
  update: async ({ params, body, req }) => {
    const teamId = (req as any).teamId;
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    let config: EspConfig | null;
    try {
      config = await updateEspConfig(teamId, params.espId, body);
    } catch (error: any) {
      if (["esp_password_required", "esp_managed_by_key"].includes(error.message)) {
        return { status: 422, body: { error: error.message } };
      }
      if (error.message === "invalid_lifecycle_transition") {
        return { status: 409, body: { error: error.message } };
      }
      throw error;
    }
    if (!config) return { status: 404, body: { error: "ESP not found" } };
    invalidateEspTransport(teamId, config.id);
    captureUpsert(config, "settings.esps.update");
    return { status: 200, body: toPublicShape(config) };
  },
  remove: async ({ params, req }) => {
    const teamId = (req as any).teamId;
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await getEspConfigByEspId(teamId, params.espId);
    if (!config) return { status: 404, body: { error: "ESP not found" } };
    try {
      await deleteEspConfig(teamId, params.espId);
    } catch (err: any) {
      if (isEspDeleteBlocker(err.message)) {
        captureEvent({
          event: "esp_config_delete_blocked",
          source: "settings.esps.remove",
          teamId,
          properties: { esp_id: config.espId, reason: err.message },
        });
        return { status: 409, body: { error: err.message } };
      }
      throw err;
    }
    invalidateEspTransport(teamId, config.id);
    captureEvent({
      event: "esp_config_removed",
      source: "settings.esps.remove",
      teamId,
      properties: { esp_id: config.espId },
    });
    return { status: 204, body: undefined };
  },
  test: async ({ params, body, req }) => {
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) return { status: 404, body: { error: "ESP not found" } };
    return testConfig({
      config,
      to: body.to,
      account: (req as any).user,
    });
  },
  activate: async ({ params, req }) => {
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) {
      return { status: 404, body: { error: "esp_not_found" } };
    }
    try {
      const updated = await transitionEspConfig(config, "activate");
      return { status: 200, body: toPublicShape(updated) };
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
  suspend: async ({ params, req }) => {
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    try {
      const updated = await transitionEspConfig(config, "suspend");
      return { status: 200, body: toPublicShape(updated) };
    } catch {
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
  resume: async ({ params, req }) => {
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    try {
      const updated = await transitionEspConfig(config, "resume");
      return { status: 200, body: toPublicShape(updated) };
    } catch {
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
  retire: async ({ params, body, req }) => {
    if (!(await canManageTeamEsp(req))) {
      return { status: 403, body: { error: "team_esp_disabled" } };
    }
    const config = await getEspConfigByEspId((req as any).teamId, params.espId);
    if (!config) return { status: 404, body: { error: "esp_not_found" } };
    try {
      const updated = await transitionEspConfig(config, "retire", {
        cancel: body.transition === "cancel",
        drainUntil:
          body.transition === "drain" && body.drainUntil
            ? new Date(body.drainUntil)
            : undefined,
      });
      return { status: 200, body: toPublicShape(updated) };
    } catch {
      return {
        status: 409,
        body: { error: "invalid_lifecycle_transition" },
      };
    }
  },
});

createExpressEndpoints(contract.settings.esps, collectionImpl, router);

export default router;
