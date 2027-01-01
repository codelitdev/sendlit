import { beforeEach, describe, expect, it, mock, vi } from "bun:test";
import { eq } from "drizzle-orm";
import express from "express";

const requestContext = { teamId: "", userId: "" };
const transportMocks = {
  invalidateEsp: vi.fn(),
  invalidateTeam: vi.fn(),
};

mock.module("../../mail/rate-limit", () => ({
  dailySendCount: async () => 0,
}));
mock.module("../../db/client", async () => {
  const { makeTestDb } = await import("../../test/db");
  return { db: await makeTestDb() };
});
mock.module("../../auth/middleware", () => ({
  requireAuth: (req: any, _res: any, next: () => void) => {
    req.authKind = "session";
    req.userId = requestContext.userId;
    next();
  },
}));
mock.module("../../auth/require-team", () => ({
  requireTeam: (req: any, _res: any, next: () => void) => {
    req.teamId = requestContext.teamId;
    next();
  },
}));
mock.module("../../mail/transport", () => ({
  invalidateEspTransport: transportMocks.invalidateEsp,
  invalidateTeamTransport: transportMocks.invalidateTeam,
}));
mock.module("./test", () => ({
  testEspConfig: vi.fn().mockResolvedValue({ success: true }),
}));
const captureEvent = vi.fn();
mock.module("../../observability", () => ({
  captureEvent,
  captureError: () => undefined,
}));

const { db } = await import("../../db/client");
const { espConfigs, outboundMessages, teamMembers } = await import("../../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../../test/db");
type TestDb = import("../../test/db").TestDb;
const { seedSequence } = await import("../../test/fixtures");
const { requestApp } = await import("../../test/http");
const { createEspConfig, getEspConfigByEspId } = await import("./queries");
const { default: espRoutes } = await import("./routes");

const tdb = db as unknown as TestDb;

function app() {
  const instance = express();
  instance.use(express.json());
  instance.use(espRoutes);
  return instance;
}

beforeEach(async () => {
  await truncateAll(tdb);
  vi.clearAllMocks();
  requestContext.teamId = "";
  requestContext.userId = "";
});

