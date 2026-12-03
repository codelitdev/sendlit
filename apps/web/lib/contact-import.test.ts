import { describe, expect, it } from "bun:test";
import { importsSubscribed, toImportRows } from "./contact-import";

const csv = (headers: string[], rows: Record<string, string>[]) => ({
  fileName: "export.csv",
  headers,
  rows,
});

describe("toImportRows", () => {
  it("gives every row the file's status when there is no status column", () => {
    const file = csv(
      ["Email Address", "First Name"],
      [{ "Email Address": "a@example.com", "First Name": "Ann" }],
    );
    const mapping = { "Email Address": "email", "First Name": "first_name" } as const;
    expect(toImportRows(file, mapping, "unsubscribed")).toEqual([
      { row: 2, email: "a@example.com", name: "Ann", status: "unsubscribed" },
    ]);
    expect(toImportRows(file, mapping, "bounced")[0].status).toBe("bounced");
    expect(toImportRows(file, mapping)[0]).not.toHaveProperty("status");
  });

  it("reads Mailchimp's quoted tags", () => {
    const file = csv(
      ["Email Address", "TAGS"],
      [{ "Email Address": "a@example.com", TAGS: '"Early access","VIP"' }],
    );
    expect(
      toImportRows(file, { "Email Address": "email", TAGS: "tags" })[0].tags,
    ).toEqual(["Early access", "VIP"]);
  });

  it("uses the status column when there is one", () => {
    const file = csv(
      ["email", "status", "tier"],
      [{ email: "a@example.com", status: "Paused", tier: "premium" }],
    );
    const mapping = {
      email: "email",
      status: "status",
      tier: "tag_from_value",
    } as const;
    expect(toImportRows(file, mapping, "unsubscribed")).toEqual([
      { row: 2, email: "a@example.com", status: "Paused", tags: ["tier:premium"] },
    ]);
  });
});

describe("consent on import", () => {
  it("keeps the opt-in date and knows when the importer must confirm consent", () => {
    const file = {
      fileName: "members.csv",
      headers: ["Email", "OPTIN_TIME", "Status"],
      rows: [
        {
          Email: "a@example.com",
          OPTIN_TIME: "2024-05-06 07:08:09",
          Status: "subscribed",
        },
        { Email: "b@example.com", OPTIN_TIME: "", Status: "unsubscribed" },
      ],
    };
    const mapping = {
      Email: "email",
      OPTIN_TIME: "opted_in_at",
      Status: "status",
    } as const;
    const rows = toImportRows(file, mapping);
    expect(rows[0].optedInAt).toBe("2024-05-06 07:08:09");
    expect(rows[1]).not.toHaveProperty("optedInAt");
    expect(importsSubscribed(rows)).toBe(true);
    expect(importsSubscribed([rows[1]])).toBe(false);
    expect(importsSubscribed(toImportRows(file, mapping, "subscribed").slice(1))).toBe(
      false,
    );
  });
});
