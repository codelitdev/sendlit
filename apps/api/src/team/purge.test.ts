import { beforeEach, describe, expect, it, mock, vi } from "bun:test";
import { eq, getTableName, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import express from "express";

const authState = { organizationId: "", scopes: [] as string[], kind: "" };

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});
mock.module("../auth/middleware", () => ({
  requireAuth: (req: any, _res: any, next: () => void) => {
    req.authKind = authState.kind;
    req.organizationId = authState.organizationId;
    req.organizationApiKeyId = "oak_test";
    req.organizationScopes = authState.scopes;
    next();
  },
}));
// The real queue module opens a Redis connection.
const removedJobs = vi.fn(async (_ids: string[]) => {});
mock.module("../mail/queue", () => ({
  default: {},
  addMailJob: vi.fn(),
  addTransactionalMailJob: vi.fn(),
  removeTransactionalMailJobs: removedJobs,
}));
const realMediaService = await import("../media/service");
const deleteMedia = vi.fn(async (_id: string) => {});
mock.module("../media/service", () => ({ ...realMediaService, deleteMedia }));
const captureError = vi.fn();
const realObservability = await import("../observability");
mock.module("../observability", () => ({ ...realObservability, captureError }));

const { db } = await import("../db/client");
const schema = await import("../db/schema");
const { usageForOrganization } = await import("../billing/usage");

const { hashRecipient, purgedRecipientMarker } = await import(
  "../delivery-feedback/suppression-hash"
);
const { processWebhookReceipt } = await import("../delivery-feedback/process-receipt");
const { createWebhookReceipt } = await import(
  "../delivery-feedback/webhook-receipt-queries"
);
const { getOrganizationQuotaUsage, reserveOrganizationQuotaForOutbound } = await import(
  "../delivery/quota"
);
const { getOrganizationMailActivity } = await import("../organization/mail-activity");
const { createOrganization } = await import("../organization/queries");
const { truncateAll } = await import("../test/db");
const { emailContent } = await import("../test/fixtures");
const { requestApp } = await import("../test/http");
const { snsNotification, TEST_TOPIC_ARN } = await import("../test/sns");
const { default: provisioningRoutes } = await import("../provisioning/routes");
const { archiveTeam, createTeam, listTeamsForOrganization } = await import("./queries");
const { clearPurgedRecipientHashes, runDueTeamPurges } = await import("./purge-worker");
type TestDb = import("../test/db").TestDb;

const tdb = db as unknown as TestDb;
const SHARED = "shared-learner@inbox.sendlit.app";
const app = express().use(express.json()).use(provisioningRoutes);

const tables = (Object.values(schema) as unknown[]).filter((value): value is PgTable =>
  is(value, PgTable),
);

/** Every row of every table, as JSON text by table. */
async function dump(): Promise<Map<string, string[]>> {
  const rows = new Map<string, string[]>();
  for (const table of tables) {
    const all = await tdb.select().from(table);
    rows.set(
      getTableName(table),
      all.map((row) => JSON.stringify(row)),
    );
  }
  return rows;
}

function rowsWith(data: Map<string, string[]>, text: string) {
  return [...data].flatMap(([table, rows]) =>
    rows.filter((row) => row.includes(text)).map((row) => `${table} ${row}`),
  );
}