describe("ESP settings routes", () => {
  it("does not expose another team's ESP or stored credentials", async () => {
    const first = await seedTeamAndContact(tdb);
    const second = await seedTeamAndContact(tdb);
    const [otherEsp] = await tdb
      .select()
      .from(espConfigs)
      .where(eq(espConfigs.teamId, second.team.id));
    requestContext.teamId = first.team.id;
    requestContext.userId = first.account.id;

    const response = await requestApp(app(), `/settings/esps/${otherEsp.espId}`);

    expect(response.status).toBe(404);
    expect(response.body).not.toContain("encryptedSecret");
  });

  it("returns credential presence but never encrypted credential material", async () => {
    const owner = await seedTeamAndContact(tdb);
    const config = await createEspConfig(owner.team.id, {
      name: "Marketing",
      provider: "smtp",
      host: "smtp.example.com",
      port: 587,
      secure: false,
      username: "mailer",
      password: "super-secret",
    });
    requestContext.teamId = owner.team.id;
    requestContext.userId = owner.account.id;

    const response = await requestApp(app(), `/settings/esps/${config.espId}`);

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ hasPassword: true });
    expect(response.body).not.toContain("super-secret");
    expect(response.body).not.toContain("encryptedSecret");
    expect(response.body).not.toContain(config.id);
  });

  it("invalidates the pinned cache when updating a team-owned ESP", async () => {
    const owner = await seedTeamAndContact(tdb);
    const config = await createEspConfig(owner.team.id, {
      name: "Marketing",
      provider: "smtp",
      host: "smtp.marketing.example.com",
      port: 587,
      secure: false,
    });
    requestContext.teamId = owner.team.id;
    requestContext.userId = owner.account.id;

    const response = await requestApp(app(), `/settings/esps/${config.espId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "smtp.updated.example.com" }),
    });

    expect(response.status).toBe(200);
    expect(transportMocks.invalidateEsp).toHaveBeenCalledWith(owner.team.id, config.id);
    expect(transportMocks.invalidateTeam).not.toHaveBeenCalled();
  });

  it("keeps the API-key endpoints to team admins and validates the key", async () => {
    const owner = await seedTeamAndContact(tdb);
    const config = await createEspConfig(owner.team.id, {
      name: "Marketing",
      provider: "smtp",
      host: "smtp.example.com",
      port: 587,
      secure: false,
    });
    requestContext.teamId = owner.team.id;
    requestContext.userId = owner.account.id;
    const credentials = {
      provider: "ses",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "eu-west-1",
    };
    const request = (method: string, path: string, body?: object) =>
      requestApp(app(), path, {
        method,
        headers: { "content-type": "application/json" },
        body: body && JSON.stringify(body),
      });
    const connect = (change = {}) =>
      request("POST", "/settings/esps/connect", {
        name: "SES",
        fromEmail: "news@example.com",
        credentials: { ...credentials, ...change },
      });

    expect((await connect({ region: "eu-west-1.evil.com" })).status).toBe(400);
    const setup = await request("POST", `/settings/esps/${config.espId}/setup`);
    expect(setup.status).toBe(409);
    expect(setup.json()).toEqual({ error: "esp_not_connected_with_key" });
    const invalid = await request("POST", `/settings/esps/${config.espId}/setup`, {
      addDnsRecords: "yes",
    });
    expect(invalid.status).toBe(400);
    // Becomes a DNS query, so it has to be a plain domain.
    expect((await request("GET", "/settings/dns-host?domain=localhost")).status).toBe(
      400,
    );
    expect((await request("GET", "/settings/dns-host?domain=a.com%2Fx")).status).toBe(
      400,
    );
    const noSender = await request("PUT", `/settings/esps/${config.espId}/key`, {
      credentials,
    });
    expect(noSender.json()).toEqual({ error: "from_email_missing" });

    await tdb
      .update(teamMembers)
      .set({ role: "member" })
      .where(eq(teamMembers.teamId, owner.team.id));
    for (const response of [
      await connect(),
      await request("PUT", `/settings/esps/${config.espId}/key`, { credentials }),
      await request("POST", `/settings/esps/${config.espId}/setup`),
    ]) {
      expect(response.status).toBe(403);
    }
  });

  it("won't point a saved password at another host", async () => {
    const owner = await seedTeamAndContact(tdb);
    const config = await createEspConfig(owner.team.id, {
      name: "Marketing",
      provider: "smtp",
      host: "smtp.example.com",
      port: 587,
      secure: false,
      password: "super-secret",
    });
    requestContext.teamId = owner.team.id;
    requestContext.userId = owner.account.id;

    const response = await requestApp(app(), `/settings/esps/${config.espId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "smtp.attacker.example" }),
    });

    expect(response.status).toBe(422);
    expect((await response.json()) as unknown).toEqual({
      error: "esp_password_required",
    });
  });

  it("refuses to delete a pinned ESP and retains its transport cache", async () => {
    const owner = await seedTeamAndContact(tdb);
    const config = await createEspConfig(owner.team.id, {
      name: "Pinned",
      provider: "smtp",
      host: "smtp.pinned.example.com",
      port: 587,
      secure: false,
    });
    await seedSequence(tdb, {
      teamId: owner.team.id,
      outboxId: config.id,
      emails: [{ emailId: "email_1" }],
    });
    requestContext.teamId = owner.team.id;
    requestContext.userId = owner.account.id;

    const response = await requestApp(app(), `/settings/esps/${config.espId}`, {
      method: "DELETE",
    });

    expect(response.status).toBe(409);
    expect((await response.json()) as unknown).toEqual({
      error: "delivery_source_in_use",
    });
    expect(transportMocks.invalidateEsp).not.toHaveBeenCalled();
    const [stillPresent] = await tdb
      .select()
      .from(espConfigs)
      .where(eq(espConfigs.id, config.id));
    expect(stillPresent).toBeTruthy();
  });

  it("explains why the team's live default can't be deleted (#12)", async () => {
    const owner = await seedTeamAndContact(tdb);
    const [seeded] = await tdb
      .select()
      .from(espConfigs)
      .where(eq(espConfigs.teamId, owner.team.id));
    requestContext.teamId = owner.team.id;
    requestContext.userId = owner.account.id;

    const response = await requestApp(app(), `/settings/esps/${seeded.espId}`, {
      method: "DELETE",
    });

    expect(response.status).toBe(409);
    expect((await response.json()) as unknown).toEqual({ error: "esp_is_default" });
    expect(captureEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "esp_config_delete_blocked",
        properties: { esp_id: seeded.espId, reason: "esp_is_default" },
      }),
    );
    await expect(
      getEspConfigByEspId(owner.team.id, seeded.espId),
    ).resolves.not.toBeNull();
  });

  it("deletes an ESP used only by a completed broadcast", async () => {
    const owner = await seedTeamAndContact(tdb);
    const config = await createEspConfig(owner.team.id, {
      name: "Completed broadcast ESP",
      provider: "smtp",
      host: "smtp.completed.example.com",
      port: 587,
      secure: false,
    });
    await seedSequence(tdb, {
      teamId: owner.team.id,
      type: "broadcast",
      status: "completed",
      outboxId: config.id,
      emails: [{ emailId: "email_completed_broadcast" }],
    });
    await tdb.insert(outboundMessages).values({
      teamId: owner.team.id,
      deliverySourceType: "team",
      espConfigId: config.id,
      espGrantId: null,
      sourceType: "campaign",
      recipientEmail: "recipient@example.com",
      normalizedRecipient: "recipient@example.com",
      provider: "smtp",
      rfcMessageId: "<completed-broadcast@example.com>",
      deliveryStatus: "accepted",
    });
    requestContext.teamId = owner.team.id;
    requestContext.userId = owner.account.id;

    const response = await requestApp(app(), `/settings/esps/${config.espId}`, {
      method: "DELETE",
    });

    expect(response.status).toBe(204);
    await expect(getEspConfigByEspId(owner.team.id, config.espId)).resolves.toBeNull();
  });
});
