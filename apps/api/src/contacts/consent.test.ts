import { beforeEach, describe, expect, it, mock } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});
mock.module("../automation/fire-event", () => ({ fireEvent: async () => undefined }));

const { eq, sql } = await import("drizzle-orm");
const { db } = await import("../db/client");
const { contactConsentEvents, contacts } = await import("../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
const { addOrStrengthenSuppression } = await import(
  "../delivery-feedback/suppression-queries"
);
const { listConsentEvents } = await import("./consent");
const { consentContextFor, requestConsentContext } = await import("./consent-context");
const { createContact, deleteContact, updateContact } = await import("./queries");
const { deleteContactRows } = await import("./bulk-delete");
const { ImportError, importContacts } = await import("./import");
const { exportContactsCsv } = await import("./export");
type TestDb = import("../test/db").TestDb;

const tdb = db as unknown as TestDb;

beforeEach(async () => {
  await truncateAll(tdb);
});

const apiKey = { authKind: "team_key", apiKeyId: "tak_courselit" };

describe("consent context", () => {
  it("tells the dashboard, the API, MCP and the person apart", () => {
    expect(
      requestConsentContext({ authKind: "session", user: { id: "user-1" } }),
    ).toMatchObject({
      channel: "dashboard",
      actorType: "member",
      actorUserId: "user-1",
    });
    expect(
      requestConsentContext({ authKind: "team_key", apiKeyId: "tak_1" }),
    ).toMatchObject({
      channel: "api",
      actorType: "api_key",
      apiKeyId: "tak_1",
      reaffirmed: false,
    });
    expect(
      consentContextFor({ authKind: "oauth", userId: "user-2" }, "mcp"),
    ).toMatchObject({ channel: "mcp", actorType: "member", actorUserId: "user-2" });
    // A client app says the person ticked the box; the key is still kept.
    expect(
      consentContextFor(apiKey, "rest", {
        actor: "contact",
        source: "checkout",
        wording: "Send me news",
        consentedAt: "2026-01-02T03:04:05.000Z",
      }),
    ).toMatchObject({
      channel: "api",
      actorType: "contact",
      apiKeyId: "tak_courselit",
      source: "checkout",
      wording: "Send me news",
      consentedAt: new Date("2026-01-02T03:04:05.000Z"),
      reaffirmed: true,
    });
  });
});

describe("consent history", () => {
  it("records a client app's opt-in when it creates a contact", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const contact = await createContact({
      teamId: team.id,
      email: "learner@example.com",
      consent: consentContextFor(apiKey, "rest", {
        source: "storefront_signup",
        wording: "Email me about new courses",
        actor: "contact",
        externalActorId: "courselit-user-1",
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0",
      }),
    });

    const [event] = await listConsentEvents(team.id, contact.id);
    expect(event).toMatchObject({
      action: "opt_in",
      channel: "api",
      source: "storefront_signup",
      wording: "Email me about new courses",
      actorType: "contact",
      apiKeyId: "tak_courselit",
      externalActorId: "courselit-user-1",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0",
      consentedAt: null,
    });
    expect(event.consentEventId).toStartWith("cev_");

    // Find-or-create: an existing contact gets no new event.
    await createContact({
      teamId: team.id,
      email: "learner@example.com",
      consent: consentContextFor(apiKey, "rest"),
    });
    expect(await listConsentEvents(team.id, contact.id)).toHaveLength(1);
  });

  it("adds someone who hasn't opted in unsubscribed, with no consent event", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const contact = await createContact({
      teamId: team.id,
      email: "customer@example.com",
      subscribed: false,
      consent: consentContextFor(apiKey, "rest"),
    });

    expect(contact.subscribed).toBe(false);
    expect(await listConsentEvents(team.id, contact.id)).toEqual([]);

    // Their later opt-in is the first record.
    await updateContact(
      team.id,
      contact.contactId,
      { subscribed: true },
      consentContextFor(apiKey, "rest", {
        source: "learner_profile",
        actor: "contact",
      }),
    );
    const history = await listConsentEvents(team.id, contact.id);
    expect(history.map((event) => [event.action, event.source])).toEqual([
      ["opt_in", "learner_profile"],
    ]);
  });

  it("records each change of subscription, in order, and nothing else", async () => {
    const { team, account, contact } = await seedTeamAndContact(tdb);
    const member = requestConsentContext({
      authKind: "session",
      user: { id: account.id },
    });

    await updateContact(team.id, contact.contactId, { name: "Ada" }, member);
    expect(await listConsentEvents(team.id, contact.id)).toHaveLength(0);

    await updateContact(team.id, contact.contactId, { subscribed: false }, member);
    // Unchanged and not re-affirmed: nothing to record.
    await updateContact(team.id, contact.contactId, { subscribed: false }, member);
    await updateContact(
      team.id,
      contact.contactId,
      { subscribed: true },
      consentContextFor(apiKey, "rest", { source: "checkout", actor: "contact" }),
    );
    // Re-affirmed with consent details: recorded although unchanged.
    await updateContact(
      team.id,
      contact.contactId,
      { subscribed: true },
      consentContextFor(apiKey, "rest", { source: "checkout", wording: "Yes, news" }),
    );

    const history = await listConsentEvents(team.id, contact.id);
    expect(
      history.map((event) => [event.action, event.channel, event.actorType]),
    ).toEqual([
      ["opt_in", "api", "api_key"],
      ["opt_in", "api", "contact"],
      ["opt_out", "dashboard", "member"],
    ]);
    expect(history[2].actorUserId).toBe(account.id);
    const [row] = await tdb.select().from(contacts).where(eq(contacts.id, contact.id));
    expect(row.subscribed).toBe(true);
  });

  it("refuses a subscription change without a consent context", async () => {
    const { team, contact } = await seedTeamAndContact(tdb);
    await expect(
      updateContact(team.id, contact.contactId, { subscribed: false }, null),
    ).rejects.toThrow("consent_context_required");
    const [row] = await tdb.select().from(contacts).where(eq(contacts.id, contact.id));
    expect(row.subscribed).toBe(true);
  });

  it("records the unsubscribe link and one-click unsubscribes as the person's own", async () => {
    const { team, contact } = await seedTeamAndContact(tdb);
    await updateContact(
      team.id,
      contact.contactId,
      { subscribed: false },
      {
        channel: "unsubscribe_link",
        actorType: "contact",
        ipAddress: "198.51.100.4",
        userAgent: "Firefox",
      },
    );
    expect(await listConsentEvents(team.id, contact.id)).toEqual([
      expect.objectContaining({
        action: "opt_out",
        channel: "unsubscribe_link",
        actorType: "contact",
        ipAddress: "198.51.100.4",
      }),
    ]);
  });

  it("records complaints as opt-outs and bounces as suppressions", async () => {
    const { team, contact } = await seedTeamAndContact(tdb);
    const bounced = await createContact({
      teamId: team.id,
      email: "gone@example.com",
      consent: consentContextFor(apiKey, "rest"),
    });

    await addOrStrengthenSuppression({
      teamId: team.id,
      recipientEmail: contact.email,
      reason: "complaint",
      actorType: "system",
    });
    await addOrStrengthenSuppression({
      teamId: team.id,
      recipientEmail: "gone@example.com",
      reason: "hard_bounce",
      actorType: "system",
    });
    // A repeat signal changes nothing, so it isn't recorded again.
    await addOrStrengthenSuppression({
      teamId: team.id,
      recipientEmail: "gone@example.com",
      reason: "hard_bounce",
      actorType: "system",
    });

    expect(await listConsentEvents(team.id, contact.id)).toEqual([
      expect.objectContaining({
        action: "opt_out",
        channel: "suppression",
        source: "complaint",
        actorType: "system",
      }),
    ]);
    const bounceHistory = await listConsentEvents(team.id, bounced.id);
    expect(bounceHistory.map((event) => [event.action, event.source])).toEqual([
      ["suppressed", "hard_bounce"],
      ["opt_in", null],
    ]);
    const [row] = await tdb.select().from(contacts).where(eq(contacts.id, bounced.id));
    expect(row.subscribed).toBe(true);
  });

  it("doesn't leak one team's history to another", async () => {
    const one = await seedTeamAndContact(tdb);
    const two = await seedTeamAndContact(tdb);
    await updateContact(
      one.team.id,
      one.contact.contactId,
      { subscribed: false },
      consentContextFor(apiKey, "rest"),
    );
    expect(await listConsentEvents(one.team.id, one.contact.id)).toHaveLength(1);
    expect(await listConsentEvents(two.team.id, one.contact.id)).toEqual([]);
    // Another team's key can't change (or record on) this contact.
    expect(
      await updateContact(
        two.team.id,
        one.contact.contactId,
        { subscribed: true },
        consentContextFor(apiKey, "rest"),
      ),
    ).toBeNull();
    expect(await listConsentEvents(one.team.id, one.contact.id)).toHaveLength(1);
  });

  it("is deleted with the contact, one at a time or in bulk", async () => {
    const { team, contact } = await seedTeamAndContact(tdb);
    const other = await createContact({
      teamId: team.id,
      email: "other@example.com",
      consent: consentContextFor(apiKey, "rest"),
    });
    await updateContact(
      team.id,
      contact.contactId,
      { subscribed: false },
      consentContextFor(apiKey, "rest"),
    );

    await deleteContact(team.id, contact.contactId);
    await deleteContactRows(team.id, [
      { id: other.id, email: other.email, subscribed: other.subscribed },
    ]);

    const [left] = await tdb
      .select({ value: sql<number>`count(*)::int` })
      .from(contactConsentEvents)
      .where(eq(contactConsentEvents.teamId, team.id));
    expect(left.value).toBe(0);
  });

  it("marks contacts from before consent records without inventing history", async () => {
    const { team, contact } = await seedTeamAndContact(tdb);
    const [unsubscribed] = await tdb
      .insert(contacts)
      .values({
        teamId: team.id,
        email: "old@example.com",
        subscribed: false,
        unsubscribeToken: "token-old",
      })
      .returning();
    const migration = readFileSync(
      path.resolve(import.meta.dir, "../../drizzle/0037_contact_consent_events.sql"),
      "utf8",
    );
    const backfill = migration.slice(migration.indexOf("INSERT INTO"));
    await tdb.execute(sql.raw(backfill));

    expect(await listConsentEvents(team.id, contact.id)).toEqual([
      expect.objectContaining({
        action: "opt_in",
        channel: "pre_tracking",
        actorType: "system",
        source: null,
        wording: null,
        consentedAt: null,
      }),
    ]);
    expect(await listConsentEvents(team.id, unsubscribed.id)).toEqual([
      expect.objectContaining({ action: "opt_out", channel: "pre_tracking" }),
    ]);
  });
});

