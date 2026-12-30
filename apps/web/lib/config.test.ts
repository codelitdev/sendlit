import { afterEach, describe, expect, it } from "bun:test";
import { stubEnv, unstubAllEnvs } from "@sendlit/test-utils";
import { getPosthogBrowserConfig } from "./config";

describe("getPosthogBrowserConfig", () => {
  afterEach(unstubAllEnvs);

  it("is disabled when POSTHOG_API_KEY is missing", () => {
    stubEnv("POSTHOG_API_KEY", undefined);
    stubEnv("POSTHOG_HOST", undefined);

    expect(getPosthogBrowserConfig()).toBeNull();
  });

  it("trims a present key and host for runtime injection", () => {
    stubEnv("POSTHOG_API_KEY", "  phc_test_key  ");
    stubEnv("POSTHOG_HOST", " https://eu.i.posthog.com ");
    stubEnv("DEPLOY_ENV", "production");

    expect(getPosthogBrowserConfig()).toEqual({
      apiKey: "phc_test_key",
      host: "https://eu.i.posthog.com",
      environment: "production",
    });
  });
});
