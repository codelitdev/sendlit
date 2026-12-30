import { hashApiKeySecret } from "./secret";

/** The organization keys an operator supplies through the environment.
 * Bootstrap owns them: every API start resets their scopes, and refuses to
 * run if one was renamed. */
export function configuredOrganizationKeys(): Array<{
  secret: string;
  name: string;
  scopes: string[];
}> {
  return [
    {
      secret: process.env.BOOTSTRAP_DELIVERY_SETUP_API_KEY,
      name: "[Auto-generated] Delivery Setup",
      scopes: [
        "organization:read",
        "esps:read",
        "esps:manage",
        "delivery:read",
        "delivery:manage",
      ],
    },
    {
      secret: process.env.BOOTSTRAP_TEAM_PROVISIONING_API_KEY,
      name: "[Auto-generated] Team Provisioning",
      scopes: [
        "organization:read",
        "teams:provision",
        "teams:read",
        "teams:manage",
        "teams:purge",
        "teams:keys",
        "usage:read",
      ],
    },
  ].flatMap((key) => {
    const secret = key.secret?.trim();
    return secret ? [{ ...key, secret }] : [];
  });
}

/** Whether this key is one of the keys currently set in the environment, so
 * an edit to it would be undone, or stop the API from starting. */
export function isConfiguredOrganizationKey(apiKey: { keyHash: string }): boolean {
  return configuredOrganizationKeys().some(
    (key) => hashApiKeySecret(key.secret) === apiKey.keyHash,
  );
}
