import {
  ChangeResourceRecordSetsCommand,
  InvalidChangeBatch,
  ListHostedZonesByNameCommand,
  Route53Client,
} from "@aws-sdk/client-route-53";
import type { DomainAuthentication } from "@sendlit/api-contract";
import type { SesManagementCredentials } from "../../delivery/domain-providers";
import { findDnsZone, freshDnsLookups, isNoSuchRecord } from "../../utils/dns";
import { findDmarc } from "./domain-auth";
import { call, EspSetupError } from "./ses-setup";

/**
 * Adds an ESP's DNS records to the customer's Route 53 zone. It only ever
 * creates records, and only these names, which the IAM policy enforces too:
 * see `sesPolicy` in the dashboard.
 */

/** Short, so a record the customer corrects takes effect soon. */
const TTL_SECONDS = 300;

const ROUTE_53_NAME_SERVER = /^ns-\d+\.awsdns-\d+\.(com|net|org|co\.uk)$/;

/** The zone that answers for the domain, when Route 53 hosts it. */
export async function route53ZoneOf(domain: string): Promise<string | null> {
  const found = await findDnsZone(domain);
  const hosted = found?.nameServers.some((server) =>
    ROUTE_53_NAME_SERVER.test(server.toLowerCase().replace(/\.$/, "")),
  );
  return found && hosted ? found.zone : null;
}

type DnsRecord = DomainAuthentication["records"][number];

const isAllowedName = (name: string, domain: string) =>
  name === `bounce.${domain}` || name.endsWith(`._domainkey.${domain}`);

/** The domain has no DMARC record, its own or a parent's. A lookup that failed
 * doesn't count: a new record would then override the parent's policy. */
async function hasNoDmarc(domain: string): Promise<boolean> {
  let certain = true;
  const { resolveTxt } = freshDnsLookups();
  const found = await findDmarc(async (name) => {
    try {
      return await resolveTxt(name);
    } catch (error) {
      if (!isNoSuchRecord(error)) certain = false;
      throw error;
    }
  }, domain);
  return certain && !found;
}

/**
 * Creates the records that are missing, leaving existing ones alone. Throws
 * `EspSetupError`: `dns_zone_not_found`, or `dns_records_incomplete` when
 * some couldn't be added.
 */
export async function addRoute53Records(
  credentials: SesManagementCredentials & { region: string },
  zone: string,
  { domain, records }: Pick<DomainAuthentication, "domain" | "records">,
): Promise<void> {
  const client = new Route53Client({
    ...(process.env.SES_API_ENDPOINT ? { endpoint: process.env.SES_API_ENDPOINT } : {}),
    region: credentials.region,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    },
  });
  // Sorted by name from this one on.
  const { HostedZones = [] } = await call("route53:ListHostedZonesByName", () =>
    client.send(new ListHostedZonesByNameCommand({ DNSName: zone })),
  );
  const zones = HostedZones.filter(
    ({ Name, Config }) => Name === `${zone}.` && !Config?.PrivateZone,
  );
  // With two public zones of the same name, only one is in use. Don't guess.
  if (zones.length !== 1) throw new EspSetupError("dns_zone_not_found");

  const missing = records.filter((record) => !record.present);
  let incomplete = false;
  const create = async ({ type, name, value }: DnsRecord) => {
    try {
      await call("route53:ChangeResourceRecordSets", () =>
        client.send(
          new ChangeResourceRecordSetsCommand({
            HostedZoneId: zones[0].Id,
            ChangeBatch: {
              Changes: [
                {
                  Action: "CREATE",
                  ResourceRecordSet: {
                    Name: name,
                    Type: type,
                    TTL: TTL_SECONDS,
                    ResourceRecords: [
                      { Value: type === "TXT" ? `"${value}"` : value! },
                    ],
                  },
                },
              ],
            },
          }),
        ),
      );
    } catch (error) {
      // The name is taken, perhaps by SendLit a moment ago.
      if (!(error instanceof InvalidChangeBatch)) throw error;
      incomplete = true;
    }
  };
  // One by one: Route 53 refuses a whole batch for one record that exists,
  // and allows five requests a second.
  for (const record of missing) {
    if (record.purpose === "DMARC") {
      // Monitoring only. No report address, since we don't know one that exists.
      if (await hasNoDmarc(domain)) {
        await create({ ...record, value: "v=DMARC1; p=none;" });
      } else incomplete = true;
    } else if (record.value && isAllowedName(record.name, domain)) {
      await create(record);
    } else incomplete = true;
  }
  if (incomplete) throw new EspSetupError("dns_records_incomplete");
}
