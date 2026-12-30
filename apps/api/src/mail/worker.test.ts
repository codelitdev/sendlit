import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  mock,
  vi,
} from "bun:test";
import { waitFor } from "@sendlit/test-utils";
import type { Job } from "bullmq";
import { eq } from "drizzle-orm";
import express from "express";

const workerOnMock = mock();

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});
mock.module("./send", () => ({ sendMail: mock() }));
const actualBullmq = await import("bullmq");
mock.module("bullmq", () => ({
  ...actualBullmq,
  // Bun binds `this` to the mock itself under `new`, so return the instance.
  Worker: mock((name: string, processor: any) => ({
    name,
    processor,
    on: workerOnMock,
  })),
}));

const { DelayedError, UnrecoverableError, Worker } = await import("bullmq");
const { SendDeferredError } = await import("./rate-limit");
const { db } = await import("../db/client");
const schema = await import("../db/schema");
const { isRecipientSuppressed } = await import(
  "../delivery-feedback/suppression-queries"
);
const { seedTeamAndContact, truncateAll } = await import("../test/db");
const { requestApp } = await import("../test/http");
const { default: trackingRoutes } = await import("../tracking/routes");
const { getTransactionalEmailByTxeId } = await import("../transactional/queries");
const { sendMail } = await import("./send");
await import("./worker");
type TestDb = import("../test/db").TestDb;

const tdb = db as unknown as TestDb;
const sendMailMock = sendMail as unknown as Mock<typeof sendMail>;
const WorkerMock = Worker as unknown as Mock<(...args: unknown[]) => void>;

let processor: (job: Job, token?: string) => Promise<void>;
let workerQueueName: string | undefined;
let registeredEvents: string[];

beforeAll(() => {
  const args = WorkerMock.mock.calls[0];
  workerQueueName = args?.[0] as string | undefined;
  processor = args?.[1] as (job: Job) => Promise<void>;
  registeredEvents = workerOnMock.mock.calls.map(([event]) => String(event));
});

beforeEach(async () => {
  await truncateAll(tdb);
  vi.clearAllMocks();
});

function job(transactionalEmailId: string, attemptsMade = 0): Job {
  return {
    id: "job-1",
    name: "transactional",
    data: { transactionalEmailId },
    attemptsMade,
    opts: { attempts: 3 },
  } as unknown as Job;
}

async function queuedEmail(
  teamId: string,
  options: {
    html?: string;
    trackOpens?: boolean;
    trackClicks?: boolean;
    replyTo?: string;
    text?: string;
  } = {},
) {
  const [esp] = await tdb
    .select()
    .from(schema.espConfigs)
    .where(eq(schema.espConfigs.teamId, teamId));
  const [row] = await tdb
    .insert(schema.transactionalEmails)
    .values({
      teamId,
      deliverySourceType: "team",
      outboxId: esp.id,
      toEmail: "buyer@example.com",
      fromEmail: "sender@example.com",
      subject: "Hi",
      html: options.html ?? "<p>hi</p>",
      trackOpens: options.trackOpens ?? false,
      trackClicks: options.trackClicks ?? false,
      replyTo: options.replyTo,
      text: options.text,
      status: "queued",
    })
    .returning();
  return row;
}

