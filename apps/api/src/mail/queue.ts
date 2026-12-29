import { Queue } from "bullmq";
import redis from "../services/redis";

const mailQueue = new Queue("mail", { connection: redis });

export default mailQueue;

/**
 * Enqueues a single transactional send, with the retry behavior described in
 * `docs/transactional-emails.md`. The payload is just the row id: the worker
 * loads everything else (`to`/`from`/`html`/tracking flags) from
 * `transactional_emails` itself, so there's one source of truth instead of a
 * stale copy riding along in Redis.
 */
export async function addTransactionalMailJob({
  transactionalEmailId,
  dispatchId,
}: {
  transactionalEmailId: string;
  dispatchId?: string;
}) {
  await mailQueue.add(
    "transactional",
    { transactionalEmailId },
    {
      jobId: dispatchId ?? transactionalEmailId,
      priority: 1,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
    },
  );
}
