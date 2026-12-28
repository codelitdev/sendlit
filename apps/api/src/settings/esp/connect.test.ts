import { beforeEach, describe, expect, it, mock } from "bun:test";
import { espKeyCredentialsSchema } from "@sendlit/api-contract";
import { eq } from "drizzle-orm";

mock.module("../../db/client", async () => {
  const { makeTestDb } = await import("../../test/db");
  return { db: await makeTestDb() };
});
/** Public DNS: who serves each zone, and TXT records. */
let publicDns: { ns: Record<string, string[]>; txt: Record<string, string> };
const answer = async (value: unknown) => {
  if (!value) throw Object.assign(new Error("no record"), { code: "ENOTFOUND" });
  return value;
};
const nothing = () => answer(null);
const lookups = {
  resolveTxt: (name: string) =>
    answer(publicDns.txt[name] && [[publicDns.txt[name]]]) as Promise<string[][]>,
  resolveMx: nothing,
  resolveCname: nothing,
  resolveNs: (name: string) => answer(publicDns.ns[name]) as Promise<string[]>,
};
const dns = await import("../../utils/dns");
// Taken now: mocking the module also changes `dns`.
const { findDnsZone } = dns;
mock.module("../../utils/dns", () => ({
  ...dns,
  freshDnsLookups: () => lookups,
  findDnsZone: (domain: string) => findDnsZone(domain, lookups),
}));
const events: any[] = [];
mock.module("../../observability", () => ({
  captureEvent: (event: unknown) => events.push(event),
  captureError: () => undefined,
}));

/** An AWS account: what it holds, what was asked of it, and what the key may
 * not do (or a whole-key failure). */
const ACCOUNT = "111122223333";
type Identity = { mailFrom?: string; mailFromStatus?: string };
let aws: {
  identities: Map<string, Identity>;
  configurationSets: Set<string>;
  destinations: Set<string>;
  zones: { Id: string; Name: string; Config?: { PrivateZone: boolean } }[];
  /** Records in the zones, as `TYPE name`. */
  records: Map<string, string>;
  calls: { name: string; input: any }[];
  denied: Set<string>;
  notFound: Set<string>;
  failure: Error | null;
};
const failure = (name: string, httpStatusCode?: number) =>
  Object.assign(new Error(`User: arn:aws:iam::${ACCOUNT}:user/jane is refused`), {
    name,
    $metadata: { httpStatusCode },
  });

const sesSdk = await import("@aws-sdk/client-sesv2");
const snsSdk = await import("@aws-sdk/client-sns");
const route53Sdk = await import("@aws-sdk/client-route-53");
const missing = () =>
  new sesSdk.NotFoundException({ message: "no", $metadata: { httpStatusCode: 404 } });
const exists = () => new sesSdk.AlreadyExistsException({ message: "x", $metadata: {} });