async function seedOrganization(tag: string) {
  const id = `user-${tag}`;
  await tdb.insert(schema.user).values({
    id,
    name: tag,
    email: `${tag}@owners.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const organization = await createOrganization(id, tag);
  const [esp] = await tdb
    .insert(schema.espConfigs)
    .values({
      ownerScope: "organization",
      organizationId: organization.id,
      name: "Shared",
      provider: "ses",
      host: "smtp.example.com",
      fromEmail: "mail@platform.test",
      status: "active",
    })
    .returning();
  await tdb
    .update(schema.organizationDeliveryPolicies)
    .set({ defaultEspConfigId: esp.id, autoGrantDefaultEsp: true })
    .where(eq(schema.organizationDeliveryPolicies.organizationId, organization.id));
  const [connection] = await tdb
    .insert(schema.espFeedbackConnections)
    .values({
      ownerScope: "organization",
      organizationId: organization.id,
      espConfigId: esp.id,
      provider: "ses",
      expectedTopicArn: TEST_TOPIC_ARN,
      status: "active",
    })
    .returning();
  return { organization, esp, connection, userId: id };
}

type Org = Awaited<ReturnType<typeof seedOrganization>>;

/** A provisioned team with a row in every table that holds team data. All its
 * text carries `tag`, and it mails a contact of its own and a shared one. */
async function seedTeam(org: Org, tag: string) {
  const team = await createTeam({
    organizationId: org.organization.id,
    name: `School ${tag}`,
    externalId: `ext:${tag}`,
    provisioningRequestHash: `hash-${tag}`,
    sender: { fromName: `Sender ${tag}`, replyTo: `reply@${tag}.test` },
    createdBy: { type: "organization_key", id: "oak_test" },
    withDefaultApiKey: true,
  });
  const teamId = team.id;
  const add = async <T extends PgTable>(table: T, values: T["$inferInsert"]) => {
    const rows = await tdb
      .insert(table)
      .values(values as any)
      .returning();
    return (rows as any[])[0] as T["$inferSelect"];
  };
  const [grant] = await tdb
    .select()
    .from(schema.espConfigTeamGrants)
    .where(eq(schema.espConfigTeamGrants.teamId, teamId));
  const now = new Date();

  await add(schema.teamMembers, { teamId, userId: org.userId, role: "admin" });
  const session = await add(schema.session, {
    id: `session-${tag}`,
    token: `session-token-${tag}`,
    userId: org.userId,
    expiresAt: new Date(now.getTime() + 86_400_000),
    createdAt: now,
    updatedAt: now,
  });
  await add(schema.oauthPostLoginTeamSelections, { sessionId: session.id, teamId });
  await add(schema.oauthClient, {
    id: `client-${tag}`,
    clientId: `client-${tag}`,
    redirectUris: [],
  });
  const refresh = await add(schema.oauthRefreshToken, {
    id: `refresh-${tag}`,
    token: `refresh-${tag}`,
    clientId: `client-${tag}`,
    userId: org.userId,
    referenceId: teamId,
    scopes: [],
    expiresAt: now,
    createdAt: now,
  });
  await add(schema.oauthAccessToken, {
    id: `access-${tag}`,
    token: `access-${tag}`,
    clientId: `client-${tag}`,
    referenceId: teamId,
    refreshId: refresh.id,
    scopes: [],
    expiresAt: now,
    createdAt: now,
  });
  await add(schema.oauthConsent, {
    id: `consent-${tag}`,
    clientId: `client-${tag}`,
    userId: org.userId,
    referenceId: teamId,
    scopes: [],
    createdAt: now,
    updatedAt: now,
  });

  const form = await add(schema.signupForms, { teamId, name: `Form ${tag}` });
  await add(schema.signupConfirmations, {
    formId: form.id,
    token: `confirm-${tag}`,
    email: `pending@${tag}.test`,
    expiresAt: now,
  });
  await tdb
    .update(schema.settings)
    .set({ webHandle: `web-${tag}`, webTitle: `Web ${tag}`, webSignupFormId: form.id })
    .where(eq(schema.settings.teamId, teamId));
  await add(schema.sendingDomains, {
    organizationId: org.organization.id,
    teamId,
    domain: `mail.${tag}.test`,
    challengeTokenHash: "none",
    status: "revoked",
  });
  await add(schema.emailTemplates, {
    teamId,
    title: `Template ${tag}`,
    content: emailContent({ text: tag }),
  });
  await add(schema.segments, { teamId, name: `Segment ${tag}`, filter: {} });
  await add(schema.eventDefinitions, {
    teamId,
    name: `event_${tag}`,
    origin: "manual",
  });
  const media = await add(schema.media, {
    teamId,
    mediaLitId: `media-${tag}`,
    url: `https://cdn.test/media-${tag}`,
  });
  const reputation = await add(schema.reputationConnections, {
    teamId,
    provider: "google_postmaster",
    encryptedSecret: `secret-${tag}`,
    accountLabel: `google@${tag}.test`,
  });
  await add(schema.reputationDailyStats, {
    connectionId: reputation.id,
    subject: `${tag}.test`,
    day: "2026-12-01",
  });

  // The team's own ESP, with its webhooks.
  const ownEsp = await add(schema.espConfigs, {
    ownerScope: "team",
    teamId,
    name: `Own ${tag}`,
    host: `smtp.${tag}.test`,
    username: `smtp@${tag}.test`,
    encryptedSecret: `secret-${tag}`,
    fromEmail: `news@${tag}.test`,
    status: "active",
  });
  await tdb
    .update(schema.teamDeliverySettings)
    .set({ defaultSource: "team", defaultTeamEspConfigId: ownEsp.id })
    .where(eq(schema.teamDeliverySettings.teamId, teamId));
  const ownConnection = await add(schema.espFeedbackConnections, {
    ownerScope: "team",
    teamId,
    espConfigId: ownEsp.id,
    provider: "postmark",
    encryptedCredentials: `secret-${tag}`,
    status: "active",
  });

  const sequence = await add(schema.sequences, {
    teamId,
    type: "broadcast",
    title: `Broadcast ${tag}`,
    status: "completed",
    deliverySourceType: "organization",
    outboxId: org.esp.id,
    espGrantId: grant.id,
  });
  const email = await add(schema.sequenceEmails, {
    sequenceId: sequence.id,
    subject: `Subject ${tag}`,
    content: emailContent({ text: tag }),
  });
  const version = await add(schema.emailContentVersions, {
    teamId,
    sequenceEmailId: email.id,
    contentHash: "hash",
    subject: `Subject ${tag}`,
    content: emailContent({ text: tag }),
  });
  await add(schema.mediaReferences, {
    teamId,
    mediaId: media.id,
    resourceType: "SEQUENCE_EMAIL",
    resourceInternalId: email.id,
    resourcePublicId: email.emailId,
  });
  await add(schema.rules, { teamId, event: "tag:added", sequenceId: sequence.id });
  await add(schema.abuseFlags, {
    organizationId: org.organization.id,
    teamId,
    kind: "content",
    severity: "medium",
    reason: "Email held for review before sending",
    details: { emailId: email.emailId, subject: `Subject ${tag}`, reasons: [tag] },
    sequenceEmailId: email.id,
  });
  await add(schema.teamSendingControls, { teamId, status: "warned" });
  await add(schema.sharedEspSendingControls, {
    organizationId: org.organization.id,
    espConfigId: org.esp.id,
    teamId,
    status: "warned",
  });

  const messages: (typeof schema.outboundMessages.$inferSelect)[] = [];
  for (const address of [`learner@${tag}.test`, SHARED]) {
    const contact = await add(schema.contacts, {
      teamId,
      email: address,
      name: `Learner ${tag}`,
      unsubscribeToken: `unsub-${tag}-${address}`,
    });
    const contactId = contact.id;
    await add(schema.contactCustomFieldValues, {
      teamId,
      contactId,
      key: "k",
      valueType: "string",
      valueText: tag,
    });
    await add(schema.contactConsentEvents, {
      teamId,
      contactId,
      action: "opt_in",
      channel: "api",
      actorType: "api_key",
      wording: tag,
    });
    const event = await add(schema.contactEvents, {
      teamId,
      contactId,
      name: `event_${tag}`,
      properties: { tag },
      occurredAt: now,
      triggers: false,
      source: "api",
    });
    await add(schema.contactEventMatches, {
      contactEventId: event.id,
      sequenceId: sequence.id,
    });
    await add(schema.ongoingSequences, {
      teamId,
      sequenceId: sequence.id,
      contactId,
      nextEmailScheduledTime: Date.now(),
    });
    await add(schema.sequenceEntries, {
      sequenceId: sequence.id,
      contactId,
      firstEnteredAt: now,
      lastEnteredAt: now,
    });
    const delivery = await add(schema.emailDeliveries, {
      teamId,
      sequenceId: sequence.id,
      contactId,
      emailId: email.id,
      contentVersionId: version.id,
    });
    await add(schema.emailEvents, {
      teamId,
      sequenceId: sequence.id,
      contactId,
      emailId: email.id,
      action: "click",
      link: `https://${tag}.test`,
    });

    /** A ledger row, accepted by the ESP, with its delivery event. */
    const send = async (
      values: Partial<typeof schema.outboundMessages.$inferInsert> & {
        connectionId: string;
      },
    ) => {
      const { connectionId, ...rest } = values;
      const message = await add(schema.outboundMessages, {
        teamId,
        deliverySourceType: "organization",
        espConfigId: org.esp.id,
        espGrantId: grant.id,
        feedbackConnectionId: connectionId,
        sourceType: "campaign",
        recipientEmail: address,
        normalizedRecipient: address,
        provider: "ses",
        providerMessageId: `ses-${tag[0]}-${address === SHARED ? "shared" : "own"}`,
        rfcMessageId: `<${tag}-${messages.length}@sendlit.test>`,
        submissionKey: `${tag}-${messages.length}`,
        deliveryStatus: "accepted",
        acceptedAt: now,
        ...rest,
      });
      messages.push(message);
      const receipt = await add(schema.espWebhookReceipts, {
        connectionId,
        teamId: rest.deliverySourceType === "team" ? teamId : null,
        provider: "ses",
        bodySha256: "sha",
        encryptedPayload: `payload-${tag}-${address}`,
        safeHeaders: { tag },
        status: "processed",
      });
      const deliveryEvent = await add(schema.emailDeliveryEvents, {
        receiptId: receipt.id,
        connectionId,
        teamId,
        outboundMessageId: message.id,
        provider: "ses",
        providerEventKey: `${tag}-${messages.length}`,
        recipientEmail: address,
        normalizedRecipient: address,
        eventType: "delivered",
        reason: `250 <${address}> ok`,
        occurredAt: now,
        receivedAt: now,
      });
      return { message, deliveryEvent };
    };

    const campaign = await send({
      connectionId: org.connection.id,
      campaignDeliveryId: delivery.id,
    });
    await send({
      connectionId: ownConnection.id,
      deliverySourceType: "team",
      espConfigId: ownEsp.id,
      espGrantId: null,
      provider: "postmark",
    });
    const transactional = await add(schema.transactionalEmails, {
      teamId,
      deliverySourceType: "organization",
      outboxId: org.esp.id,
      espGrantId: grant.id,
      toEmail: address,
      subject: `Receipt ${tag}`,
      html: tag,
      contactId,
      status: "queued",
    });
    const [queued] = await tdb
      .insert(schema.outboundMessages)
      .values({
        teamId,
        deliverySourceType: "organization",
        espConfigId: org.esp.id,
        espGrantId: grant.id,
        sourceType: "transactional",
        transactionalEmailId: transactional.id,
        recipientEmail: address,
        normalizedRecipient: address,
        createdAt: new Date(now.getTime() - 30 * 86_400_000),
      })
      .returning();
    await reserveOrganizationQuotaForOutbound({
      outboundMessageId: queued.id,
      grantId: grant.id,
    });
    await add(schema.mailDispatchOutbox, {
      outboundMessageId: queued.id,
      queueName: "mail",
      jobName: "transactional",
      lastError: tag,
    });
    const suppression = await add(schema.emailSuppressions, {
      teamId,
      recipientEmail: address,
      normalizedRecipient: address,
      recipientHash: hashRecipient(address),
      hashKeyVersion: 1,
      reason: "complaint",
      sourceEventId: campaign.deliveryEvent.id,
    });
    await add(schema.emailSuppressionActions, {
      teamId,
      suppressionId: suppression.id,
      sourceEventId: campaign.deliveryEvent.id,
      action: "created",
      actorType: "system",
      explanation: tag,
    });
  }
  await add(schema.organizationEspUsageBuckets, {
    bucketScope: "grant",
    organizationId: org.organization.id,
    grantId: grant.id,
    periodType: "month",
    periodStart: new Date("2020-01-01T00:00:00Z"),
    acceptedCount: 7,
  });
  return { ...team, grantId: grant.id, messages };
}

