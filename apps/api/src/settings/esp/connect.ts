import type {
  ConnectEspInput,
  DomainAuthentication,
  EspKeyCredentials,
  EspSetupResult,
  EspSetupStep,
  RunEspSetupInput,
} from "@sendlit/api-contract";
import { managementCredentialsOf } from "../../delivery/domain-providers";
import {
  getActiveFeedbackConnectionForEspConfig,
  upsertFeedbackConnection,
  upsertOrganizationFeedbackConnection,
} from "../../delivery-feedback/feedback-connection-queries";
import { captureEvent } from "../../observability";
import { getSiteUrl } from "../../utils/mail";
import { sendingDomainOf } from "./domain-auth";
import {
  checkAndRememberDomainAuthentication,
  type EspConfig,
  type EspOwner,
  getOwnedEspConfig,
  insertKeyEspConfig,
  replaceOwnedEspKey,
} from "./queries";
import { addRoute53Records, route53ZoneOf } from "./route53";
import {
  checkSesKey,
  EspSetupError,
  isManualSesConnection,
  setUpSesBounceDomain,
  setUpSesDomain,
  setUpSesFeedback,
} from "./ses-setup";

/**
 * Connects an ESP with the provider's API key instead of SMTP settings: the
 * key is stored, the SMTP connection is derived from it, and the From domain
 * and bounce notifications are set up at the provider. Amazon SES only so
 * far. Codes thrown here: see `espConnectErrorHttp`.
 */

export type ConnectedEsp = { esp: EspConfig; setup: EspSetupResult };

/** Checks the key before anything is saved. Throws `esp_key_invalid` or
 * `esp_provider_unavailable`. */
async function checkKey(credentials: EspKeyCredentials, domain: string) {
  try {
    await checkSesKey(credentials, domain);
  } catch (error) {
    if (!(error instanceof EspSetupError)) throw error;
    throw new Error(
      error.code === "key_invalid" ? "esp_key_invalid" : "esp_provider_unavailable",
    );
  }
}

export async function connectEsp(
  owner: EspOwner,
  { credentials, addDnsRecords, ...input }: ConnectEspInput,
): Promise<ConnectedEsp> {
  const domain = sendingDomainOf(input.fromEmail);
  if (!domain) throw new Error("from_email_missing");
  await checkKey(credentials, domain);
  const esp = await insertKeyEspConfig(owner, input, credentials);
  return { esp, setup: await runEspSetup(esp, { addDnsRecords }) };
}

/** Replaces the key, or moves an SMTP ESP to one. Null when the owner has no
 * such ESP. */
export async function replaceEspKey(
  owner: EspOwner,
  espId: string,
  credentials: EspKeyCredentials,
): Promise<ConnectedEsp | null> {
  const existing = await getOwnedEspConfig(owner, espId);
  if (!existing) return null;
  if (existing.status === "retired") throw new Error("invalid_lifecycle_transition");
  const domain = sendingDomainOf(existing.fromEmail);
  if (!domain) throw new Error("from_email_missing");
  await checkKey(credentials, domain);
  const esp = await replaceOwnedEspKey(owner, espId, credentials);
  return esp && { esp, setup: await runEspSetup(esp) };
}

const DONE: EspSetupStep = { status: "done" };

async function step(run: () => Promise<EspSetupStep>): Promise<EspSetupStep> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof EspSetupError)) throw error;
    return {
      status: "failed",
      code: error.code,
      ...(error.permission ? { permission: error.permission } : {}),
    };
  }
}

/** SNS can only reach SendLit at a public HTTPS address. */
function hasPublicWebhookUrl(): boolean {
  const { protocol, hostname } = new URL(getSiteUrl());
  return protocol === "https:" && hostname.includes(".") && !/^[\d.]+$/.test(hostname);
}

function upsertConnection(esp: EspConfig, expectedTopicArn: string | null) {
  const input = { espConfigId: esp.id, provider: "ses" as const, expectedTopicArn };
  return esp.ownerScope === "organization"
    ? upsertOrganizationFeedbackConnection({
        ...input,
        organizationId: esp.organizationId!,
      })
    : upsertFeedbackConnection({ ...input, teamId: esp.teamId! });
}

/** Adds the records still missing, if asked to and the domain's DNS is with the
 * provider too. */
