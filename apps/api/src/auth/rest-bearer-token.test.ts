import { afterAll, beforeEach, describe, expect, it, mock, vi } from "bun:test";
import express from "express";

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db.js");
  return { db: await makeTestDb(), pool: { end: vi.fn() } };
});

const mocks = {
  verifyBearerToken: vi.fn(),
};

mock.module("./better-auth", () => ({
  SESSION_COOKIE_NAME: "sendlit.session_token",
  auth: {
    api: {
      getSession: vi.fn(async () => null),
    },
  },
  authIssuer: "https://sendlit.test/api/auth",
  mcpProtectedResourceMetadataUrl:
    "https://sendlit.test/.well-known/oauth-protected-resource/mcp",
  mcpResourceUrl: "https://sendlit.test/mcp",
  validOAuthAudiences: ["https://sendlit.test", "https://sendlit.test/mcp"],
  oauthResourceClient: {
    getActions: () => ({ verifyBearerToken: mocks.verifyBearerToken }),
  },
}));

mock.module("better-auth/node", () => ({
  fromNodeHeaders: vi.fn((headers) => headers),
}));

const { default: contactsRoutes } = await import("../contacts/routes");
const { db } = await import("../db/client");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
const { requestApp } = await import("../test/http");
type TestDb = import("../test/db").TestDb;

const tdb = db as unknown as TestDb;

describe("REST bearer token authentication", () => {
  beforeEach(async () => {
    await truncateAll(tdb);
    mocks.verifyBearerToken.mockReset();
  });

  afterAll(async () => {
    await tdb.$client.close();
  });

  it("accepts a Better Auth OAuth access token on REST routes", async () => {
    const { account, contact } = await seedTeamAndContact(tdb, {
      account: { email: "owner@example.com" },
      contact: { email: "reader@example.com" },
    });
    mocks.verifyBearerToken.mockResolvedValueOnce({
      iss: "https://sendlit.test/api/auth",
      sub: account.id,
      azp: "sendlit-local-token",
      scope: "contacts:read",
      aud: "https://sendlit.test",
    });

    const response = await requestApp(express().use(contactsRoutes), "/contacts", {
      headers: { authorization: "Bearer valid-oauth-token" },
    });

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({
      total: 1,
      items: [
        {
          contactId: contact.contactId,
          email: "reader@example.com",
        },
      ],
    });
    expect(mocks.verifyBearerToken).toHaveBeenCalledWith(
      "valid-oauth-token",
      expect.objectContaining({
        verifyOptions: expect.objectContaining({
          issuer: "https://sendlit.test/api/auth",
        }),
      }),
    );
  });
});