describe("import consent", () => {
  it("requires the importer's confirmation to import anyone subscribed", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const actor = requestConsentContext({ authKind: "team_key", apiKeyId: "tak_1" });

    await expect(
      importContacts({
        teamId: team.id,
        contacts: [{ email: "new@example.com" }],
        actor,
      }),
    ).rejects.toBeInstanceOf(ImportError);
    const created = await tdb
      .select()
      .from(contacts)
      .where(eq(contacts.email, "new@example.com"));
    expect(created).toHaveLength(0);

    // Nobody subscribed: nothing to confirm.
    const result = await importContacts({
      teamId: team.id,
      contacts: [{ email: "gone@example.com", status: "unsubscribed" }],
      actor,
    });
    expect(result.created).toBe(1);
  });

  it("records the import, its confirmation, the importer and the claimed opt-in time", async () => {
    const { team, account, contact } = await seedTeamAndContact(tdb);
    const actor = requestConsentContext({
      authKind: "session",
      user: { id: account.id },
    });

    const result = await importContacts({
      teamId: team.id,
      contacts: [
        { email: "fan@example.com", optedInAt: "2024-05-06T07:08:09Z" },
        { email: "left@example.com", status: "unsubscribed" },
        { email: contact.email, status: "unsubscribed" },
      ],
      consentConfirmed: true,
      consent: { source: "mailchimp", wording: "Join our list" },
      actor,
      userId: account.id,
    });
    expect(result.importId).toStartWith("imp_");

    const [fan] = await tdb
      .select()
      .from(contacts)
      .where(eq(contacts.email, "fan@example.com"));
    expect(fan.createdAt?.toISOString()).toBe("2024-05-06T07:08:09.000Z");
    expect(await listConsentEvents(team.id, fan.id)).toEqual([
      expect.objectContaining({
        action: "opt_in",
        channel: "import",
        importId: result.importId,
        importConfirmed: true,
        source: "mailchimp",
        wording: "Join our list",
        consentedAt: "2024-05-06T07:08:09.000Z",
        actorType: "member",
        actorUserId: account.id,
      }),
    ]);

    const [left] = await tdb
      .select()
      .from(contacts)
      .where(eq(contacts.email, "left@example.com"));
    expect(await listConsentEvents(team.id, left.id)).toEqual([
      expect.objectContaining({
        action: "opt_out",
        channel: "import",
        importId: result.importId,
        importConfirmed: null,
        wording: null,
      }),
    ]);
    // An existing contact the import unsubscribes.
    expect(await listConsentEvents(team.id, contact.id)).toEqual([
      expect.objectContaining({ action: "opt_out", importId: result.importId }),
    ]);
  });
});

describe("export", () => {
  it("includes each contact's latest opt-in", async () => {
    const { team } = await seedTeamAndContact(tdb, {
      contact: { email: "a@example.com" },
    });
    await createContact({
      teamId: team.id,
      email: "b@example.com",
      consent: consentContextFor(apiKey, "rest", {
        source: "checkout",
        wording: "Send me news",
        consentedAt: "2025-01-01T00:00:00.000Z",
      }),
    });

    const { csv } = await exportContactsCsv({ teamId: team.id });
    const [header, ...lines] = csv.trim().split("\r\n");
    expect(header).toContain(
      "suppression_reason,opted_in_at,consent_channel,consent_source,consent_wording",
    );
    const b = lines.find((line) => line.startsWith("b@example.com"));
    expect(b).toContain("2025-01-01T00:00:00.000Z,api,checkout,Send me news");
    const a = lines.find((line) => line.startsWith("a@example.com"));
    expect(a).toContain(",,,,");
  });
});
