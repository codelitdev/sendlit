import { beforeEach, describe, expect, it, mock } from "bun:test";
import { eq } from "drizzle-orm";

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db.js");
  return { db: await makeTestDb() };
});

const { db } = await import("../db/client");
const { contacts, ongoingSequences, sequences } = await import("../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
type TestDb = import("../test/db").TestDb;
const { seedSequence } = await import("../test/fixtures");
const {
  completeBroadcastsWithoutRecipients,
  enrollContactsInOngoingSequence,
  getDueOngoingSequences,
  hasOngoingSequences,
  getMatchingPublicContactIds,
} = await import("./queries");

const tdb = db as unknown as TestDb;

beforeEach(async () => {
  await truncateAll(tdb);
});

async function seedContact(
  teamId: string,
  values: Partial<typeof contacts.$inferInsert> = {},
) {
  const [row] = await tdb
    .insert(contacts)
    .values({
      teamId,
      email: `reader-${crypto.randomUUID()}@example.com`,
      unsubscribeToken: crypto.randomUUID(),
      ...values,
    })
    .returning();
  return row;
}

async function seedTwoSequences(teamId: string) {
  const one = await seedSequence(tdb, {
    teamId,
    emails: [{ emailId: "email_e1" }],
  });
  const two = await seedSequence(tdb, {
    teamId,
    emails: [{ emailId: "email_e1" }],
  });
  return { one: one.sequenceRow, two: two.sequenceRow };
}

describe("enrollContactsInOngoingSequence", () => {
  it("is idempotent per (sequence, contact) — re-enrolling is a no-op", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const { one: seqOne, two: seqTwo } = await seedTwoSequences(team.id);
    const firstContact = await seedContact(team.id);
    const secondContact = await seedContact(team.id);

    await enrollContactsInOngoingSequence({
      teamId: team.id,
      sequenceId: seqOne.id,
      contactIds: [firstContact.id, secondContact.id],
    });
    // Duplicate enrollment (e.g. a rule re-fired or a crash-retry).
    await enrollContactsInOngoingSequence({
      teamId: team.id,
      sequenceId: seqOne.id,
      contactIds: [firstContact.id],
    });

    const rows = await tdb
      .select()
      .from(ongoingSequences)
      .where(eq(ongoingSequences.sequenceId, seqOne.id));
    expect(rows).toHaveLength(2);
    // Same contact may be enrolled in a different sequence, though.
    await enrollContactsInOngoingSequence({
      teamId: team.id,
      sequenceId: seqTwo.id,
      contactIds: [firstContact.id],
    });
    expect(await hasOngoingSequences(seqTwo.id)).toBe(true);
  });
});

describe("enrollContactsInOngoingSequence at scale", () => {
  async function seedLargeBroadcast(count: number) {
    const { team } = await seedTeamAndContact(tdb);
    const { sequenceRow } = await seedSequence(tdb, {
      teamId: team.id,
      type: "broadcast",
      emails: [{ emailId: "email_e1" }],
    });
    const contactIds: string[] = [];
    for (let i = 0; i < count; i += 1_000) {
      const rows = await tdb
        .insert(contacts)
        .values(
          Array.from({ length: Math.min(1_000, count - i) }, (_, j) => ({
            teamId: team.id,
            email: `reader-${i + j}@example.com`,
            unsubscribeToken: crypto.randomUUID(),
          })),
        )
        .returning({ id: contacts.id });
      contactIds.push(...rows.map((row) => row.id));
    }
    return { teamId: team.id, sequenceId: sequenceRow.id, contactIds };
  }
  const enrolled = () => tdb.$count(ongoingSequences);

  it("enrolls more contacts than fit in one insert, and a retry adds none", async () => {
    const broadcast = await seedLargeBroadcast(11_000);

    await enrollContactsInOngoingSequence(broadcast);
    expect(await enrolled()).toBe(11_000);

    await enrollContactsInOngoingSequence(broadcast);
    expect(await enrolled()).toBe(11_000);
  }, 60_000);

  it("enrolls nobody when a later chunk fails", async () => {
    const broadcast = await seedLargeBroadcast(1_000);

    await expect(
      enrollContactsInOngoingSequence({
        ...broadcast,
        contactIds: [...broadcast.contactIds, crypto.randomUUID()],
      }),
    ).rejects.toThrow();

    expect(await enrolled()).toBe(0);
  });
});

describe("getDueOngoingSequences", () => {
  it("returns only rows that are due and under the bounce limit", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const { sequenceRow } = await seedSequence(tdb, {
      teamId: team.id,
      emails: [{ emailId: "email_e1" }],
    });
    const base = {
      teamId: team.id,
      sequenceId: sequenceRow.id,
    };
    const dueContact = await seedContact(team.id);
    const futureContact = await seedContact(team.id);
    const bouncedContact = await seedContact(team.id);
    const claimedContact = await seedContact(team.id);
    const staleClaimContact = await seedContact(team.id);
    await tdb.insert(ongoingSequences).values([
      {
        ...base,
        contactId: dueContact.id,
        nextEmailScheduledTime: Date.now() - 1000,
      },
      {
        ...base,
        contactId: futureContact.id,
        nextEmailScheduledTime: Date.now() + 60_000,
      },
      {
        ...base,
        contactId: bouncedContact.id,
        nextEmailScheduledTime: Date.now() - 1000,
        retryCount: 3, // sequenceBounceLimit default
      },
      {
        ...base,
        contactId: claimedContact.id,
        nextEmailScheduledTime: Date.now() - 1000,
        processingStartedAt: new Date(),
      },
      {
        ...base,
        contactId: staleClaimContact.id,
        nextEmailScheduledTime: Date.now() - 1000,
        processingStartedAt: new Date(Date.now() - 11 * 60_000),
      },
    ]);

    const due = await getDueOngoingSequences();
    expect(due.map((r) => r.contactId).sort()).toEqual(
      [dueContact.id, staleClaimContact.id].sort(),
    );
  });
});