function respond(name: string, input: any) {
  if (aws.failure) throw aws.failure;
  if (aws.denied.has(name)) throw failure("AccessDeniedException", 403);
  if (aws.notFound.has(name)) throw missing();
  switch (name) {
    case "GetEmailIdentityCommand": {
      const identity = aws.identities.get(input.EmailIdentity);
      if (!identity) throw missing();
      return {
        DkimAttributes: { Status: "PENDING", Tokens: ["t1", "t2", "t3"] },
        MailFromAttributes: {
          MailFromDomain: identity.mailFrom,
          MailFromDomainStatus: identity.mailFromStatus,
        },
      };
    }
    case "CreateEmailIdentityCommand":
      if (aws.identities.has(input.EmailIdentity)) throw exists();
      aws.identities.set(input.EmailIdentity, {});
      return {};
    case "PutEmailIdentityMailFromAttributesCommand":
      aws.identities.set(input.EmailIdentity, { mailFrom: input.MailFromDomain });
      return {};
    case "CreateTopicCommand":
      return { TopicArn: `arn:aws:sns:eu-west-1:${ACCOUNT}:${input.Name}` };
    case "CreateConfigurationSetCommand":
      if (aws.configurationSets.has(input.ConfigurationSetName)) throw exists();
      aws.configurationSets.add(input.ConfigurationSetName);
      return {};
    case "CreateConfigurationSetEventDestinationCommand":
      if (aws.destinations.has(input.ConfigurationSetName)) throw exists();
      aws.destinations.add(input.ConfigurationSetName);
      return {};
    case "ListHostedZonesByNameCommand":
      return { HostedZones: aws.zones };
    case "ChangeResourceRecordSetsCommand":
      for (const { ResourceRecordSet: set } of input.ChangeBatch.Changes) {
        const key = `${set.Type} ${set.Name}`;
        if (aws.records.has(key)) {
          throw new route53Sdk.InvalidChangeBatch({ message: "exists", $metadata: {} });
        }
        aws.records.set(key, set.ResourceRecords[0].Value);
      }
      return {};
    default:
      return {};
  }
}
class FakeClient {
  async send(command: any) {
    const name = command.constructor.name;
    aws.calls.push({ name, input: command.input });
    return respond(name, command.input);
  }
}
mock.module("@aws-sdk/client-sesv2", () => ({ ...sesSdk, SESv2Client: FakeClient }));
mock.module("@aws-sdk/client-sns", () => ({ ...snsSdk, SNSClient: FakeClient }));
mock.module("@aws-sdk/client-route-53", () => ({
  ...route53Sdk,
  Route53Client: FakeClient,
}));

const { db } = await import("../../db/client");
const { espConfigs, espFeedbackConnections, organizations } = await import(
  "../../db/schema"
);
const { seedTeamAndContact, truncateAll } = await import("../../test/db");
type TestDb = import("../../test/db").TestDb;
const { decryptSecret } = await import("../../utils/secret-crypto");
const { withSesConfigurationSet } = await import(
  "../../delivery-feedback/ses-configuration-set"
);
const { upsertFeedbackConnection, disableFeedbackConnection } = await import(
  "../../delivery-feedback/feedback-connection-queries"
);
const { connectEsp, replaceEspKey, runEspSetup } = await import("./connect");
const {
  createEspConfig,
  decryptEspCredentials,
  deleteEspConfig,
  getEspConfigByEspId,
  transitionEspConfig,
  updateEspConfig,
} = await import("./queries");
const { sesSmtpPassword } = await import("./ses-smtp");

const tdb = db as unknown as TestDb;
const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const credentials = {
  provider: "ses" as const,
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: SECRET,
  region: "eu-west-1",
};
const input = { name: "SES", fromEmail: "news@shop.test-domain.com", credentials };
const DOMAIN = "shop.test-domain.com";

let owner: { ownerScope: "team"; teamId: string };
const connection = async (espConfigId: string) =>
  (
    await db
      .select()
      .from(espFeedbackConnections)
      .where(eq(espFeedbackConnections.espConfigId, espConfigId))
  )[0];
const called = (name: string) => aws.calls.filter((call) => call.name === name);
const stored = async (espId: string) =>
  (await getEspConfigByEspId(owner.teamId, espId))!;

beforeEach(async () => {
  await truncateAll(tdb);
  process.env.PROTOCOL = "https";
  process.env.DOMAIN = "api.sendlit.test";
  events.length = 0;
  publicDns = { ns: {}, txt: {} };
  aws = {
    identities: new Map(),
    configurationSets: new Set(),
    destinations: new Set(),
    zones: [],
    records: new Map(),
    calls: [],
    denied: new Set(),
    notFound: new Set(),
    failure: null,
  };
  const { team } = await seedTeamAndContact(tdb);
  owner = { ownerScope: "team", teamId: team.id };
});

describe("SES SMTP password", () => {
  it("matches AWS's published algorithm", () => {
    // From the Python script in AWS's SES developer guide.
    expect(sesSmtpPassword(SECRET, "us-east-1")).toBe(
      "BLBM/9hSUELfq8Gw+rU1YcBjkOxGbhT2XG763xVLGWL9",
    );
    expect(sesSmtpPassword(SECRET, "eu-west-1")).toBe(
      "BMW5RDrXmmVs0lV7GpI4oLkHXpZ4stDsk6q91z1g38Pk",
    );
  });
});