describe("mail worker transactional processing", () => {
  it("constructs a mail queue worker", () => {
    expect(workerQueueName).toBe("mail");
    expect(registeredEvents).toEqual(["failed", "stalled", "error"]);
  });

  it("sends a pinned team ESP and marks the transactional row sent", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const row = await queuedEmail(team.id);
    sendMailMock.mockResolvedValueOnce({
      messageId: null,
      providerResponse: null,
    });

    await expect(processor(job(row.id))).resolves.toBeUndefined();

    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: team.id,
        espConfigId: row.outboxId,
      }),
    );
    await expect(getTransactionalEmailByTxeId(row.txeId)).resolves.toMatchObject({
      status: "sent",
    });
  });

  it("sends the stored Reply-To and caller text", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const row = await queuedEmail(team.id, {
      replyTo: "support@example.com",
      text: "plain hi",
    });
    sendMailMock.mockResolvedValueOnce({ messageId: null, providerResponse: null });

    await processor(job(row.id));

    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({ replyTo: "support@example.com", text: "plain hi" }),
    );
  });

  it("delays a rate-limited send without using up an attempt", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const row = await queuedEmail(team.id);
    sendMailMock.mockRejectedValueOnce(new SendDeferredError(60_000));
    const delayed = job(row.id, 2);
    const moveToDelayed = vi.fn().mockResolvedValue(undefined);
    (delayed as any).moveToDelayed = moveToDelayed;
    const before = Date.now();

    await expect(processor(delayed, "token-1")).rejects.toBeInstanceOf(DelayedError);

    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    expect(moveToDelayed.mock.calls[0][0]).toBeGreaterThanOrEqual(before + 60_000);
    expect(moveToDelayed.mock.calls[0][1]).toBe("token-1");
    // Even on what would be the final attempt, the row isn't failed.
    await expect(getTransactionalEmailByTxeId(row.txeId)).resolves.toMatchObject({
      status: "queued",
    });
  });

  it("sends a few of one organization's emails at once and lets others through", async () => {
    const slow = await seedTeamAndContact(tdb);
    const other = await seedTeamAndContact(tdb);
    const sent = { messageId: null, providerResponse: null };
    const release: (() => void)[] = [];
    sendMailMock.mockImplementation(({ teamId }) =>
      teamId === slow.team.id
        ? new Promise((resolve) => release.push(() => resolve(sent)))
        : Promise.resolve(sent),
    );
    const start = async (teamId: string) => {
      const row = await queuedEmail(teamId);
      const moveToDelayed = vi.fn().mockResolvedValue(undefined);
      const done = processor(Object.assign(job(row.id), { moveToDelayed }), "token-1");
      done.catch(() => undefined);
      return { row, done, moveToDelayed };
    };

    const running = [];
    for (let i = 0; i < 5; i++) running.push(await start(slow.team.id));
    await waitFor(async () => expect(release).toHaveLength(5));

    const extra = await start(slow.team.id);
    await expect(extra.done).rejects.toBeInstanceOf(DelayedError);
    expect(extra.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), "token-1");
    await expect(getTransactionalEmailByTxeId(extra.row.txeId)).resolves.toMatchObject({
      status: "queued",
    });
    await expect((await start(other.team.id)).done).resolves.toBeUndefined();

    for (const next of release) next();
    await Promise.all(running.map(({ done }) => done));
    // Its slots are free again.
    const later = await start(slow.team.id);
    await waitFor(async () => expect(release).toHaveLength(6));
    release[5]!();
    await expect(later.done).resolves.toBeUndefined();
    sendMailMock.mockReset();
  });

  it("marks an SMTP 5xx as bounced and suppresses the recipient", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const row = await queuedEmail(team.id);
    sendMailMock.mockRejectedValueOnce(
      Object.assign(new Error("mailbox unavailable"), {
        responseCode: 550,
      }),
    );

    await expect(processor(job(row.id))).rejects.toBeInstanceOf(UnrecoverableError);

    await expect(getTransactionalEmailByTxeId(row.txeId)).resolves.toMatchObject({
      status: "bounced",
      error: "mailbox unavailable",
    });
    await expect(isRecipientSuppressed(team.id, row.toEmail)).resolves.toBe(true);
  });

  it.each([
    ["Invalid login: 535 Authentication failed", { code: "EAUTH", responseCode: 535 }],
    ["Invalid login: 530 Access denied", { code: "EAUTH", responseCode: 530 }],
    [
      "Message failed: 554 Message rejected: Email address is not verified.",
      { code: "EMESSAGE", responseCode: 554, command: "DATA" },
    ],
    [
      "Message failed: 550 The from address does not match a verified Sender Identity",
      { code: "EMESSAGE", responseCode: 550, command: "DATA" },
    ],
    [
      "Message failed: 554 Your account has been suspended",
      { code: "EMESSAGE", responseCode: 554, command: "DATA" },
    ],
    [
      "Mail command failed: 550 Rejected",
      { code: "EENVELOPE", responseCode: 550, command: "MAIL FROM" },
    ],
    ...[
      "553 5.7.1 Sender address rejected: not owned by user",
      "553 Sender address rejected: not owned by user",
      "554 5.7.1 Relay access denied",
      "554 Relay access denied",
      "550 5.4.5 Daily user sending limit exceeded",
    ].map((reply): [string, object] => [
      `Can't send mail - all recipients were rejected: ${reply}`,
      {
        code: "EENVELOPE",
        responseCode: Number(reply.slice(0, 3)),
        command: "RCPT TO",
      },
    ]),
    [
      "Message failed: 554 5.2.252 SendAsDenied",
      { code: "EMESSAGE", responseCode: 554, command: "DATA" },
    ],
  ])(
    "retries, then fails, without blaming the recipient: %s",
    async (message, fields) => {
      const { team } = await seedTeamAndContact(tdb);
      const row = await queuedEmail(team.id);
      const error = Object.assign(new Error(message), fields);
      sendMailMock.mockRejectedValueOnce(error).mockRejectedValueOnce(error);

      await expect(processor(job(row.id))).rejects.toBe(error);
      await expect(getTransactionalEmailByTxeId(row.txeId)).resolves.toMatchObject({
        status: "queued",
      });
      await expect(processor(job(row.id, 2))).rejects.toBe(error);

      await expect(getTransactionalEmailByTxeId(row.txeId)).resolves.toMatchObject({
        status: "failed",
      });
      await expect(isRecipientSuppressed(team.id, row.toEmail)).resolves.toBe(false);
    },
  );

  it.each([
    "550 5.1.1 The email account does not exist",
    "550-5.1.1 no such user",
    "550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found",
    "550 5.2.1 user account is disabled",
    "550 user unknown",
  ])("suppresses a recipient refused at the RCPT TO step: %s", async (reply) => {
    const { team } = await seedTeamAndContact(tdb);
    const row = await queuedEmail(team.id);
    const message = `Can't send mail - all recipients were rejected: ${reply}`;
    sendMailMock.mockRejectedValueOnce(
      Object.assign(new Error(message), {
        code: "EENVELOPE",
        responseCode: 550,
        command: "RCPT TO",
      }),
    );

    await expect(processor(job(row.id))).rejects.toBeInstanceOf(UnrecoverableError);

    await expect(isRecipientSuppressed(team.id, row.toEmail)).resolves.toBe(true);
  });

  it("embeds tracking links that resolve against the tracking routes", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const row = await queuedEmail(team.id, {
      html: '<html><body><a href="https://example.com/receipt">Receipt</a></body></html>',
      trackOpens: true,
      trackClicks: true,
    });
    sendMailMock.mockResolvedValueOnce({
      messageId: null,
      providerResponse: null,
    });

    await processor(job(row.id));

    const { html } = sendMailMock.mock.calls[0][0];
    const pixel = new URL(html.match(/src="([^"]+\/track\/open[^"]*)"/)![1]);
    const click = new URL(html.match(/href="([^"]+\/track\/click[^"]*)"/)![1]);
    expect(pixel.origin).toBe("https://sendlit.test");
    expect(pixel.pathname).toBe("/track/open");
    expect(click.pathname).toBe("/track/click");

    const app = express();
    app.use(trackingRoutes);
    const opened = await requestApp(app, pixel.pathname + pixel.search);
    const clicked = await requestApp(app, click.pathname + click.search);

    expect(opened.status).toBe(200);
    expect(clicked.status).toBe(302);
    expect(clicked.headers.location).toBe("https://example.com/receipt");
    await waitFor(async () =>
      expect(await getTransactionalEmailByTxeId(row.txeId)).toMatchObject({
        openCount: 1,
        clickCount: 1,
      }),
    );
  });
});
