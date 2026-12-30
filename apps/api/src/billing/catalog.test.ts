import { describe, expect, it } from "bun:test";
import {
  assertBillingProviderConfig,
  BillingConfigurationError,
  readBillingConfig,
  trialHmacSecrets,
} from "./catalog";

function cloudEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    SENDLIT_DEPLOYMENT_MODE: "cloud",
    BILLING_CHECKOUT_PROVIDER: "dodo",
    BILLING_ENABLED_PROVIDERS: "dodo",
    BILLING_CATALOG_REVISION: "1",
    BILLING_CURRENCY: "USD",
    BILLING_STARTER_MONTH_AMOUNT_MINOR: "1000",
    BILLING_STARTER_YEAR_AMOUNT_MINOR: "10000",
    BILLING_PRO_MONTH_AMOUNT_MINOR: "4900",
    BILLING_PRO_YEAR_AMOUNT_MINOR: "49000",
    BILLING_BUSINESS_MONTH_AMOUNT_MINOR: "19900",
    BILLING_BUSINESS_YEAR_AMOUNT_MINOR: "199000",
    DODO_STARTER_MONTH_PRODUCT_ID: "pdt_starter_month",
    DODO_STARTER_YEAR_PRODUCT_ID: "pdt_starter_year",
    DODO_PRO_MONTH_PRODUCT_ID: "pdt_pro_month",
    DODO_PRO_YEAR_PRODUCT_ID: "pdt_pro_year",
    DODO_BUSINESS_MONTH_PRODUCT_ID: "pdt_business_month",
    DODO_BUSINESS_YEAR_PRODUCT_ID: "pdt_business_year",
    BILLING_TRIAL_EMAIL_HMAC_KEY: "trial-hmac-secret",
    ...overrides,
  };
}

describe("readBillingConfig", () => {
  it("rejects missing deployment mode", () => {
    expect(() => readBillingConfig({})).toThrow(BillingConfigurationError);
  });

  it("rejects fractional amounts", () => {
    const env = cloudEnv({ BILLING_PRO_MONTH_AMOUNT_MINOR: "49.00" });
    expect(() => readBillingConfig(env)).toThrow(/must_be_decimal_integer/);
  });

  it("rejects negative and zero amounts", () => {
    const env = cloudEnv({ BILLING_PRO_MONTH_AMOUNT_MINOR: "0" });
    expect(() => readBillingConfig(env)).toThrow(/out_of_range/);
  });

  it("rejects whitespace-padded amounts", () => {
    const env = cloudEnv({ BILLING_PRO_MONTH_AMOUNT_MINOR: " 4900" });
    expect(() => readBillingConfig(env)).toThrow(/whitespace|decimal/);
  });

  it("rejects duplicate provider products", () => {
    const env = cloudEnv({ DODO_PRO_YEAR_PRODUCT_ID: "pdt_pro_month" });
    expect(() => readBillingConfig(env)).toThrow(/unique/);
  });

  it("parses a valid cloud catalog without exposing floats", () => {
    const config = readBillingConfig(cloudEnv());
    expect(config.offers).toHaveLength(6);
    expect(config.offers.every((offer) => Number.isInteger(offer.amountMinor))).toBe(
      true,
    );
  });
});

describe("trialHmacSecrets", () => {
  it("requires a dedicated HMAC key", () => {
    expect(() => trialHmacSecrets({})).toThrow(/BILLING_TRIAL_EMAIL_HMAC_KEY_missing/);
  });
});

const fakeProductIds = {
  FAKE_STARTER_MONTH_PRODUCT_ID: "pdt_starter_month",
  FAKE_STARTER_YEAR_PRODUCT_ID: "pdt_starter_year",
  FAKE_PRO_MONTH_PRODUCT_ID: "pdt_pro_month",
  FAKE_PRO_YEAR_PRODUCT_ID: "pdt_pro_year",
  FAKE_BUSINESS_MONTH_PRODUCT_ID: "pdt_business_month",
  FAKE_BUSINESS_YEAR_PRODUCT_ID: "pdt_business_year",
};

describe("fake checkout provider", () => {
  const env = cloudEnv({
    BILLING_CHECKOUT_PROVIDER: "fake",
    BILLING_ENABLED_PROVIDERS: "fake",
    ...fakeProductIds,
  });

  it("allows cloud tests without Dodo credentials", () => {
    expect(() =>
      assertBillingProviderConfig(readBillingConfig(env), env),
    ).not.toThrow();
  });

  it("refuses the fake adapter in production", () => {
    expect(() =>
      assertBillingProviderConfig(readBillingConfig(env), {
        ...env,
        NODE_ENV: "production",
      }),
    ).toThrow(/fake_billing_provider_not_allowed_in_production/);
  });
});