describe("the key that is entered", () => {
  const accepts = (change: object) =>
    espKeyCredentialsSchema.safeParse({ ...credentials, ...change }).success;

  it("takes only a real region, since it becomes a hostname", () => {
    expect(accepts({})).toBe(true);
    expect(accepts({ region: "us-gov-west-1" })).toBe(true);
    for (const region of [
      "evil.com/",
      "eu-west-1.evil.com",
      "eu-west-1\n.evil.com",
      "a@evil",
      "cn-north-1",
      "",
    ]) {
      expect(accepts({ region })).toBe(false);
    }
  });

  it("refuses temporary keys", () => {
    expect(accepts({ accessKeyId: "ASIAIOSFODNN7EXAMPLE" })).toBe(false);
  });
});

describe("connecting SES with a key", () => {
  it("sets up a fresh account and sends with a derived password", async () => {
    const { esp, setup } = await connectEsp(owner, input);

    expect(setup).toMatchObject({
      domain: { status: "done" },
      bounceDomain: { status: "done" },
      bounceNotifications: { status: "done" },
    });
    expect(esp).toMatchObject({
      provider: "ses",
      connectionType: "api_key",
      host: "email-smtp.eu-west-1.amazonaws.com",
      port: 587,
      username: credentials.accessKeyId,
      status: "draft",
    });
    // Sending reads only the derived password, and insists on TLS.
    expect(decryptEspCredentials(esp)).toMatchObject({
      password: sesSmtpPassword(SECRET, "eu-west-1"),
      requireTLS: true,
    });
    expect(decryptSecret(esp.encryptedSecret!)).not.toContain(SECRET);
    expect(aws.identities.get(DOMAIN)).toEqual({ mailFrom: `bounce.${DOMAIN}` });
    expect(
      called("PutEmailIdentityMailFromAttributesCommand")[0].input.BehaviorOnMxFailure,
    ).toBe("USE_DEFAULT_VALUE");

    const feedback = await connection(esp.id);
    const name = `sendlit-${feedback.connectionId}`;
    const topicArn = `arn:aws:sns:eu-west-1:${ACCOUNT}:${name}`;
    expect(feedback).toMatchObject({
      expectedTopicArn: topicArn,
      sesConfigurationSet: name,
    });
    expect(called("SubscribeCommand")[0].input).toEqual({
      TopicArn: topicArn,
      Protocol: "https",
      Endpoint: `https://api.sendlit.test/webhooks/esp/ses/${feedback.connectionId}`,
    });
    // Only SES, for this account and this configuration set, may publish.
    const policy = JSON.parse(
      called("SetTopicAttributesCommand")[0].input.AttributeValue,
    );
    expect(policy.Statement).toEqual([
      {
        Effect: "Allow",
        Principal: { Service: "ses.amazonaws.com" },
        Action: "sns:Publish",
        Resource: topicArn,
        Condition: {
          StringEquals: {
            "AWS:SourceAccount": ACCOUNT,
            "AWS:SourceArn": `arn:aws:ses:eu-west-1:${ACCOUNT}:configuration-set/${name}`,
          },
        },
      },
    ]);
  });

  it("returns the DNS records SES expects, with their values", async () => {
    const { setup } = await connectEsp(owner, input);
    const records = setup.domainAuthentication.records;
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "CNAME",
        name: `t2._domainkey.${DOMAIN}`,
        value: "t2.dkim.amazonses.com",
      }),
    );
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "MX",
        name: `bounce.${DOMAIN}`,
        value: "10 feedback-smtp.eu-west-1.amazonses.com",
      }),
    );
    expect(records.filter((record) => record.value === null)).toEqual([]);
  });

  it("uses an existing domain as it is", async () => {
    aws.identities.set(DOMAIN, { mailFrom: `mail.${DOMAIN}` });
    const { setup } = await connectEsp(owner, input);

    expect(setup.domain.status).toBe("done");
    expect(called("CreateEmailIdentityCommand")).toEqual([]);
    expect(called("PutEmailIdentityMailFromAttributesCommand")).toEqual([]);
    expect(setup.domainAuthentication.records).toContainEqual(
      expect.objectContaining({ type: "MX", name: `mail.${DOMAIN}` }),
    );
  });

  it("reports a step SES has no answer for yet instead of failing", async () => {
    aws.notFound.add("PutEmailIdentityMailFromAttributesCommand");
    aws.notFound.add("CreateConfigurationSetEventDestinationCommand");
    const { setup } = await connectEsp(owner, input);
    const failed = { status: "failed", code: "setup_failed" };
    expect(setup).toMatchObject({
      domain: { status: "done" },
      bounceDomain: failed,
      bounceNotifications: failed,
    });
    // The records listed are the ones setup will ask for once it works.
    expect(setup.domainAuthentication.records[0].name).toBe(`bounce.${DOMAIN}`);
  });

  it("asks SES to look for its bounce domain again once it gave up", async () => {
    aws.identities.set(DOMAIN, {
      mailFrom: `bounce.${DOMAIN}`,
      mailFromStatus: "FAILED",
    });
    await connectEsp(owner, input);
    expect(called("PutEmailIdentityMailFromAttributesCommand")).toHaveLength(1);
  });

  it("saves nothing for a key AWS refuses or can't be asked about", async () => {
    const before = await db.select().from(espConfigs);
    aws.failure = failure("InvalidSignatureException", 403);
    await expect(connectEsp(owner, input)).rejects.toThrow("esp_key_invalid");
    aws.failure = failure("TimeoutError");
    await expect(connectEsp(owner, input)).rejects.toThrow("esp_provider_unavailable");
    expect(await db.select().from(espConfigs)).toHaveLength(before.length);
  });

  it.each([
    ["GetEmailIdentityCommand", "ses:GetEmailIdentity", "domain"],
    ["CreateEmailIdentityCommand", "ses:CreateEmailIdentity", "domain"],
    [
      "PutEmailIdentityMailFromAttributesCommand",
      "ses:PutEmailIdentityMailFromAttributes",
      "bounceDomain",
    ],
    ["CreateTopicCommand", "sns:CreateTopic", "bounceNotifications"],
    ["SetTopicAttributesCommand", "sns:SetTopicAttributes", "bounceNotifications"],
    [
      "CreateConfigurationSetCommand",
      "ses:CreateConfigurationSet",
      "bounceNotifications",
    ],
    [
      "CreateConfigurationSetEventDestinationCommand",
      "ses:CreateConfigurationSetEventDestination",
      "bounceNotifications",
    ],
    ["SubscribeCommand", "sns:Subscribe", "bounceNotifications"],
  ] as const)(
    "names the permission %s needs, and finishes on a second run",
    async (command, permission, step) => {
      aws.denied.add(command);
      const { esp, setup } = await connectEsp(owner, input);
      expect(setup[step]).toEqual({
        status: "failed",
        code: "permission_missing",
        permission,
      });
      // AWS's text holds account ids and user names: none of it gets out.
      expect(JSON.stringify([setup, events])).not.toContain("jane");
      // Until the whole path works, no message names the configuration set.
      if (step === "bounceNotifications") {
        expect(await withSesConfigurationSet(esp.id)).toBeUndefined();
        expect(setup.domain.status).toBe("done");
      } else {
        expect(setup.bounceNotifications.status).toBe("done");
      }

      aws.denied.clear();
      const again = await runEspSetup(esp);
      expect(again).toMatchObject({
        domain: { status: "done" },
        bounceDomain: { status: "done" },
        bounceNotifications: { status: "done" },
      });
      expect(await db.select().from(espFeedbackConnections)).toHaveLength(1);
    },
  );

  it("leaves bounce notifications set up by hand alone", async () => {
    const { esp } = await connectEsp(owner, input);
    await upsertFeedbackConnection({
      teamId: owner.teamId,
      espConfigId: esp.id,
      provider: "ses",
      expectedTopicArn: `arn:aws:sns:eu-west-1:${ACCOUNT}:my-own-topic`,
    });
    // Their topic doesn't get SendLit's events, so the set is no longer named.
    expect(await withSesConfigurationSet(esp.id)).toBeUndefined();
    expect((await runEspSetup(esp)).bounceNotifications).toEqual({
      status: "skipped",
      code: "configured_manually",
    });
  });

  it("skips bounce notifications without a public HTTPS address", async () => {
    process.env.PROTOCOL = "http";
    process.env.DOMAIN = "localhost:4000";
    const { setup } = await connectEsp(owner, input);
    expect(setup.bounceNotifications).toEqual({
      status: "skipped",
      code: "public_url_required",
    });
    expect(called("CreateTopicCommand")).toEqual([]);
  });
});

