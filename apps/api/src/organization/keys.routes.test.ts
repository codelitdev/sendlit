import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { eq } from "drizzle-orm";
import express from "express";

const authState = {
  userId: "",
  authKind: "session" as string,
  organizationId: "",
  scopes: [] as string[],
};

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});
mock.module("../auth/middleware", () => ({
  requireAuth: (req: any, _res: any, next: () => void) => {
    req.userId = authState.userId;
    req.authKind = authState.authKind;
    req.organizationId = authState.organizationId;
    req.organizationApiKeyId = "";
    req.organizationScopes = authState.scopes;
    next();
  },
}));

const { db } = await import("../db/client");
const schema = await import("../db/schema");
const { createOrganizationApiKey, getOrganizationApiKeyBySecret } = await import(
  "../apikey/queries"
);
const { truncateAll } = await import("../test/db");
const { activateFakeCatalog, clearCloudFakeBillingEnv, useCloudFakeBillingEnv } =
  await import("../test/billing");
const { requestApp } = await import("../test/http");
const { addOrganizationMemberByEmail, createOrganization } = await import("./queries");
const { default: organizationRoutes } = await import("./routes");

const tdb = db as unknown as import("../test/db").TestDb;

async function insertUser(name: string) {
  const [account] = await tdb
    .insert(schema.user)
    .values({
      id: crypto.randomUUID(),
      name,
      email: `${name}-${crypto.randomUUID()}@example.com`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning();
  return account!;
}

let organization: Awaited<ReturnType<typeof createOrganization>>;
let owner: Awaited<ReturnType<typeof insertUser>>;

function patchKey(keyId: string, payload: unknown) {
  const instance = express();
  instance.use(express.json());
  instance.use(organizationRoutes);
  return requestApp(
    instance,
    `/organizations/${organization.organizationId}/keys/${keyId}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
}

const auditEvents = () =>
  tdb
    .select()
    .from(schema.organizationAuditEvents)
    .where(eq(schema.organizationAuditEvents.action, "organization_key.updated"));

beforeEach(async () => {
  clearCloudFakeBillingEnv();
  await truncateAll(tdb);
  owner = await insertUser("owner");
  organization = await createOrganization(owner.id, "Acme");
  Object.assign(authState, {
    userId: owner.id,
    authKind: "session",
    organizationId: "",
    scopes: [],
  });
});

afterEach(() => {
  clearCloudFakeBillingEnv();
  delete process.env.BOOTSTRAP_TEAM_PROVISIONING_API_KEY;
});

const seedKey = (expiresAt?: Date) =>
  createOrganizationApiKey(
    organization.id,
    "CI",
    ["organization:read", "teams:read"],
    owner.id,
    expiresAt,
  );

describe("PATCH /organizations/:organizationId/keys/:keyId", () => {
  it("changes scopes on the same secret and audits the previous ones", async () => {
    const { apiKey, secret } = await seedKey();
    const response = await patchKey(apiKey.organizationApiKeyId, {
      scopes: ["teams:read", "teams:manage", "teams:manage"],
    });

    expect(response.status).toBe(200);
    const body = response.json();
    expect(body.scopes).toEqual(["teams:read", "teams:manage"]);
    expect(body.name).toBe("CI");
    expect(body.key).toBeUndefined();
    expect((await getOrganizationApiKeyBySecret(secret))?.scopes).toEqual([
      "teams:read",
      "teams:manage",
    ]);
    const [event] = await auditEvents();
    expect(event).toMatchObject({
      actorType: "user",
      actorId: owner.id,
      metadata: {
        keyId: apiKey.organizationApiKeyId,
        previousScopes: ["organization:read", "teams:read"],
        scopes: ["teams:read", "teams:manage"],
      },
    });
  });

  it("renames without touching scopes, and audits nothing for a no-op", async () => {
    const { apiKey } = await seedKey();
    const id = apiKey.organizationApiKeyId;
    expect((await patchKey(id, { name: "CI" })).status).toBe(200);
    expect(await auditEvents()).toHaveLength(0);

    const renamed = await patchKey(id, { name: " Deploys " });
    expect(renamed.json()).toMatchObject({
      name: "Deploys",
      scopes: ["organization:read", "teams:read"],
    });
    expect(await auditEvents()).toHaveLength(1);
  });

  it("rejects an empty change, no scopes and unknown scopes", async () => {
    const { apiKey } = await seedKey();
    for (const payload of [{}, { scopes: [] }, { scopes: ["root"] }, { name: " " }]) {
      const response = await patchKey(apiKey.organizationApiKeyId, payload);
      expect(response.status).toBe(400);
    }
  });

  it("refuses organization keys and organization admins", async () => {
    const { apiKey } = await seedKey();
    const change = { scopes: ["esps:manage"] };
    Object.assign(authState, {
      userId: "",
      authKind: "organization_key",
      organizationId: organization.id,
      scopes: ["teams:manage", "teams:keys", "esps:manage"],
    });
    expect((await patchKey(apiKey.organizationApiKeyId, change)).status).toBe(403);

    const admin = await insertUser("admin");
    await addOrganizationMemberByEmail(organization.id, admin.email, "admin");
    Object.assign(authState, { userId: admin.id, authKind: "session" });
    expect((await patchKey(apiKey.organizationApiKeyId, change)).status).toBe(403);
    expect(await auditEvents()).toHaveLength(0);
  });

  it("does not find revoked keys or another organization's", async () => {
    const { apiKey } = await seedKey();
    await tdb
      .update(schema.organizationApiKeys)
      .set({ revokedAt: new Date() })
      .where(eq(schema.organizationApiKeys.id, apiKey.id));
    const stranger = await insertUser("stranger");
    const other = await createOrganization(stranger.id, "Other");
    const foreign = await createOrganizationApiKey(other.id, "Foreign", ["teams:read"]);

    for (const key of [apiKey, foreign.apiKey]) {
      const response = await patchKey(key.organizationApiKeyId, { name: "Mine" });
      expect(response.status).toBe(404);
      expect(response.json()).toEqual({ error: "key_not_found" });
    }
  });

  it("refuses expired keys and keys set in the configuration", async () => {
    const expired = await seedKey(new Date(Date.now() - 1000));
    const first = await patchKey(expired.apiKey.organizationApiKeyId, { name: "New" });
    expect(first.status).toBe(409);
    expect(first.json()).toEqual({ error: "key_expired" });

    const configured = await seedKey();
    process.env.BOOTSTRAP_TEAM_PROVISIONING_API_KEY = configured.secret;
    const second = await patchKey(configured.apiKey.organizationApiKeyId, {
      name: "New",
    });
    expect(second.status).toBe(409);
    expect(second.json()).toEqual({ error: "key_managed_by_configuration" });
  });

  it("lets a plan without organization keys remove scopes but not add them", async () => {
    const { apiKey } = await seedKey();
    useCloudFakeBillingEnv();
    await activateFakeCatalog();

    const widened = await patchKey(apiKey.organizationApiKeyId, {
      scopes: ["organization:read", "teams:read", "teams:manage"],
    });
    expect([402, 403]).toContain(widened.status);
    expect(widened.json().error).toBe("plan_feature_unavailable");

    const narrowed = await patchKey(apiKey.organizationApiKeyId, {
      scopes: ["teams:read"],
    });
    expect(narrowed.status).toBe(200);
    expect(narrowed.json().scopes).toEqual(["teams:read"]);
  });
});
