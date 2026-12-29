import { beforeEach, describe, expect, it, mock } from "bun:test";
import { teamKeyContext, toolHarness } from "../../test/mcp";

mock.module("../../db/client", async () => {
  const { makeTestDb } = await import("../../test/db");
  return { db: await makeTestDb() };
});

const { db } = await import("../../db/client");
const { seedTeamAndContact, truncateAll } = await import("../../test/db");
type TestDb = import("../../test/db").TestDb;
const { generalSettingsTools } = await import("./general-settings");

const tdb = db as unknown as TestDb;
const context = { ...teamKeyContext };
const { call } = toolHarness(generalSettingsTools(), context);

const bristol = {
  line1: "18 Harbour Lane",
  city: "Bristol",
  postalCode: "BS1 4RN",
  country: "GB",
};

beforeEach(async () => {
  await truncateAll(tdb);
  const { team } = await seedTeamAndContact(tdb);
  context.teamId = team.id;
});

describe("MCP general settings tools", () => {
  it("sets, returns and clears the postal address", async () => {
    await expect(
      call("update_general_settings", { postalAddress: bristol }),
    ).resolves.toEqual({ postalAddress: bristol, updatedAt: expect.any(String) });
    await expect(call("get_general_settings")).resolves.toMatchObject({
      postalAddress: bristol,
    });
    await expect(
      call("update_general_settings", { postalAddress: null }),
    ).resolves.toMatchObject({ postalAddress: null });
  });

  it("maps an unknown country to validation_failed, as REST's 400", async () => {
    await expect(
      call("update_general_settings", { postalAddress: { ...bristol, country: "UK" } }),
    ).resolves.toMatchObject({
      error: {
        code: "validation_failed",
        safeDetails: { reason: "postal_country_invalid" },
      },
    });
  });
});