describe("DNS records in Route 53", () => {
  const ZONE = "test-domain.com";
  const added = { ...input, addDnsRecords: true };
  beforeEach(() => {
    publicDns.ns[ZONE] = ["ns-1.awsdns-01.co.uk", "ns-2.awsdns-02.com"];
    aws.zones = [
      { Id: "ZPRIVATE", Name: `${ZONE}.`, Config: { PrivateZone: true } },
      { Id: "ZPUBLIC", Name: `${ZONE}.` },
      { Id: "ZOTHER", Name: "test-domain.net." },
    ];
  });

  it("adds what is missing to the public zone, and only creates", async () => {
    const { setup } = await connectEsp(owner, added);
    expect(setup.dnsRecords).toEqual({ status: "done" });
    expect(Object.fromEntries(aws.records)).toEqual({
      [`CNAME t1._domainkey.${DOMAIN}`]: "t1.dkim.amazonses.com",
      [`CNAME t2._domainkey.${DOMAIN}`]: "t2.dkim.amazonses.com",
      [`CNAME t3._domainkey.${DOMAIN}`]: "t3.dkim.amazonses.com",
      [`MX bounce.${DOMAIN}`]: "10 feedback-smtp.eu-west-1.amazonses.com",
      [`TXT bounce.${DOMAIN}`]: '"v=spf1 include:amazonses.com ~all"',
      [`TXT _dmarc.${DOMAIN}`]: '"v=DMARC1; p=none;"',
    });
    for (const { input } of called("ChangeResourceRecordSetsCommand")) {
      expect(input.HostedZoneId).toBe("ZPUBLIC");
      expect(input.ChangeBatch.Changes[0].Action).toBe("CREATE");
    }
  });

  it("doesn't touch DNS unless asked", async () => {
    const { setup } = await connectEsp(owner, input);
    expect(setup.dnsRecords).toEqual({ status: "skipped", code: "not_requested" });
    expect(called("ListHostedZonesByNameCommand")).toEqual([]);
  });

  it.each([
    ["another host", { [ZONE]: ["ns1.example-dns.com"] }],
    ["a lookalike", { [ZONE]: ["ns-1.awsdns-01.com.evil.net"] }],
    // The subdomain has its own zone, so Route 53 doesn't answer for it.
    ["a delegated subdomain", { [DOMAIN]: ["ns1.example-dns.com"] }],
  ])("leaves a domain at %s alone", async (_, ns) => {
    Object.assign(publicDns.ns, ns);
    const { setup } = await connectEsp(owner, added);
    expect(setup.dnsRecords).toEqual({
      status: "skipped",
      code: "dns_hosted_elsewhere",
    });
    expect(aws.records.size).toBe(0);
  });

  it("doesn't guess between zones", async () => {
    aws.zones.push({ Id: "ZTWIN", Name: `${ZONE}.` });
    const failed = { status: "failed", code: "dns_zone_not_found" };
    const { esp, setup } = await connectEsp(owner, added);
    expect(setup.dnsRecords).toEqual(failed as any);
    aws.zones = [];
    const again = await runEspSetup(esp, { addDnsRecords: true });
    expect(again.dnsRecords).toEqual(failed as any);
    expect(aws.records.size).toBe(0);
  });

  it("keeps a record that exists and adds the rest", async () => {
    aws.records.set(`MX bounce.${DOMAIN}`, "10 theirs");
    const { setup } = await connectEsp(owner, added);
    expect(setup.dnsRecords).toEqual({
      status: "failed",
      code: "dns_records_incomplete",
    });
    expect(aws.records.get(`MX bounce.${DOMAIN}`)).toBe("10 theirs");
    expect(aws.records.size).toBe(6);
  });

  it("doesn't add a bounce domain outside the key's policy", async () => {
    aws.identities.set(DOMAIN, { mailFrom: `mail.${DOMAIN}` });
    const { setup } = await connectEsp(owner, added);
    expect(setup.dnsRecords.code).toBe("dns_records_incomplete");
    expect([...aws.records.keys()].some((key) => key.includes(" mail."))).toBe(false);
  });

  it("never overrides a parent's DMARC policy", async () => {
    publicDns.txt[`_dmarc.${ZONE}`] = "v=DMARC1; p=reject;";
    await connectEsp(owner, added);
    expect(aws.records.has(`TXT _dmarc.${DOMAIN}`)).toBe(false);
  });

  it("doesn't take a failed DMARC lookup for a missing record", async () => {
    const { resolveTxt } = lookups;
    lookups.resolveTxt = async (name) => {
      if (name === `_dmarc.${ZONE}`) throw new Error("dns_timeout");
      return resolveTxt(name);
    };
    try {
      const { setup } = await connectEsp(owner, added);
      expect(setup.dnsRecords.code).toBe("dns_records_incomplete");
      expect(aws.records.has(`TXT _dmarc.${DOMAIN}`)).toBe(false);
    } finally {
      lookups.resolveTxt = resolveTxt;
    }
  });

  it.each([
    ["ListHostedZonesByNameCommand", "route53:ListHostedZonesByName"],
    ["ChangeResourceRecordSetsCommand", "route53:ChangeResourceRecordSets"],
  ])("names the permission %s needs", async (command, permission) => {
    aws.denied.add(command);
    const { setup } = await connectEsp(owner, added);
    expect(setup.dnsRecords).toEqual({
      status: "failed",
      code: "permission_missing",
      permission,
    });
    expect(setup.domain.status).toBe("done");
  });
});

