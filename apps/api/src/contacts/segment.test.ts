import { beforeEach, describe, expect, it, mock } from "bun:test";
import { and, eq } from "drizzle-orm";
import { testConsent } from "../test/fixtures";

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});

const { UserFilter } = await import("../config/constants");
const { db } = await import("../db/client");
const { contacts } = await import("../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
const { buildContactExclusionCondition, buildContactFilterCondition } = await import(
  "./segment"
);
const { createContact } = await import("./queries");
type TestDb = import("../test/db").TestDb;

const tdb = db as unknown as TestDb;

beforeEach(async () => {
  await truncateAll(tdb);
});

describe("contact segment filters (integration)", () => {
  it("filters by tag, email, and subscription with and/or aggregators", async () => {
    const { team } = await seedTeamAndContact(tdb, {
      contact: {
        email: "vip@example.com",
        tags: ["vip", "beta"],
        subscribed: true,
      },
    });
    await tdb.insert(contacts).values({
      teamId: team.id,
      email: "plain@example.com",
      name: "Plain",
      unsubscribeToken: crypto.randomUUID(),
      tags: ["beta"],
      subscribed: false,
    });

    async function match(filter: Parameters<typeof buildContactFilterCondition>[0]) {
      const condition = buildContactFilterCondition(filter);
      const rows = await tdb
        .select({ email: contacts.email })
        .from(contacts)
        .where(and(eq(contacts.teamId, team.id), condition));
      return rows.map((r) => r.email).sort();
    }

    expect(
      await match({
        aggregator: "and",
        filters: [
          {
            name: UserFilter.TAG,
            condition: "is",
            value: "vip",
          },
        ],
      }),
    ).toEqual(["vip@example.com"]);

    expect(
      await match({
        aggregator: "and",
        filters: [
          {
            name: UserFilter.EMAIL,
            condition: "contains",
            value: "plain",
          },
          {
            name: UserFilter.SUBSCRIPTION,
            condition: "is",
            value: "unsubscribed",
          },
        ],
      }),
    ).toEqual(["plain@example.com"]);

    expect(
      await match({
        aggregator: "or",
        filters: [
          {
            name: UserFilter.TAG,
            condition: "is",
            value: "vip",
          },
          {
            name: UserFilter.EMAIL,
            condition: "is",
            value: "plain@example.com",
          },
        ],
      }),
    ).toEqual(["plain@example.com", "vip@example.com"]);

    // Unknown/invalid filter short-circuits to no matches.
    expect(
      await match({
        aggregator: "and",
        filters: [
          {
            name: UserFilter.TAG,
            condition: "is",
            // missing value
          },
        ],
      }),
    ).toEqual([]);
  });
});

describe("custom-field 'is' and 'is_not'", () => {
  /** Matches by a custom field, over a contact per stored value. */
  async function seedValues(values: Record<string, string | number | boolean>) {
    const { team, contact } = await seedTeamAndContact(tdb);
    await tdb.delete(contacts).where(eq(contacts.id, contact.id));
    for (const [name, value] of Object.entries(values)) {
      await createContact({
        teamId: team.id,
        email: `${name}@example.com`,
        customFields: { field: value },
        consent: testConsent,
      });
    }
    return async (value: string) => {
      const names = async (condition: ReturnType<typeof buildContactFilterCondition>) =>
        (
          await tdb
            .select({ email: contacts.email })
            .from(contacts)
            .where(and(eq(contacts.teamId, team.id), condition))
        )
          .map((row) => row.email.split("@")[0])
          .sort();
      const filter = (condition: string) => ({
        aggregator: "and" as const,
        filters: [{ name: "customField" as const, key: "field", condition, value }],
      });
      return {
        is: await names(buildContactFilterCondition(filter("is"))),
        isNot: await names(buildContactFilterCondition(filter("is_not"))),
        excluded: await names(buildContactExclusionCondition(filter("is"))),
      };
    };
  }

  it("matches numbers stored typed or as text", async () => {
    const match = await seedValues({ text: "42", typed: 42, other: "43" });

    expect(await match("42")).toEqual({
      is: ["text", "typed"],
      isNot: ["other"],
      excluded: ["other"],
    });
  });

  it("matches booleans stored typed or as text", async () => {
    const match = await seedValues({ text: "true", typed: true, no: "false" });

    expect(await match("true")).toEqual({
      is: ["text", "typed"],
      isNot: ["no"],
      excluded: ["no"],
    });
    expect((await match("false")).is).toEqual(["no"]);
  });

  it("keeps the leading zero of text such as a ZIP code", async () => {
    const match = await seedValues({ zip: "00501", short: "501" });

    expect(await match("00501")).toEqual({
      is: ["zip"],
      isNot: ["short"],
      excluded: ["short"],
    });
    expect((await match("501")).is).toEqual(["short"]);
  });
});