function call(method: string, path: string, body?: unknown) {
  return requestApp(app, `/provisioning/teams${path}`, {
    method,
    ...(body
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
}

/** Skips the settle time, then runs what is due. */
async function finishPurges() {
  await tdb.update(schema.teamPurges).set({ nextAttemptAt: new Date(Date.now() - 1) });
  await runDueTeamPurges();
}

let org: Org;

beforeEach(async () => {
  await truncateAll(tdb);
  for (const table of [
    schema.abuseFlags,
    schema.oauthAccessToken,
    schema.oauthRefreshToken,
    schema.oauthConsent,
    schema.oauthClient,
    schema.session,
  ]) {
    await tdb.delete(table);
  }
  removedJobs.mockClear();
  deleteMedia.mockReset().mockResolvedValue(undefined);
  captureError.mockClear();
  org = await seedOrganization("org-one");
  authState.organizationId = org.organization.id;
  authState.kind = "organization_key";
  authState.scopes = ["teams:purge", "teams:read", "teams:manage", "teams:provision"];
});

describe("purging a provisioned team", () => {
  it("erases every trace of the team and leaves the other teams as they were", async () => {
    const gone = await seedTeam(org, "alpha");
    const sibling = await seedTeam(org, "bravo");
    const otherOrg = await seedOrganization("org-two");
    const stranger = await seedTeam(otherOrg, "charlie");
    // Guards the test itself: a new table with team data must be seeded here
    // and handled by the purge.
    const before = await dump();
    const holdsTeamData = tables.filter((table) =>
      getTableConfig(table).columns.some((column) => column.name === "team_id"),
    );
    for (const table of holdsTeamData) {
      if ([schema.teamPurges, schema.organizationAuditEvents].includes(table as any))
        continue;
      const rows = before.get(getTableName(table))!;
      expect({
        table: getTableName(table),
        seeded: rows.some((row) => row.includes(gone.id)),
      }).toEqual({ table: getTableName(table), seeded: true });
    }

    const requested = await call("POST", `/${gone.teamId}/purge`, {
      externalId: "ext:alpha",
    });
    expect(requested.status).toBe(202);
    await finishPurges();
    expect(captureError).not.toHaveBeenCalled();
    const done = await call("GET", `/${gone.teamId}/purge`);
    expect(done.json()).toMatchObject({
      teamId: gone.teamId,
      externalId: "ext:alpha",
      status: "completed",
    });

    const after = await dump();
    // Its own words are left only where the organization's records name the
    // external id.
    const traces = rowsWith(after, "alpha").filter(
      (row) => !/^(team_purges|organization_audit_events) /.test(row),
    );
    // The OAuth client and browser session belong to a person, not the team.
    expect(traces.filter((row) => !/^(oauth_client|session) /.test(row))).toEqual([]);
    const kept = [...after]
      .filter(([, rows]) => rows.some((row) => row.includes(gone.id)))
      .map(([table]) => table);
    expect(kept.sort()).toEqual([
      "abuse_flags",
      "esp_config_team_grants",
      "organization_audit_events",
      "outbound_messages",
      "shared_esp_sending_controls",
      "team_purges",
      "team_sending_controls",
      "teams",
    ]);

    // Everyone else's rows are byte for byte what they were, including the
    // recipient all three teams mail.
    for (const other of [sibling, stranger]) {
      const theirs = rowsWith(before, other.id);
      expect(theirs.length).toBeGreaterThan(40);
      expect(rowsWith(after, other.id)).toEqual(theirs);
    }
    const sharedBefore = rowsWith(before, SHARED).filter(
      (row) => !row.includes(gone.id) && !row.includes("alpha"),
    );
    expect(rowsWith(after, SHARED)).toEqual(sharedBefore);
    expect(deleteMedia.mock.calls.map(([id]) => id)).toEqual(["media-alpha"]);
    const dispatches = before
      .get("mail_dispatch_outbox")!
      .map((row) => JSON.parse(row))
      .filter((row) => row.lastError === "alpha");
    expect(removedJobs.mock.calls.flat(2)).toEqual(
      expect.arrayContaining(dispatches.map((row) => row.dispatchId)),
    );
  });

  it("keeps the organization's sends and quota, and releases only unsent reservations", async () => {
    const gone = await seedTeam(org, "alpha");
    await seedTeam(org, "bravo");
    const organizationId = org.organization.id;
    const sends = (await usageForOrganization(organizationId)).monthlySends;
    const activity = await getOrganizationMailActivity(organizationId, 7);
    const quota = await getOrganizationQuotaUsage(organizationId);
    expect(sends).toBe(8);
    expect(quota.month).toMatchObject({ accepted: 0, reserved: 4 });

    await call("POST", `/${gone.teamId}/purge`, { externalId: "ext:alpha" });
    await finishPurges();

    expect((await usageForOrganization(organizationId)).monthlySends).toBe(sends);
    const later = await getOrganizationMailActivity(organizationId, 7);
    expect(later.totals).toEqual(activity.totals);
    expect(later.teams.map((team) => team.externalId)).toEqual(["ext:bravo"]);
    expect((await getOrganizationQuotaUsage(organizationId)).month).toMatchObject({
      accepted: 0,
      reserved: 2,
    });
    const buckets = await tdb
      .select()
      .from(schema.organizationEspUsageBuckets)
      .where(eq(schema.organizationEspUsageBuckets.grantId, gone.grantId));
    expect(buckets.some((bucket) => bucket.acceptedCount === 7)).toBe(true);
  });

  it("hides the team at once and frees its external id for a new, empty team", async () => {
    const gone = await seedTeam(org, "alpha");
    await call("POST", `/${gone.teamId}/purge`, { externalId: "ext:alpha" });

    for (const [method, path] of [
      ["GET", ""],
      ["DELETE", ""],
      ["POST", "/suspend"],
      ["GET", "/sending-domain"],
    ]) {
      expect((await call(method, `/${gone.teamId}${path}`)).status).toBe(404);
    }
    expect(await listTeamsForOrganization(org.organization.id)).toEqual([]);
    expect((await tdb.select().from(schema.teamApiKeys)).length).toBe(0);

    const again = await call("POST", "", { externalId: "ext:alpha", name: "New" });
    expect(again.json()).toMatchObject({ created: true });
    const fresh = again.json().teamId;
    expect(fresh).not.toBe(gone.teamId);
    await finishPurges();
    expect((await call("GET", `/${fresh}`)).json()).toMatchObject({
      externalId: "ext:alpha",
      status: "active",
    });
  });

  it("answers the same when repeated, and purges an archived team", async () => {
    const gone = await seedTeam(org, "alpha");
    await archiveTeam(gone.id);
    await runDueTeamPurges();
    // Archiving alone never purges.
    expect((await tdb.select().from(schema.contacts)).length).toBe(2);
    expect((await call("GET", `/${gone.teamId}/purge`)).json()).toEqual({
      error: "team_purge_not_found",
    });

    const purge = () =>
      call("POST", `/${gone.teamId}/purge`, { externalId: "ext:alpha" });
    const [first, second] = [await purge(), await purge()];
    expect([first.status, second.status]).toEqual([202, 202]);
    expect(second.json()).toEqual(first.json());
    // Nothing is erased while a send could still be finishing.
    await runDueTeamPurges();
    expect((await tdb.select().from(schema.contacts)).length).toBe(2);
    await finishPurges();
    const third = await purge();
    expect(third.status).toBe(200);
    expect(third.json().status).toBe("completed");
    const purged = (await tdb.select().from(schema.organizationAuditEvents))
      .map((event) => event.action)
      .filter((action) => action.startsWith("team.purge"));
    expect(purged.sort()).toEqual(["team.purge_requested", "team.purged"]);
  });

  it("only purges a team this organization provisioned, with the right scope and external id", async () => {
    const team = await seedTeam(org, "alpha");
    const manual = await createTeam({
      organizationId: org.organization.id,
      name: "Made in the dashboard",
    });
    const otherOrg = await seedOrganization("org-two");
    const purge = (teamId: string, externalId = "ext:alpha") =>
      call("POST", `/${teamId}/purge`, { externalId });

    authState.scopes = ["teams:manage", "teams:read", "teams:provision"];
    expect((await purge(team.teamId)).status).toBe(403);
    expect((await call("GET", `/${team.teamId}/purge`)).status).toBe(403);
    authState.scopes = ["teams:purge"];
    authState.kind = "user";
    expect((await purge(team.teamId)).status).toBe(403);
    authState.kind = "organization_key";
    authState.organizationId = otherOrg.organization.id;
    expect((await purge(team.teamId)).json()).toEqual({ error: "team_not_found" });
    authState.organizationId = org.organization.id;
    expect((await purge(team.teamId, "ext:bravo")).json()).toEqual({
      error: "external_id_mismatch",
    });
    expect((await purge(manual.teamId)).json()).toEqual({
      error: "team_not_provisioned",
    });
    expect((await purge("team_unknown")).status).toBe(404);
    expect(await tdb.select().from(schema.teamPurges)).toEqual([]);
  });

  it("picks up where it failed", async () => {
    const gone = await seedTeam(org, "alpha");
    await call("POST", `/${gone.teamId}/purge`, { externalId: "ext:alpha" });
    removedJobs.mockRejectedValueOnce(new Error("redis_down"));
    await finishPurges();
    expect(captureError).toHaveBeenCalledTimes(1);
    const [failed] = await tdb.select().from(schema.teamPurges);
    expect(failed).toMatchObject({
      completedAt: null,
      leaseExpiresAt: null,
      attempts: 1,
    });
    expect(failed.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect((await call("GET", `/${gone.teamId}/purge`)).json().status).toBe(
      "in_progress",
    );

    await finishPurges();
    expect((await call("GET", `/${gone.teamId}/purge`)).json().status).toBe(
      "completed",
    );
    expect(rowsWith(await dump(), "learner@alpha.test")).toEqual([]);
  });
});

describe("webhooks that arrive after a purge", () => {
  async function purged() {
    const gone = await seedTeam(org, "alpha");
    const sibling = await seedTeam(org, "bravo");
    await call("POST", `/${gone.teamId}/purge`, { externalId: "ext:alpha" });
    await finishPurges();
    return { gone, sibling };
  }
  async function receive(provider: string, body: unknown) {
    const receipt = await createWebhookReceipt({
      connectionId: org.connection.id,
      teamId: null,
      provider,
      providerRequestId: null,
      rawBody: Buffer.from(JSON.stringify(body)),
      safeHeaders: { "x-learner": SHARED },
    });
    await processWebhookReceipt(receipt.id);
    const [row] = await tdb
      .select()
      .from(schema.espWebhookReceipts)
      .where(eq(schema.espWebhookReceipts.id, receipt.id));
    return row;
  }
  const complaint = (messageId: string, recipient: string) =>
    snsNotification({
      eventType: "Complaint",
      mail: { messageId, timestamp: new Date().toISOString(), tags: {} },
      complaint: {
        feedbackId: `fb-${messageId}`,
        timestamp: new Date().toISOString(),
        complainedRecipients: [{ emailAddress: recipient }],
      },
    });

  it("count towards the mailbox but store nothing about the recipient", async () => {
    const { gone } = await purged();
    const before = await dump();
    const receipt = await receive("ses", complaint("ses-a-shared", SHARED));
    expect(receipt).toMatchObject({
      status: "processed",
      encryptedPayload: null,
      safeHeaders: {},
    });
    expect(rowsWith(await dump(), SHARED)).toEqual(rowsWith(before, SHARED));
    const ledger = await tdb
      .select()
      .from(schema.outboundMessages)
      .where(eq(schema.outboundMessages.teamId, gone.id));
    expect(ledger.filter((row) => row.feedbackStatus === "complained").length).toBe(1);
  });

  it("are not blamed on another team that mails the same address", async () => {
    const { gone, sibling } = await purged();
    // Only the address to go on, and the purged team sent to it last.
    const [latest] = await tdb
      .select()
      .from(schema.outboundMessages)
      .where(
        eq(schema.outboundMessages.normalizedRecipient, purgedRecipientMarker(SHARED)),
      );
    expect(latest.teamId).toBe(gone.id);
    await tdb
      .update(schema.outboundMessages)
      .set({ createdAt: new Date(Date.now() + 1000) })
      .where(eq(schema.outboundMessages.id, latest.id));
    const before = rowsWith(await dump(), sibling.id);
    await receive("ses", complaint("ses-unknown", SHARED));
    expect(rowsWith(await dump(), sibling.id)).toEqual(before);
  });

  it("drop the address of an event no team can be found for", async () => {
    await receive("ses", complaint("ses-nobody", "nobody@people.test"));
    const [event] = await tdb.select().from(schema.emailDeliveryEvents);
    expect(event).toMatchObject({
      teamId: null,
      recipientEmail: null,
      normalizedRecipient: null,
      reason: null,
    });
  });

  it("clears the recipient hashes a week later", async () => {
    await purged();
    const hashed = async () =>
      (await tdb.select().from(schema.outboundMessages)).filter((row) =>
        row.normalizedRecipient.startsWith("purged:"),
      ).length;
    expect(await hashed()).toBe(2);
    expect(await clearPurgedRecipientHashes()).toBe(0);
    const later = new Date(Date.now() + 8 * 86_400_000);
    while ((await clearPurgedRecipientHashes(later)) > 0);
    expect(await hashed()).toBe(0);
  });
});
