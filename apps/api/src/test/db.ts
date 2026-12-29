import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "../db/schema";

const migrationsFolder = path.resolve(import.meta.dir, "../../drizzle");
const lockfile = path.resolve(import.meta.dir, "../../../../bun.lock");
const cacheFolder = path.resolve(import.meta.dir, "../../node_modules/.cache/test-db");

/** The postal address every seeded team has. */
export const TEST_POSTAL_ADDRESS = {
  line1: "1 Test St",
  city: "Testville",
  country: "US",
};

/**
 * An in-memory Postgres (PGlite) with the real drizzle migrations applied, so
 * tests exercise actual query semantics — unique indexes, `onConflictDoNothing`,
 * `jsonb_set`, FK cascades — instead of mocked query builders.
 *
 * Use it from a test file by mocking the app's db client module before
 * loading anything that imports it:
 *
 *   mock.module("../db/client", async () => {
 *     const { makeTestDb } = await import("../test/db");
 *     return { db: await makeTestDb() };
 *   });
 *   const { db } = await import("../db/client");
 *
 * Every module that imports `db` from `db/client` (queries, team/contacts
 * helpers, the code under test, and the test itself) then shares this instance.
 */
export type TestDb = Awaited<ReturnType<typeof makeTestDb>>;

export async function makeTestDb() {
  const client = new PGlite({ loadDataDir: await migratedDataDir() });
  return drizzle(client, { schema });
}

/**
 * A PGlite data directory with every migration applied. Migrating takes
 * seconds and each test file runs in its own process, so the first one to need
 * it saves it to disk and the others load the copy. The file name is a hash of
 * the migrations and the lockfile, so changing either makes a new one.
 */
async function migratedDataDir(): Promise<Blob> {
  const key = createHash("sha256");
  for (const name of (await readdir(migrationsFolder, { recursive: true })).sort()) {
    if (!name.endsWith(".sql") && !name.endsWith("_journal.json")) continue;
    key.update(name).update(await readFile(path.join(migrationsFolder, name)));
  }
  // The lockfile stands for PGlite's version: a dump only loads in the same one.
  key.update(await readFile(lockfile));
  const file = path.join(cacheFolder, `${key.digest("hex")}.tar`);

  const cached = await readFile(file).catch(() => null);
  if (cached) return new Blob([new Uint8Array(cached)]);

  const client = new PGlite();
  let dump: Blob;
  try {
    await migrate(drizzle(client), { migrationsFolder });
    // Without it, every load would replay the migrations from the WAL.
    await client.exec("CHECKPOINT");
    dump = await client.dumpDataDir("none");
  } finally {
    await client.close();
  }

  await mkdir(cacheFolder, { recursive: true });
  // Renamed into place, so a test process never reads a half-written file.
  const partial = `${file}.${randomUUID()}`;
  await writeFile(partial, new Uint8Array(await dump.arrayBuffer()));
  await rename(partial, file);
  for (const name of await readdir(cacheFolder)) {
    const old = path.join(cacheFolder, name);
    if (old === file) continue;
    const age =
      Date.now() - ((await stat(old).catch(() => null))?.mtimeMs ?? Date.now());
    if (age > 60 * 60 * 1000) await rm(old, { force: true });
  }
  return dump;
}

/** Deletes all rows from every table, in FK-safe order. Call in `beforeEach`
 * so tests within a file (which share one PGlite instance) stay independent. */
export async function truncateAll(db: Awaited<ReturnType<typeof makeTestDb>>) {
  // teams cascades to contacts, sequences, rules, ongoing_sequences,
  // email_deliveries, team_members, api_keys; sequences cascades to
  // sequence_emails.
  await db.delete(schema.mailDispatchOutbox);
  await db.delete(schema.verification);
  await db.delete(schema.planSendReservations);
  await db.delete(schema.planSendUsageBuckets);
  await db.delete(schema.organizationEspQuotaReservations);
  await db.delete(schema.outboundMessages);
  await db.delete(schema.transactionalEmails);
  await db.delete(schema.emailDeliveryEvents);
  await db.delete(schema.emailDeliveries);
  await db.delete(schema.ongoingSequences);
  await db.delete(schema.rules);
  await db.delete(schema.sequenceEmails);
  await db.delete(schema.sequences);
  await db.delete(schema.espWebhookReceipts);
  await db.delete(schema.espFeedbackConnections);
  await db.delete(schema.organizationEspUsageBuckets);
  await db.delete(schema.espConfigTeamGrants);
  await db.delete(schema.sendingDomains);
  await db.delete(schema.teamDeliverySettings);
  await db.delete(schema.teamSendingControls);
  await db.delete(schema.sharedEspSendingControls);
  // A policy may point at an organization ESP; clear the reference before
  // truncating ESP rows to preserve the composite foreign-key invariant.
  await db.delete(schema.organizationDeliveryPolicies);
  await db.delete(schema.espConfigs);
  await db.delete(schema.teamPurges);
  await db.delete(schema.teams);
  await db.delete(schema.trialClaims);
  await db.delete(schema.organizationPlanPolicies);
  await db.delete(schema.billingReconciliationJobs);
  await db.delete(schema.billingPlanChangeAttempts);
  await db.delete(schema.billingPlanStates);
  // A subscription references the checkout it came from.
  await db.delete(schema.billingSubscriptions);
  await db.delete(schema.billingCheckoutAttempts);
  await db.delete(schema.billingWebhookEvents);
  await db.delete(schema.billingCatalogRevisionItems);
  await db.delete(schema.billingCatalogRevisions);
  await db.delete(schema.billingPriceEntries);
  await db.delete(schema.billingProviderCustomers);
  await db.delete(schema.organizationApiKeys);
  await db.delete(schema.organizationAuditEvents);
  await db.delete(schema.organizationMembers);
  await db.delete(schema.organizations);
  await db.delete(schema.user);
}