function setUpDnsRecords(
  esp: EspConfig,
  domainStep: EspSetupStep,
  authentication: DomainAuthentication,
  requested: boolean,
): Promise<EspSetupStep> {
  return step(async () => {
    if (authentication.records.every((record) => record.present)) return DONE;
    const zone = await route53ZoneOf(authentication.domain);
    if (!zone) return { status: "skipped", code: "dns_hosted_elsewhere" };
    if (!requested) return { status: "skipped", code: "not_requested" };
    if (domainStep.status !== "done") {
      return { status: "skipped", code: "domain_not_ready" };
    }
    const credentials = managementCredentialsOf(esp.encryptedManagementSecret!);
    await addRoute53Records(
      { ...credentials, region: credentials.region! },
      zone,
      authentication,
    );
    return DONE;
  });
}

/**
 * Sets the ESP's domain and bounce notifications up at the provider, and with
 * `addDnsRecords` the domain's DNS records in Route 53. Safe to
 * repeat, and one step failing doesn't stop those that don't need it. Throws
 * `esp_not_connected_with_key`, `invalid_lifecycle_transition` (retired) or
 * `from_email_missing`.
 */
export async function runEspSetup(
  esp: EspConfig,
  { addDnsRecords = false }: RunEspSetupInput = {},
): Promise<EspSetupResult> {
  if (esp.status === "retired") throw new Error("invalid_lifecycle_transition");
  if (esp.connectionType !== "api_key" || !esp.encryptedManagementSecret) {
    throw new Error("esp_not_connected_with_key");
  }
  const domain = sendingDomainOf(esp.fromEmail);
  if (!domain) throw new Error("from_email_missing");
  const credentials = managementCredentialsOf(esp.encryptedManagementSecret);
  const region = credentials.region!;

  const setUpDomain = async () => {
    let bounceDomain: EspSetupStep = { status: "skipped", code: "domain_not_ready" };
    const domainStep = await step(async () => {
      const current = await setUpSesDomain(credentials, domain);
      bounceDomain = await step(async () => {
        await setUpSesBounceDomain(credentials, domain, current);
        return DONE;
      });
      return DONE;
    });
    return { domain: domainStep, bounceDomain };
  };
  const setUpFeedback = () =>
    step(async () => {
      const existing = await getActiveFeedbackConnectionForEspConfig(esp.id);
      if (existing && isManualSesConnection(existing)) {
        return { status: "skipped", code: "configured_manually" };
      }
      if (!hasPublicWebhookUrl()) {
        return { status: "skipped", code: "public_url_required" };
      }
      const connection = existing ?? (await upsertConnection(esp, null));
      await setUpSesFeedback({ ...credentials, region }, connection, (topicArn) =>
        upsertConnection(esp, topicArn),
      );
      return DONE;
    });

  const [domainSteps, bounceNotifications] = await Promise.all([
    setUpDomain(),
    setUpFeedback(),
  ]);
  // Not null: the From domain was checked above.
  const domainAuthentication = (await checkAndRememberDomainAuthentication(
    esp,
  )) as DomainAuthentication;
  const dnsRecords = await setUpDnsRecords(
    esp,
    domainSteps.domain,
    domainAuthentication,
    addDnsRecords,
  );
  const steps = { ...domainSteps, bounceNotifications, dnsRecords };
  const failed = Object.entries(steps).filter(([, { status }]) => status === "failed");
  captureEvent({
    event: "esp_setup_finished",
    source: "settings.esps.setup",
    teamId: esp.teamId,
    properties: {
      esp_id: esp.espId,
      provider: esp.provider,
      outcome: failed.length ? "partial" : "complete",
      reason:
        failed.map(([name, { code }]) => `${name}:${code}`).join(",") || undefined,
    },
  });
  return { ...steps, domainAuthentication };
}

/** HTTP status for the codes above, or null for an unexpected error. */
export function espConnectErrorHttp(
  error: unknown,
): { status: 409 | 422 | 502; body: { error: string } } | null {
  const code = error instanceof Error ? error.message : "";
  switch (code) {
    case "esp_key_invalid":
    case "from_email_missing":
      return { status: 422, body: { error: code } };
    case "invalid_lifecycle_transition":
    case "esp_not_connected_with_key":
      return { status: 409, body: { error: code } };
    case "esp_provider_unavailable":
      return { status: 502, body: { error: code } };
    default:
      return null;
  }
}