describe("changing how an ESP connects", () => {
  it("replaces both secrets and needs a new test", async () => {
    const { esp } = await connectEsp(owner, input);
    await db
      .update(espConfigs)
      .set({ status: "active", lastTestStatus: "success" })
      .where(eq(espConfigs.id, esp.id));
    await db.update(espFeedbackConnections).set({ status: "healthy" });
    aws.denied.add("SubscribeCommand");

    const replaced = await replaceEspKey(owner, esp.espId, {
      ...credentials,
      region: "us-east-1",
    });
    expect(replaced!.esp).toMatchObject({
      host: "email-smtp.us-east-1.amazonaws.com",
      status: "draft",
      lastTestStatus: null,
      secretVersion: esp.secretVersion + 1,
    });
    expect(replaced!.esp.encryptedManagementSecret).not.toBe(
      esp.encryptedManagementSecret,
    );
    // The old region's set doesn't exist in the new one, so bounces aren't
    // known to work until one arrives.
    expect((await connection(esp.id)).status).toBe("pending");
    expect(await withSesConfigurationSet(esp.id)).toBeUndefined();
  });

  it("moves an SMTP ESP to a key", async () => {
    const smtp = await createEspConfig(owner.teamId, {
      name: "Old",
      provider: "smtp",
      host: "smtp.example.com",
      port: 25,
      secure: false,
      password: "old",
      fromEmail: input.fromEmail,
    });
    await expect(runEspSetup(smtp)).rejects.toThrow("esp_not_connected_with_key");
    const moved = await replaceEspKey(owner, smtp.espId, credentials);
    expect(moved!.esp).toMatchObject({ provider: "ses", connectionType: "api_key" });
    expect(moved!.setup.bounceNotifications.status).toBe("done");
  });

  it("can't be pointed at another server without full SMTP settings", async () => {
    const { esp } = await connectEsp(owner, input);
    for (const change of [
      { host: "smtp.evil.com" },
      { port: 25 },
      { secure: true },
      { provider: "smtp" as const },
      { username: "x" },
      { password: "x" },
      { host: "smtp.evil.com", port: 25, secure: false, password: "" },
    ]) {
      await expect(updateEspConfig(owner.teamId, esp.espId, change)).rejects.toThrow(
        "esp_managed_by_key",
      );
    }
    // The dashboard sends unchanged settings along with a new name.
    const renamed = await updateEspConfig(owner.teamId, esp.espId, {
      name: "Renamed",
      host: esp.host,
      port: esp.port,
      secure: esp.secure,
      username: esp.username!,
    });
    expect(renamed).toMatchObject({ name: "Renamed", connectionType: "api_key" });

    const smtp = await updateEspConfig(owner.teamId, esp.espId, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "me",
      password: "mine",
    });
    expect(smtp).toMatchObject({
      connectionType: "smtp",
      encryptedManagementSecret: null,
      status: "draft",
    });
    // Nothing reports to SendLit's topic any more, so it can't look healthy.
    expect((await connection(esp.id)).status).toBe("retiring");
  });

  it("drops both secrets when retired", async () => {
    const { esp } = await connectEsp(owner, input);
    await db
      .update(espConfigs)
      .set({ status: "active" })
      .where(eq(espConfigs.id, esp.id));
    await transitionEspConfig(await stored(esp.espId), "retire", { cancel: true });
    const retired = await stored(esp.espId);
    expect(retired.encryptedSecret).toBeNull();
    expect(retired.encryptedManagementSecret).toBeNull();
    await expect(replaceEspKey(owner, esp.espId, credentials)).rejects.toThrow(
      "invalid_lifecycle_transition",
    );
    await expect(runEspSetup(retired)).rejects.toThrow("invalid_lifecycle_transition");
  });

  it("deletes a draft that was never live, with the connection setup made", async () => {
    const { esp } = await connectEsp(owner, input);
    expect(await deleteEspConfig(owner.teamId, esp.espId)).toBe(true);
    expect(await db.select().from(espFeedbackConnections)).toEqual([]);

    const live = (await connectEsp(owner, input)).esp;
    await db
      .update(espConfigs)
      .set({ activatedAt: new Date() })
      .where(eq(espConfigs.id, live.id));
    await expect(deleteEspConfig(owner.teamId, live.espId)).rejects.toThrow(
      "esp_has_delivery_history",
    );
  });

  it("can't touch another team's ESP", async () => {
    const { esp } = await connectEsp(owner, input);
    const other = { ownerScope: "team" as const, teamId: crypto.randomUUID() };
    expect(await replaceEspKey(other, esp.espId, credentials)).toBeNull();
  });
});