describe("hasOngoingSequences", () => {
  it("looks at one sequence only", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const { one: seqOne, two: seqTwo } = await seedTwoSequences(team.id);
    const contactRows = await Promise.all([
      seedContact(team.id),
      seedContact(team.id),
      seedContact(team.id),
    ]);

    await enrollContactsInOngoingSequence({
      teamId: team.id,
      sequenceId: seqOne.id,
      contactIds: contactRows.map((c) => c.id),
    });

    expect(await hasOngoingSequences(seqOne.id)).toBe(true);
    expect(await hasOngoingSequences(seqTwo.id)).toBe(false);
  });
});

describe("getMatchingPublicContactIds", () => {
  const tagFilter = (tag: string) => ({
    aggregator: "or" as const,
    filters: [{ name: "tag" as const, condition: "is", value: tag }],
  });

  it("leaves out contacts matching the exclusion filter", async () => {
    const { team } = await seedTeamAndContact(tdb);
    await tdb.delete(contacts).where(eq(contacts.teamId, team.id));
    const reader = await seedContact(team.id, { tags: ["newsletter"] });
    await seedContact(team.id, { tags: ["newsletter", "customer"] });
    const untagged = await seedContact(team.id, { tags: [] });

    expect(
      (
        await getMatchingPublicContactIds(team.id, {
          filter: tagFilter("newsletter"),
          excludeFilter: tagFilter("customer"),
        })
      ).sort(),
    ).toEqual([reader.contactId]);
    // An empty audience filter means everyone, minus the exclusion.
    expect(
      (
        await getMatchingPublicContactIds(team.id, {
          excludeFilter: tagFilter("customer"),
        })
      ).sort(),
    ).toEqual([reader.contactId, untagged.contactId].sort());
    expect(
      (await getMatchingPublicContactIds(team.id, { excludeFilter: null })).length,
    ).toBe(3);
  });

  it("never includes unsubscribed contacts", async () => {
    const { team } = await seedTeamAndContact(tdb);
    await tdb.delete(contacts).where(eq(contacts.teamId, team.id));
    const subscribed = await seedContact(team.id);
    await seedContact(team.id, { subscribed: false });

    expect(await getMatchingPublicContactIds(team.id, {})).toEqual([
      subscribed.contactId,
    ]);
  });
});

describe("completeBroadcastsWithoutRecipients", () => {
  const emails = [{ emailId: "email_e1" }];
  const statusOf = async (id: string) => {
    const [row] = await tdb.select().from(sequences).where(eq(sequences.id, id));
    return { status: row.status, broadcast: (row.report as any).broadcast };
  };

  it("completes a broadcast once its last waiting contacts are deleted", async () => {
    const { team, contact } = await seedTeamAndContact(tdb);
    const { sequenceRow } = await seedSequence(tdb, {
      teamId: team.id,
      type: "broadcast",
      emails,
    });
    const other = await seedContact(team.id);
    await enrollContactsInOngoingSequence({
      teamId: team.id,
      sequenceId: sequenceRow.id,
      contactIds: [contact.id, other.id],
    });

    await tdb.delete(contacts).where(eq(contacts.id, contact.id));
    expect(await completeBroadcastsWithoutRecipients()).toEqual([]);
    expect((await statusOf(sequenceRow.id)).status).toBe("active");

    await tdb.delete(contacts).where(eq(contacts.id, other.id));
    expect(await completeBroadcastsWithoutRecipients()).toEqual([
      { sequenceId: sequenceRow.sequenceId, teamId: team.id },
    ]);
    const after = await statusOf(sequenceRow.id);
    expect(after.status).toBe("completed");
    expect(after.broadcast.lockedAt).toEqual(expect.any(Number));
    expect(after.broadcast.sentAt).toEqual(expect.any(Number));

    // It's done, so the next pass leaves it alone.
    expect(await completeBroadcastsWithoutRecipients()).toEqual([]);
  });

  it("leaves scheduled and paused broadcasts and automations alone", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const seeded = await Promise.all([
      seedSequence(tdb, { teamId: team.id, type: "broadcast", report: {}, emails }),
      seedSequence(tdb, {
        teamId: team.id,
        type: "broadcast",
        status: "paused",
        emails,
      }),
      seedSequence(tdb, { teamId: team.id, type: "sequence", emails }),
    ]);

    expect(await completeBroadcastsWithoutRecipients()).toEqual([]);
    const statuses = await Promise.all(
      seeded.map(async ({ sequenceRow }) => (await statusOf(sequenceRow.id)).status),
    );
    expect(statuses).toEqual(["active", "paused", "active"]);
  });
});
