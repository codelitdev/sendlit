import { beforeEach, describe, expect, it, mock } from "bun:test";
import { eq } from "drizzle-orm";

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});

const { db } = await import("../db/client");
const { organizationApiKeys, teamApiKeys } = await import("../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
const {
  createApiKey,
  createOrganizationApiKey,
  deleteApiKey,
  getApiKeyBySecret,
  getApiKeysByTeamId,
  getOrganizationApiKeyBySecret,
  registerConfiguredOrganizationApiKey,
  revokeOrganizationApiKey,
} = await import("./queries");
const { API_KEY_PREFIX, generateOrganizationApiKeySecret } = await import("./secret");
type TestDb = import("../test/db").TestDb;

const tdb = db as unknown as TestDb;

beforeEach(async () => {
  await truncateAll(tdb);
});

describe("api key queries (integration)", () => {
  it("mints a key once, stores only the hash, and resolves by secret", async () => {
    const { team } = await seedTeamAndContact(tdb);

    const { apiKey, secret } = await createApiKey(team.id, "CI");
    expect(secret.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(apiKey.keyHash).not.toContain(secret.slice(API_KEY_PREFIX.length));
    expect(apiKey.keyPrefix).toBe(secret.slice(0, 12));

    const found = await getApiKeyBySecret(secret);
    expect(found?.id).toBe(apiKey.id);
    expect(await getApiKeyBySecret("sl_live_wrong")).toBeNull();

    expect(await getApiKeysByTeamId(team.id)).toHaveLength(1);

    await deleteApiKey(team.id, apiKey.teamApiKeyId);
    expect(await getApiKeysByTeamId(team.id)).toEqual([]);
    expect(await getApiKeyBySecret(secret)).toBeNull();
  });

  it("records when a team key was last used, at most once a minute", async () => {
    const { team } = await seedTeamAndContact(tdb);
    const { apiKey, secret } = await createApiKey(team.id, "CI");
    expect(apiKey.lastUsedAt).toBeNull();

    const lastUsed = async () =>
      (await tdb.select().from(teamApiKeys).where(eq(teamApiKeys.id, apiKey.id)))[0]
        ?.lastUsedAt;

    await getApiKeyBySecret(secret);
    const first = await lastUsed();
    expect(first).toBeInstanceOf(Date);

    await getApiKeyBySecret(secret);
    expect(await lastUsed()).toEqual(first);

    const stale = new Date(Date.now() - 5 * 60_000);
    await tdb
      .update(teamApiKeys)
      .set({ lastUsedAt: stale })
      .where(eq(teamApiKeys.id, apiKey.id));
    await getApiKeyBySecret(secret);
    expect((await lastUsed())!.getTime()).toBeGreaterThan(stale.getTime());

    await getApiKeyBySecret("sl_live_wrong");
  });

  it("records when an organization key was last used", async () => {
    const { organization } = await seedTeamAndContact(tdb);
    const { apiKey, secret } = await createOrganizationApiKey(organization.id, "Ops", [
      "teams:read",
    ]);
    expect(apiKey.lastUsedAt).toBeNull();

    await getOrganizationApiKeyBySecret(secret);
    const [row] = await tdb
      .select()
      .from(organizationApiKeys)
      .where(eq(organizationApiKeys.id, apiKey.id));
    expect(row?.lastUsedAt).toBeInstanceOf(Date);
  });

  it("scopes keys to a team", async () => {
    const one = await seedTeamAndContact(tdb);
    const two = await seedTeamAndContact(tdb);

    await createApiKey(one.team.id, "A");
    await createApiKey(two.team.id, "B");

    expect(await getApiKeysByTeamId(one.team.id)).toHaveLength(1);
    expect(await getApiKeysByTeamId(two.team.id)).toHaveLength(1);
  });

  it("registers configured organization keys idempotently and stores only hashes", async () => {
    const { organization } = await seedTeamAndContact(tdb);
    const secret = generateOrganizationApiKeySecret();
    const scopes = ["organization:read", "teams:provision", "teams:read"];

    const first = await registerConfiguredOrganizationApiKey(
      organization.id,
      "CourseLit provisioning",
      scopes,
      secret,
    );
    const second = await registerConfiguredOrganizationApiKey(
      organization.id,
      "CourseLit provisioning",
      [...scopes].reverse(),
      secret,
    );

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.apiKey.id).toBe(first.apiKey.id);
    expect(first.apiKey.keyHash).not.toContain(secret);
    expect(first.apiKey.keyPrefix).toBe(secret.slice(0, 12));
    expect(await getOrganizationApiKeyBySecret(secret)).toMatchObject({
      id: first.apiKey.id,
      organizationId: organization.id,
      scopes,
    });
    expect(
      await tdb
        .select()
        .from(organizationApiKeys)
        .where(eq(organizationApiKeys.organizationId, organization.id)),
    ).toHaveLength(1);
  });

  it("fails closed for configured key scope, organization, format, and revocation mismatches", async () => {
    const first = await seedTeamAndContact(tdb);
    const second = await seedTeamAndContact(tdb);
    const secret = generateOrganizationApiKeySecret();
    const scopes = ["organization:read", "delivery:manage"];
    const created = await registerConfiguredOrganizationApiKey(
      first.organization.id,
      "Delivery setup",
      scopes,
      secret,
    );

    await expect(
      registerConfiguredOrganizationApiKey(
        first.organization.id,
        "Delivery setup",
        ["organization:read"],
        secret,
      ),
    ).rejects.toThrow("configured_organization_api_key_scope_mismatch");
    await expect(
      registerConfiguredOrganizationApiKey(
        second.organization.id,
        "Delivery setup",
        scopes,
        secret,
      ),
    ).rejects.toThrow("configured_organization_api_key_org_mismatch");
    await expect(
      registerConfiguredOrganizationApiKey(
        first.organization.id,
        "Delivery setup",
        scopes,
        "not-a-valid-key",
      ),
    ).rejects.toThrow("configured_organization_api_key_invalid");

    expect(
      await revokeOrganizationApiKey(
        first.organization.id,
        created.apiKey.organizationApiKeyId,
      ),
    ).toBe(true);
    await expect(
      registerConfiguredOrganizationApiKey(
        first.organization.id,
        "Delivery setup",
        scopes,
        secret,
      ),
    ).rejects.toThrow("configured_organization_api_key_revoked");
    expect(await getOrganizationApiKeyBySecret(secret)).toBeNull();
  });

  it("reconciles an existing configured key's scopes to the configured list", async () => {
    const { organization } = await seedTeamAndContact(tdb);
    const secret = generateOrganizationApiKeySecret();
    const oldScopes = ["organization:read", "teams:provision", "teams:read"];
    const newScopes = [...oldScopes, "teams:manage", "teams:keys", "usage:read"];
    const created = await registerConfiguredOrganizationApiKey(
      organization.id,
      "Team Provisioning",
      oldScopes,
      secret,
    );

    const upgraded = await registerConfiguredOrganizationApiKey(
      organization.id,
      "Team Provisioning",
      newScopes,
      secret,
      undefined,
      { reconcileScopes: true },
    );
    expect(upgraded.created).toBe(false);
    expect(upgraded.apiKey.id).toBe(created.apiKey.id);
    expect([...upgraded.apiKey.scopes].sort()).toEqual([...newScopes].sort());
    const [stored] = await tdb
      .select()
      .from(organizationApiKeys)
      .where(eq(organizationApiKeys.id, created.apiKey.id));
    expect([...stored.scopes].sort()).toEqual([...newScopes].sort());
    expect((await getOrganizationApiKeyBySecret(secret))?.scopes.sort()).toEqual(
      [...newScopes].sort(),
    );

    // Narrowing the configured list also reconciles.
    const narrowed = await registerConfiguredOrganizationApiKey(
      organization.id,
      "Team Provisioning",
      oldScopes,
      secret,
      undefined,
      { reconcileScopes: true },
    );
    expect([...narrowed.apiKey.scopes].sort()).toEqual([...oldScopes].sort());
  });

  it("does not allow a generated key with a different role to impersonate a configured key", async () => {
    const { organization } = await seedTeamAndContact(tdb);
    const { secret } = await createOrganizationApiKey(organization.id, "Existing key", [
      "organization:read",
      "teams:read",
    ]);

    await expect(
      registerConfiguredOrganizationApiKey(
        organization.id,
        "Existing key",
        ["organization:read", "teams:provision", "teams:read"],
        secret,
      ),
    ).rejects.toThrow("configured_organization_api_key_scope_mismatch");
    // Reconciling is only for the key bootstrap registered under that name.
    await expect(
      registerConfiguredOrganizationApiKey(
        organization.id,
        "[Auto-generated] Team Provisioning",
        ["organization:read", "teams:provision", "teams:read"],
        secret,
        undefined,
        { reconcileScopes: true },
      ),
    ).rejects.toThrow("configured_organization_api_key_scope_mismatch");
  });

  it("keeps failing closed on a scope change unless the caller reconciles", async () => {
    const { organization } = await seedTeamAndContact(tdb);
    const secret = generateOrganizationApiKeySecret();
    await registerConfiguredOrganizationApiKey(
      organization.id,
      "Team Provisioning",
      ["organization:read"],
      secret,
    );
    await expect(
      registerConfiguredOrganizationApiKey(
        organization.id,
        "Team Provisioning",
        ["organization:read", "teams:manage"],
        secret,
      ),
    ).rejects.toThrow("configured_organization_api_key_scope_mismatch");
  });

  it("does not reconcile scopes of a revoked configured key", async () => {
    const { organization } = await seedTeamAndContact(tdb);
    const secret = generateOrganizationApiKeySecret();
    const created = await registerConfiguredOrganizationApiKey(
      organization.id,
      "Team Provisioning",
      ["organization:read"],
      secret,
    );
    await revokeOrganizationApiKey(
      organization.id,
      created.apiKey.organizationApiKeyId,
    );
    await expect(
      registerConfiguredOrganizationApiKey(
        organization.id,
        "Team Provisioning",
        ["organization:read", "teams:manage"],
        secret,
        undefined,
        { reconcileScopes: true },
      ),
    ).rejects.toThrow("configured_organization_api_key_revoked");
    const [stored] = await tdb
      .select()
      .from(organizationApiKeys)
      .where(eq(organizationApiKeys.id, created.apiKey.id));
    expect(stored.scopes).toEqual(["organization:read"]);
  });

  it("fails closed when a configured key is expired", async () => {
    const { organization } = await seedTeamAndContact(tdb);
    const secret = generateOrganizationApiKeySecret();
    const scopes = ["organization:read", "teams:provision", "teams:read"];
    const created = await registerConfiguredOrganizationApiKey(
      organization.id,
      "Expired provisioning key",
      scopes,
      secret,
    );
    await tdb
      .update(organizationApiKeys)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(organizationApiKeys.id, created.apiKey.id));

    await expect(
      registerConfiguredOrganizationApiKey(
        organization.id,
        "Expired provisioning key",
        scopes,
        secret,
      ),
    ).rejects.toThrow("configured_organization_api_key_expired");
    expect(await getOrganizationApiKeyBySecret(secret)).toBeNull();
  });
});
