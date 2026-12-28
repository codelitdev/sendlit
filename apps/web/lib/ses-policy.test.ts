import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { sesPolicy } from "./ses-policy";

describe("sesPolicy", () => {
  it("covers only the From domain and SendLit's own topics and sets", () => {
    const { Statement } = JSON.parse(
      sesPolicy({ region: "eu-west-1", domain: "example.com" }),
    );
    expect(
      Statement.map((statement: { Resource: string }) => statement.Resource),
    ).toEqual([
      "arn:aws:ses:eu-west-1:*:identity/example.com",
      "arn:aws:ses:eu-west-1:*:configuration-set/sendlit-*",
      "arn:aws:sns:eu-west-1:*:sendlit-*",
    ]);
    expect(JSON.stringify(Statement)).not.toMatch(/Delete|route53/);
  });

  it("lets DNS records only be added, and only the ones email needs", () => {
    const statements = JSON.parse(
      sesPolicy({ region: "eu-west-1", domain: "example.com", dnsRecords: true }),
    ).Statement.slice(-2);
    expect(statements.map((statement: { Action: string }) => statement.Action)).toEqual(
      ["route53:ListHostedZonesByName", "route53:ChangeResourceRecordSets"],
    );
    expect(statements[1].Condition).toEqual({
      "ForAllValues:StringLike": {
        "route53:ChangeResourceRecordSetsNormalizedRecordNames": [
          "*._domainkey.example.com",
          "bounce.example.com",
          "_dmarc.example.com",
        ],
      },
      "ForAllValues:StringEquals": {
        "route53:ChangeResourceRecordSetsRecordTypes": ["CNAME", "MX", "TXT"],
        "route53:ChangeResourceRecordSetsActions": ["CREATE"],
      },
    });
  });

  it("is the policy the docs show", async () => {
    const page = await readFile(
      new URL(
        "../../../frontlit/docs/email-marketing/connect-your-esp.md",
        import.meta.url,
      ),
      "utf8",
    );
    const shown = [...page.matchAll(/```json\n([\s\S]*?)```/g)].map(([, json]) =>
      JSON.parse(json ?? ""),
    );
    const options = { region: "REGION", domain: "example.com" };
    expect(shown).toEqual([
      JSON.parse(sesPolicy(options)),
      JSON.parse(sesPolicy({ ...options, dnsRecords: true })).Statement.slice(-2),
      JSON.parse(sesPolicy({ ...options, teamDomains: true })),
    ]);
  });
});
