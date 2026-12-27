import { beforeEach, describe, expect, it, mock, vi } from "bun:test";
import { eq } from "drizzle-orm";
import express from "express";

const requestContext = { teamId: "", userId: "" };

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});
mock.module("../auth/middleware", () => ({
  requireAuth: (req: any, _res: any, next: () => void) => {
    req.authKind = "session";
    req.userId = requestContext.userId;
    next();
  },
}));
mock.module("../auth/require-team", () => ({
  requireTeam: (req: any, _res: any, next: () => void) => {
    req.teamId = requestContext.teamId;
    next();
  },
}));
mock.module("../observability", () => ({
  captureEvent: vi.fn(),
  captureError: vi.fn(),
}));

const { db } = await import("../db/client");
const { teamMembers } = await import("../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
type TestDb = import("../test/db").TestDb;
const { requestApp } = await import("../test/http");
const { createEspConfig } = await import("../settings/esp/queries");
const { getFeedbackConnectionForTeamEsp } = await import(
  "./feedback-connection-queries"
);
const { default: feedbackRoutes } = await import("./feedback-routes");

const tdb = db as unknown as TestDb;
const app = express().use(express.json()).use(feedbackRoutes);

const send = (path: string, method: string, body?: unknown) =>
  requestApp(app, path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  await truncateAll(tdb);
});

describe("ESP feedback routes", () => {
  it("lets only team admins change an ESP's bounce feedback", async () => {
    const { team, account } = await seedTeamAndContact(tdb);
    const esp = await createEspConfig(team.id, {
      name: "Resend",
      provider: "resend",
      host: "smtp.resend.com",
      port: 587,
      secure: false,
    });
    requestContext.teamId = team.id;
    requestContext.userId = account.id;
    const path = `/settings/esps/${esp.espId}/feedback`;
    const setRole = (role: string) =>
      tdb.update(teamMembers).set({ role }).where(eq(teamMembers.teamId, team.id));

    await setRole("admin");
    expect((await send(path, "PUT", { credential: "whsec_real" })).status).toBe(200);
    const before = await getFeedbackConnectionForTeamEsp(team.id, esp.id);

    await setRole("member");
    for (const [target, method, body] of [
      [path, "PUT", { credential: "whsec_forged" }],
      [`${path}/rotate`, "POST", { credential: "whsec_forged" }],
      [`${path}/test`, "POST", {}],
      [path, "DELETE", undefined],
    ] as const) {
      const response = await send(target, method, body);
      expect(response.status).toBe(403);
      expect((await response.json()) as unknown).toEqual({
        error: "team_esp_disabled",
      });
    }
    expect(await getFeedbackConnectionForTeamEsp(team.id, esp.id)).toEqual(before);
    expect((await send(path, "GET")).status).toBe(200);

    await setRole("admin");
    expect((await send(path, "DELETE")).status).toBe(204);
  });
});
