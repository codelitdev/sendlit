import Redis from "ioredis";
import redisConfig from "../services/redis";

/** Whether tests can use Redis. CI runs one (see .github/workflows/test.yaml);
 * locally, set REDIS_HOST/REDIS_PORT to point at yours. */
export async function redisAvailable(): Promise<boolean> {
  const probe = new Redis({
    ...redisConfig,
    lazyConnect: true,
    connectTimeout: 500,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  try {
    await probe.connect();
    await probe.ping();
    return true;
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}
