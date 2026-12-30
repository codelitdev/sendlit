import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { eq } from "drizzle-orm";
import { redisAvailable } from "../test/redis";

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db.js");
  return { db: await makeTestDb() };
});
const captureEvent = mock();
const captureError = mock();
const realObservability = await import("../observability");
mock.module("../observability", () => ({
  ...realObservability,
  captureEvent,
  captureError,
}));

const { db } = await import("../db/client");
const schema = await import("../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
type TestDb = import("../test/db").TestDb;
const { seedSequence } = await import("../test/fixtures");
const { useCloudFakeBillingEnv, clearCloudFakeBillingEnv } = await import(
  "../test/billing"
);
const { heuristicScan, assertEmailContentAllowed } = await import("./content-scan");
const { assertSignupAllowed, recordSignup, SignupBlockedError } = await import(
  "./signup"
);
const { recordContactImport, assertNoImportUnderReview } = await import("./imports");
const { listAbuseFlags, resolveAbuseFlag } = await import("./flags");
const { pacingBudget } = await import("./pacing");
const { assertLargeBroadcastReviewed } = await import("./broadcast-review");
const { runAbuseCli } = await import("./operator-cli");
const { closeSharedRedis } = await import("../services/redis-client");
const { recordPacedSend } = await import("./telemetry");

const tdb = db as unknown as TestDb;
const hasRedis = await redisAvailable();

beforeEach(async () => {
  useCloudFakeBillingEnv();
  process.env.CONTENT_SCAN = "heuristic";
  captureEvent.mockClear();
  captureError.mockClear();
  await truncateAll(tdb);
});

/** PostHog events sent so far, as `[event, properties]`. */
const events = () =>
  captureEvent.mock.calls.map(([call]) => [call.event, call.properties]);

afterAll(async () => {
  clearCloudFakeBillingEnv();
  delete process.env.CONTENT_SCAN;
  await closeSharedRedis();
});

const textEmail = (text: string) => ({
  content: [{ blockType: "text", settings: { content: text } }],
});

describe("heuristicScan", () => {
  it("passes an ordinary newsletter", () => {
    expect(
      heuristicScan(
        "October update",
        textEmail("Read [our blog](https://example.com/blog)."),
      ),
    ).toEqual({ verdict: "clean", reasons: [] });
  });

  it("blocks link text that names one domain but points to another", () => {
    const result = heuristicScan(
      "Account notice",
      textEmail("Log in at [paypal.com](https://paypa1-secure.example/login)"),
    );
    expect(result.verdict).toBe("blocked");
  });

  it.each([
    "Built with [Node.js](https://nodejs.org)",
    "[Read README.md](https://github.com/a/b)",
    "[Download report.pdf](https://acme.com/r)",
    "[blog.acme.com](https://acme.com/blog)",
    "[acme.co.uk](https://www.acme.co.uk/)",
    "[apple.js](https://cdn.example/x)",
    "[amazon-report.csv](https://files.example/x)",
  ])("accepts link text that matches or names no domain: %s", (content) => {
    expect(heuristicScan("News", textEmail(content))).toEqual({
      verdict: "clean",
      reasons: [],
    });
  });

  it("only reviews a mismatch without a known brand or a lure", () => {
    const link = "[acme.com](https://click.example/x)";
    expect(heuristicScan("News", textEmail(link)).verdict).toBe("review");
    expect(heuristicScan("Verify your account", textEmail(link)).verdict).toBe(
      "blocked",
    );
    // Neighbours under one public suffix have different owners.
    expect(
      heuristicScan("News", textEmail("[acme.co.uk](https://evil.co.uk)")).verdict,
    ).toBe("review");
    expect(
      heuristicScan("News", textEmail("[https://maib.md](https://evil.example)"))
        .verdict,
    ).toBe("review");
  });

  it.each([
    "[paypal.com](https://evil.example)",
    "[paypal.com](https://evilpaypal.com)",
    "[www.paypal.com](https://paypal.com.evil.example)",
    "[README.md on paypal.com](https://evil.example)",
    "[login.microsoftonline.com](https://evil.example)",
    "[https://login.live.com/](https://evil.example)",
    "[paypal.com.md](https://evil.example)",
    "[www-login.paypal.com.html](https://evil.example)",
    "[login.microsoftonline.com.pdf](https://evil.example)",
  ])("blocks a spoofed brand domain: %s", (content) => {
    expect(heuristicScan("Hi", textEmail(content)).verdict).toBe("blocked");
  });

  it("still finds a mismatched link in awkward markdown", () => {
    for (const content of [
      "[Go to www.paypal.com now](https://evil.example)",
      "[[paypal.com](https://evil.example)",
      '[paypal.com](https://evil.example "PayPal")',
      `[${"x".repeat(5_000)} paypal.com](https://evil.example)`,
    ]) {
      expect(heuristicScan("Hi", textEmail(content)).reasons[0]).toContain(
        "paypal.com but goes to evil.example",
      );
    }
    expect(heuristicScan("Hi", textEmail("[v1.2](https://a.example)")).verdict).toBe(
      "clean",
    );
  });

  it("scans very long content quickly", () => {
    const started = performance.now();
    for (const content of [
      "[".repeat(1_000_000),
      "[a](https://".repeat(80_000),
      `[${"a".repeat(1_000_000)}](https://a.example)`,
      `[${"a.".repeat(500_000)}](https://a.example)`,
      `[${"aa.".repeat(300_000)}](https://a.example)`,
      `[${"a.js ".repeat(200_000)}](https://a.example)`,
      `[${"paypal.com".repeat(100_000)}.js](https://a.example)`,
      `[${"paypal.".repeat(150_000)}js](https://a.example)`,
      "[aa.bb](https://a.example)".repeat(40_000),
    ]) {
      heuristicScan("Hi", textEmail(content));
    }
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("blocks an impersonated credential lure and executables", () => {
    expect(
      heuristicScan(
        "Security alert",
        textEmail(
          "Your Apple account will be suspended. Verify your account: https://evil.example/x",
        ),
      ).verdict,
    ).toBe("blocked");
    expect(
      heuristicScan("Invoice", textEmail("Download https://files.example/invoice.exe"))
        .verdict,
    ).toBe("blocked");
  });

  it("holds shorteners, raw IPs and spam phrases for review", () => {
    expect(heuristicScan("Hi", textEmail("See https://bit.ly/abc")).verdict).toBe(
      "review",
    );
    expect(heuristicScan("Hi", textEmail("See http://203.0.113.9/x")).verdict).toBe(
      "review",
    );
    expect(
      heuristicScan("Win", textEmail("Guaranteed income from home!")).verdict,
    ).toBe("review");
  });
});

describe("content scan enforcement", () => {
  it("blocks harmful content, pauses the team, and lets an approved email through", async () => {
    const { team, account } = await seedTeamAndContact(tdb);
    const { emailRows } = await seedSequence(tdb, {
      teamId: team.id,
      type: "broadcast",
      status: "draft",
      emails: [{ emailId: "email_e1", subject: "Notice" }],
    });
    const email = emailRows[0];
    const phishing = textEmail("Sign in at [chase.com](https://chase-login.example/)");

    await expect(
      assertEmailContentAllowed({ teamId: team.id, email, content: phishing }),
    ).rejects.toThrow("content_blocked");
    const [control] = await tdb
      .select()
      .from(schema.teamSendingControls)
      .where(eq(schema.teamSendingControls.teamId, team.id));
    expect(control).toMatchObject({
      status: "all_paused",
      reasonCode: "content_review",
    });

    const [{ flag }] = await listAbuseFlags();
    expect(flag).toMatchObject({ kind: "content", severity: "high" });
    // Content stored on the email, so the stored verdict is used next time.
    await tdb
      .update(schema.sequenceEmails)
      .set({ content: phishing })
      .where(eq(schema.sequenceEmails.id, email.id));

    await resolveAbuseFlag({
      flagId: flag.flagId,
      resolution: "released",
      operatorUserId: account.id,
      note: "false positive",
    });
    const [reloaded] = await tdb
      .select()
      .from(schema.sequenceEmails)
      .where(eq(schema.sequenceEmails.id, email.id));
    expect(reloaded.contentScanVerdict).toBe("approved");
    await expect(
      assertEmailContentAllowed({ teamId: team.id, email: reloaded }),
    ).resolves.toBeUndefined();
    const [released] = await tdb
      .select()
      .from(schema.teamSendingControls)
      .where(eq(schema.teamSendingControls.teamId, team.id));
    expect(released.status).toBe("warned");
  });

  it("holds an unbranded mismatch for review without pausing the team", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const { emailRows } = await seedSequence(tdb, {
      teamId: team.id,
      type: "broadcast",
      status: "draft",
      emails: [{ emailId: "email_e1", subject: "News" }],
    });

    await expect(
      assertEmailContentAllowed({
        teamId: team.id,
        email: emailRows[0],
        content: textEmail("[acme.com](https://click.example/x)"),
      }),
    ).rejects.toThrow("content_held_for_review");
    expect(await tdb.select().from(schema.teamSendingControls)).toHaveLength(0);
  });

  it("does nothing on self-hosted installs", async () => {
    clearCloudFakeBillingEnv();
    const { team } = await seedTeamAndContact(tdb);
    const { emailRows } = await seedSequence(tdb, {
      teamId: team.id,
      emails: [{ emailId: "email_e1" }],
    });
    await expect(
      assertEmailContentAllowed({
        teamId: team.id,
        email: emailRows[0],
        content: textEmail("[paypal.com](https://evil.example)"),
      }),
    ).resolves.toBeUndefined();
  });
});

describe("signup guards", () => {
  it("rejects disposable domains and, when configured, free providers", async () => {
    await expect(
      assertSignupAllowed({ email: "x@mailinator.com" }),
    ).rejects.toBeInstanceOf(SignupBlockedError);
    await expect(
      assertSignupAllowed({ email: "x@gmail.com" }),
    ).resolves.toBeUndefined();
    process.env.SIGNUP_FREE_EMAIL_POLICY = "block";
    await expect(assertSignupAllowed({ email: "x@gmail.com" })).rejects.toThrow(
      "free_email",
    );
    delete process.env.SIGNUP_FREE_EMAIL_POLICY;
    await expect(
      assertSignupAllowed({ email: "x@acme.example" }),
    ).resolves.toBeUndefined();
  });

  it("flags free-provider signups for review", async () => {
    const { account, organization } = await seedTeamAndContact(tdb);
    await recordSignup({
      userId: account.id,
      email: "maker@gmail.com",
      organizationId: organization.id,
    });
    const flags = await listAbuseFlags();
    expect(flags.map(({ flag }) => [flag.kind, flag.severity])).toEqual([
      ["signup", "low"],
    ]);
  });

  it.skipIf(!hasRedis)("allows three signups per IP per day", async () => {
    const ip = `test-${crypto.randomUUID()}`;
    for (let i = 0; i < 3; i++) {
      await assertSignupAllowed({ email: `p${i}@acme.example`, ip });
      await recordSignup({
        userId: `u${i}`,
        email: `p${i}@acme.example`,
        organizationId: null,
        ip,
      });
    }
    await expect(assertSignupAllowed({ email: "p4@acme.example", ip })).rejects.toThrow(
      "too_many_signups",
    );
  });
});

describe("large imports", () => {
  it("alerts on a new account's large import and holds that team's campaigns until released", async () => {
    const { team, account, organization } = await seedTeamAndContact(tdb);
    const [otherTeam] = await tdb
      .insert(schema.teams)
      .values({ name: "School B", organizationId: organization.id })
      .returning();
    const emails = Array.from({ length: 1_200 }, (_, i) => `c${i}@example.com`);
    await recordContactImport({
      teamId: team.id,
      createdEmails: emails,
      updated: 0,
      skipped: 0,
      suppressed: 0,
      source: "beehiiv.csv",
    });

    const [audit] = await tdb
      .select()
      .from(schema.organizationAuditEvents)
      .where(eq(schema.organizationAuditEvents.action, "contacts.imported"));
    expect(audit.metadata).toMatchObject({ created: 1_200, source: "beehiiv.csv" });
    const [{ flag }] = await listAbuseFlags();
    expect(flag).toMatchObject({ kind: "import", severity: "high" });
    expect(flag.details).toMatchObject({
      importedLast24h: 1_200,
      source: "beehiiv.csv",
    });
    await expect(assertNoImportUnderReview(team.id)).rejects.toThrow(
      "import_under_review",
    );
    // Other teams in the organization keep sending.
    await expect(assertNoImportUnderReview(otherTeam.id)).resolves.toBeUndefined();

    const out: string[] = [];
    const code = await runAbuseCli(
      ["release", flag.flagId, "--operator", account.id, "--reason", "known list"],
      { out: (line) => out.push(line), err: (line) => out.push(line) },
    );
    expect(code).toBe(0);
    await expect(assertNoImportUnderReview(team.id)).resolves.toBeUndefined();
  });

  it("keeps a flag raised before flags were per team holding the organization", async () => {
    const { team, organization } = await seedTeamAndContact(tdb);
    const [otherTeam] = await tdb
      .insert(schema.teams)
      .values({ name: "School B", organizationId: organization.id })
      .returning();
    await recordContactImport({
      teamId: team.id,
      createdEmails: Array.from({ length: 1_200 }, (_, i) => `c${i}@example.com`),
      updated: 0,
      skipped: 0,
      suppressed: 0,
    });
    await expect(assertNoImportUnderReview(otherTeam.id)).resolves.toBeUndefined();
    // Flags raised by the previous release carry the team but no `scope`.
    const [flag] = await tdb.select().from(schema.abuseFlags);
    const { scope: _scope, ...legacy } = flag.details as Record<string, unknown>;
    await tdb.update(schema.abuseFlags).set({ details: legacy });
    await expect(assertNoImportUnderReview(otherTeam.id)).rejects.toThrow(
      "import_under_review",
    );
  });

  it("judges each team on its own imports", async () => {
    const { team, organization } = await seedTeamAndContact(tdb);
    const [schoolB, schoolC] = await tdb
      .insert(schema.teams)
      .values([
        { name: "School B", organizationId: organization.id },
        { name: "School C", organizationId: organization.id },
      ])
      .returning();
    const importInto = (teamId: string, prefix: string, count: number) =>
      recordContactImport({
        teamId,
        createdEmails: Array.from(
          { length: count },
          (_, i) => `${prefix}${i}@example.com`,
        ),
        updated: 0,
        skipped: 0,
        suppressed: 0,
      });

    await importInto(team.id, "a", 1_200);
    // A small import elsewhere isn't held for another team's list...
    await importInto(schoolB.id, "b", 20);
    await expect(assertNoImportUnderReview(schoolB.id)).resolves.toBeUndefined();
    // ...but a team's own large import is, even with another flag open.
    await importInto(schoolC.id, "c", 1_100);

    const flags = await tdb
      .select({
        teamId: schema.abuseFlags.teamId,
        severity: schema.abuseFlags.severity,
      })
      .from(schema.abuseFlags);
    expect(flags).toHaveLength(2);
    expect(flags.map((flag) => flag.teamId).sort()).toEqual(
      [team.id, schoolC.id].sort(),
    );
    await expect(assertNoImportUnderReview(team.id)).rejects.toThrow(
      "import_under_review",
    );
    await expect(assertNoImportUnderReview(schoolC.id)).rejects.toThrow(
      "import_under_review",
    );
    await expect(assertNoImportUnderReview(schoolB.id)).resolves.toBeUndefined();
  });

  it("holds the whole organization for a list split across teams", async () => {
    const { team, organization } = await seedTeamAndContact(tdb);
    const others = await tdb
      .insert(schema.teams)
      .values([
        { name: "School B", organizationId: organization.id },
        { name: "School C", organizationId: organization.id },
      ])
      .returning();
    // 400 each: under the new-account threshold and the growth floor, so no
    // single team is over. Together they are, from the second import on.
    for (const [index, teamId] of [team.id, ...others.map((t) => t.id)].entries()) {
      await recordContactImport({
        teamId,
        createdEmails: Array.from(
          { length: 400 },
          (_, i) => `t${index}-${i}@example.com`,
        ),
        updated: 0,
        skipped: 0,
        suppressed: 0,
      });
    }

    const [flag, ...more] = await tdb.select().from(schema.abuseFlags);
    expect(more).toHaveLength(0);
    expect(flag).toMatchObject({ teamId: null, severity: "high" });
    expect(flag.details).toMatchObject({
      scope: "organization",
      importedLast24h: 800,
    });
    for (const t of [team, ...others]) {
      await expect(assertNoImportUnderReview(t.id)).rejects.toThrow(
        "import_under_review",
      );
    }
  });

  it("still holds every team for a flag raised without a team", async () => {
    const { team, organization } = await seedTeamAndContact(tdb);
    await tdb.insert(schema.abuseFlags).values({
      organizationId: organization.id,
      kind: "import",
      severity: "high",
      reason: "Imported 1200 contacts in 24 hours (threshold 1000)",
    });
    await expect(assertNoImportUnderReview(team.id)).rejects.toThrow(
      "import_under_review",
    );
  });

  it("only records small imports", async () => {
    const { team } = await seedTeamAndContact(tdb);
    await recordContactImport({
      teamId: team.id,
      createdEmails: ["a@example.com"],
      updated: 0,
      skipped: 0,
      suppressed: 0,
    });
    expect(await listAbuseFlags()).toEqual([]);
  });
});

describe("first large broadcast through the team's own ESP", () => {
  const broadcast = { sequenceId: "seq_first", title: "Welcome issue" };

  it("is reviewed once for a new account, then later ones start", async () => {
    const { team, account, organization } = await seedTeamAndContact(tdb);
    const start = (recipients: number, deliverySourceType: "team" | "organization") =>
      assertLargeBroadcastReviewed({
        organizationId: organization.id,
        teamId: team.id,
        deliverySourceType,
        sequence: broadcast,
        recipients,
      });

    // Small broadcasts and shared-mailbox ones (paced instead) aren't held.
    await expect(start(999, "team")).resolves.toBeUndefined();
    await expect(start(5_000, "organization")).resolves.toBeUndefined();

    await expect(start(1_000, "team")).rejects.toThrow("broadcast_held_for_review");
    await expect(start(1_000, "team")).rejects.toThrow("broadcast_held_for_review");
    const flags = await listAbuseFlags();
    expect(flags).toHaveLength(1);
    expect(flags[0].flag).toMatchObject({ kind: "broadcast", severity: "medium" });
    expect(flags[0].flag.details).toMatchObject({
      sequenceId: "seq_first",
      recipients: 1_000,
    });

    const code = await runAbuseCli(
      ["release", flags[0].flag.flagId, "--operator", account.id, "--reason", "ok"],
      { out: () => undefined, err: () => undefined },
    );
    expect(code).toBe(0);
    await expect(start(20_000, "team")).resolves.toBeUndefined();
  });

  it("counts a released large import as the account's one review", async () => {
    const { team, account, organization } = await seedTeamAndContact(tdb);
    await recordContactImport({
      teamId: team.id,
      createdEmails: Array.from({ length: 1_000 }, (_, i) => `c${i}@example.com`),
      updated: 0,
      skipped: 0,
      suppressed: 0,
    });
    const [{ flag }] = await listAbuseFlags();
    await runAbuseCli(
      ["release", flag.flagId, "--operator", account.id, "--reason", "known list"],
      { out: () => undefined, err: () => undefined },
    );

    await expect(
      assertLargeBroadcastReviewed({
        organizationId: organization.id,
        teamId: team.id,
        deliverySourceType: "team",
        sequence: broadcast,
        recipients: 1_000,
      }),
    ).resolves.toBeUndefined();
    expect(await listAbuseFlags()).toHaveLength(0);
  });

  it("doesn't hold established or exempt accounts, or self-hosted installs", async () => {
    const { team, organization } = await seedTeamAndContact(tdb);
    const start = () =>
      assertLargeBroadcastReviewed({
        organizationId: organization.id,
        teamId: team.id,
        deliverySourceType: "team",
        sequence: broadcast,
        recipients: 50_000,
      });
    await tdb
      .update(schema.organizations)
      .set({ createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) })
      .where(eq(schema.organizations.id, organization.id));
    await expect(start()).resolves.toBeUndefined();

    await tdb
      .update(schema.organizations)
      .set({ createdAt: new Date() })
      .where(eq(schema.organizations.id, organization.id));
    await tdb
      .update(schema.organizationPlanPolicies)
      .set({ pacingExempt: true })
      .where(eq(schema.organizationPlanPolicies.organizationId, organization.id));
    await expect(start()).resolves.toBeUndefined();

    await tdb
      .update(schema.organizationPlanPolicies)
      .set({ pacingExempt: false })
      .where(eq(schema.organizationPlanPolicies.organizationId, organization.id));
    process.env.SENDLIT_DEPLOYMENT_MODE = "oss";
    await expect(start()).resolves.toBeUndefined();
    expect(await listAbuseFlags()).toHaveLength(0);
  });
});

describe("new-account pacing", () => {
  it("spreads a new account's daily allowance over the pacing hours", () => {
    const now = new Date("2026-10-19T12:00:00Z");
    const created = new Date("2026-10-15T00:00:00Z");
    expect(
      pacingBudget({
        organizationCreatedAt: created,
        pacingExempt: false,
        rampDailyLimit: 1_000,
        monthlySendsLimit: 25_000,
        now,
      }),
    ).toEqual({ dailyLimit: 1_000, hourlyLimit: 84 });
    expect(
      pacingBudget({
        organizationCreatedAt: created,
        pacingExempt: false,
        rampDailyLimit: null,
        monthlySendsLimit: 125_000,
        now,
      }),
    ).toEqual({ dailyLimit: 4_167, hourlyLimit: 348 });
    expect(
      pacingBudget({
        organizationCreatedAt: created,
        pacingExempt: true,
        rampDailyLimit: 1_000,
        monthlySendsLimit: 25_000,
        now,
      }),
    ).toBeNull();
    expect(
      pacingBudget({
        organizationCreatedAt: new Date("2026-08-01T00:00:00Z"),
        pacingExempt: false,
        rampDailyLimit: null,
        monthlySendsLimit: 25_000,
        now,
      }),
    ).toBeNull();
  });
});

describe("PostHog events", () => {
  it("records refused signups with the reason only", async () => {
    await expect(assertSignupAllowed({ email: "x@mailinator.com" })).rejects.toThrow(
      "disposable_email",
    );
    expect(events()).toEqual([["signup_blocked", { reason: "disposable_email" }]]);
  });

  it("records scans, flags, pauses and operator decisions", async () => {
    const { team, organization, account } = await seedTeamAndContact(tdb);
    const { emailRows } = await seedSequence(tdb, {
      teamId: team.id,
      type: "broadcast",
      status: "draft",
      emails: [{ emailId: "email_e1", subject: "Notice" }],
    });
    await expect(
      assertEmailContentAllowed({
        teamId: team.id,
        email: emailRows[0],
        content: textEmail("Download https://example.com/update.exe"),
      }),
    ).rejects.toThrow("content_blocked");
    const [{ flag }] = await listAbuseFlags();
    await resolveAbuseFlag({
      flagId: flag.flagId,
      resolution: "confirmed",
      operatorUserId: account.id,
      note: "malware",
    });

    expect(events()).toEqual([
      ["content_scanned", { verdict: "blocked", scan_mode: "heuristic" }],
      [
        "abuse_flag_raised",
        { kind: "content", severity: "high", organization_id: organization.id },
      ],
      [
        "team_paused_for_review",
        { reason: "content_review", organization_id: organization.id },
      ],
      [
        "abuse_flag_resolved",
        { kind: "content", outcome: "confirmed", organization_id: organization.id },
      ],
      ["organization_sending_suspended", { organization_id: organization.id }],
    ]);
    expect(captureEvent.mock.calls[0][0]).toMatchObject({
      source: "abuse.content_scan",
      teamId: team.id,
    });
  });

  it.skipIf(!hasRedis)("records a paced campaign once per hour", async () => {
    const input = {
      teamId: "team-1",
      organizationId: "org-1",
      sequenceId: `seq_${crypto.randomUUID()}`,
      reason: "marketing_hourly_pacing",
    };
    await recordPacedSend(input);
    await recordPacedSend(input);
    expect(events()).toEqual([
      [
        "marketing_send_paced",
        {
          reason: "marketing_hourly_pacing",
          sequence_id: input.sequenceId,
          organization_id: "org-1",
        },
      ],
    ]);
  });
});
