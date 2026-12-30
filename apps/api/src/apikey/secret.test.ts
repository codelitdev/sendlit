import { describe, expect, it } from "bun:test";
import {
  API_KEY_PREFIX,
  displayPrefix,
  generateApiKeySecret,
  hashApiKeySecret,
} from "./secret";

describe("api key secret helpers", () => {
  it("generates a prefixed high-entropy secret", () => {
    const secret = generateApiKeySecret();
    expect(secret.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(secret.length).toBeGreaterThan(API_KEY_PREFIX.length + 20);
    expect(generateApiKeySecret()).not.toBe(secret);
  });

  it("hashes with SHA-256 hex", () => {
    expect(hashApiKeySecret("sl_live_test")).toBe(
      "a2bcd9cdb2258288f9414d8a3a0be6e937311ba631d6f0a9d1eba73263482eba",
    );
  });

  it("exposes a short display prefix for UI/list surfaces", () => {
    expect(displayPrefix("sl_live_a1b2c3")).toBe("sl_live_a1b2");
  });
});