describe("the configuration set on outgoing mail", () => {
  it("replaces the caller's value, whatever its case", async () => {
    const { esp } = await connectEsp(owner, input);
    const name = (await connection(esp.id)).sesConfigurationSet!;
    expect(
      await withSesConfigurationSet(esp.id, {
        "x-ses-configuration-set": "mine",
        "X-Other": "kept",
      }),
    ).toEqual({ "X-Other": "kept", "X-SES-CONFIGURATION-SET": name });

    await disableFeedbackConnection(owner.teamId, esp.id);
    expect(await withSesConfigurationSet(esp.id)).toBeUndefined();
  });

  it("drops the caller's value on a shared ESP set up by hand", async () => {
    const [organization] = await db.select().from(organizations).limit(1);
    const ses = {
      name: "Shared",
      provider: "ses",
      host: "email-smtp.eu-west-1.amazonaws.com",
    };
    const [shared] = await db
      .insert(espConfigs)
      .values({
        ...ses,
        ownerScope: "organization",
        organizationId: organization.id,
      })
      .returning();
    const [own] = await db
      .insert(espConfigs)
      .values({ ...ses, ...owner })
      .returning();
    const headers = { "X-SES-Configuration-Set": "mine" };
    expect(await withSesConfigurationSet(shared.id, headers)).toEqual({});
    // On its own ESP a team decides for itself.
    expect(await withSesConfigurationSet(own.id, headers)).toEqual(headers);
  });
});