/** Inserts a Better Auth user with a unique id and email. */
export async function seedUser(
  db: TestDb,
  values: Partial<typeof schema.user.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.user)
    .values({
      id: crypto.randomUUID(),
      name: "Test owner",
      email: `user-${crypto.randomUUID()}@example.com`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...values,
    })
    .returning();
  return row;
}

/**
 * Seeds the minimal object graph most automation tests need: a Better Auth
 * user, organization, team (with a team-owned default ESP), and one contact.
 * Individual tests add sequences /
 * emails / ongoing rows on top.
 */
export async function seedTeamAndContact(
  db: Awaited<ReturnType<typeof makeTestDb>>,
  overrides: {
    account?: Partial<typeof schema.user.$inferInsert>;
    team?: Partial<typeof schema.teams.$inferInsert>;
    contact?: Partial<typeof schema.contacts.$inferInsert>;
    espConfig?: Partial<typeof schema.espConfigs.$inferInsert>;
    settings?: Partial<typeof schema.settings.$inferInsert>;
  } = {},
) {
  const account = await seedUser(db, overrides.account);

  const [organization] = await db
    .insert(schema.organizations)
    .values({ name: "Test organization" })
    .returning();
  await db.insert(schema.organizationMembers).values({
    organizationId: organization.id,
    userId: account.id,
    role: "owner",
  });
  await db.insert(schema.organizationDeliveryPolicies).values({
    organizationId: organization.id,
  });
  await db.insert(schema.organizationPlanPolicies).values({
    organizationId: organization.id,
  });
  await db.insert(schema.billingPlanStates).values({
    billableEntityId: organization.id,
  });

  const [team] = await db
    .insert(schema.teams)
    .values({
      name: "Test team",
      organizationId: organization.id,
      ...overrides.team,
    })
    .returning();

  const [esp] = await db
    .insert(schema.espConfigs)
    .values({
      ownerScope: "team",
      teamId: team.id,
      name: "Default ESP",
      host: "smtp.example.com",
      fromName: "Test Sender",
      fromEmail: "sender@example.com",
      status: "active",
      ...overrides.espConfig,
    })
    .returning();
  await db.insert(schema.teamDeliverySettings).values({
    teamId: team.id,
    defaultSource: "team",
    defaultTeamEspConfigId: esp.id,
  });

  await db.insert(schema.teamMembers).values({
    teamId: team.id,
    userId: account.id,
    role: "admin",
  });

  await db.insert(schema.settings).values({
    teamId: team.id,
    postalAddress: TEST_POSTAL_ADDRESS,
    ...overrides.settings,
  });

  const [contact] = await db
    .insert(schema.contacts)
    .values({
      teamId: team.id,
      // Not a reserved test domain: those skip sending (`isTestAddress`).
      email: `reader-${crypto.randomUUID()}@inbox.sendlit.app`,
      name: "Ada Lovelace",
      unsubscribeToken: crypto.randomUUID(),
      tags: ["vip"],
      ...overrides.contact,
    })
    .returning();

  return { account, organization, team, contact, esp };
}

/** Seeds an organization-owned ESP and grants it to each of `teamIds`; the
 * grants come back in the same order. */
export async function seedSharedEsp(
  db: TestDb,
  organizationId: string,
  teamIds: string[],
  overrides: Partial<typeof schema.espConfigs.$inferInsert> = {},
) {
  const [esp] = await db
    .insert(schema.espConfigs)
    .values({
      ownerScope: "organization",
      organizationId,
      name: "District mailbox",
      host: "smtp.example.net",
      fromEmail: "news@district.example.org",
      status: "active",
      ...overrides,
    })
    .returning();
  const grants = [];
  for (const teamId of teamIds) {
    const [grant] = await db
      .insert(schema.espConfigTeamGrants)
      .values({ organizationId, espConfigId: esp.id, teamId, createdByType: "user" })
      .returning();
    grants.push(grant);
  }
  return { esp, grants };
}

/** For mocks of MediaLit's `getMediaGroup`: files belong to the first team. */
export async function firstTeamId(tdb: TestDb): Promise<string | null> {
  const [team] = await tdb
    .select({ id: schema.teams.id })
    .from(schema.teams)
    .orderBy(schema.teams.createdAt)
    .limit(1);
  return team?.id ?? null;
}
