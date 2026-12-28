import { InvalidChangeBatch } from "@aws-sdk/client-route-53";
import {
  AlreadyExistsException,
  CreateConfigurationSetCommand,
  CreateConfigurationSetEventDestinationCommand,
  CreateEmailIdentityCommand,
  GetEmailIdentityCommand,
  type GetEmailIdentityCommandOutput,
  NotFoundException,
  PutEmailIdentityMailFromAttributesCommand,
  type SESv2Client,
} from "@aws-sdk/client-sesv2";
import {
  CreateTopicCommand,
  SetTopicAttributesCommand,
  SNSClient,
  SubscribeCommand,
} from "@aws-sdk/client-sns";
import type { EspSetupStep } from "@sendlit/api-contract";
import {
  type SesManagementCredentials,
  sesClient,
  sesDkimRecords,
} from "../../delivery/domain-providers";
import {
  type FeedbackConnection,
  saveSesConfigurationSet,
} from "../../delivery-feedback/feedback-connection-queries";
import { webhookUrlFor } from "../../delivery-feedback/feedback-connection-shape";
import type { ProviderDomainRecords } from "./domain-auth";

/** What went wrong at the provider, without its own error text: AWS puts
 * account ids and user names in that. */
export class EspSetupError extends Error {
  constructor(
    readonly code: NonNullable<EspSetupStep["code"]>,
    readonly permission?: string,
  ) {
    super(code);
  }
}

function setupErrorCode(error: unknown): NonNullable<EspSetupStep["code"]> {
  const { name = "", $metadata } = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  if (/AccessDenied|AuthorizationError|NotAuthorized/i.test(name)) {
    return "permission_missing";
  }
  if (
    /InvalidClientTokenId|UnrecognizedClient|SignatureDoesNotMatch|InvalidSignature|InvalidAccessKey|InvalidSecurity|ExpiredToken/i.test(
      name,
    )
  ) {
    return "key_invalid";
  }
  if (/LimitExceeded/i.test(name)) return "provider_limit";
  // No response at all, throttled, or AWS's own fault.
  const status = $metadata?.httpStatusCode;
  if (
    !status ||
    status === 429 ||
    status >= 500 ||
    /Thrott|TooManyRequests|PriorRequestNotComplete/i.test(name)
  ) {
    return "provider_unavailable";
  }
  return "setup_failed";
}

/** Runs one provider call, naming the permission it needs if it's refused. */
export async function call<T>(permission: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof AlreadyExistsException ||
      error instanceof InvalidChangeBatch
    ) {
      throw error;
    }
    const code = setupErrorCode(error);
    throw new EspSetupError(
      code,
      code === "permission_missing" ? permission : undefined,
    );
  }
}

/** For steps that can run twice: something that already exists is fine. */
async function ignoreExisting(run: Promise<unknown>): Promise<void> {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof AlreadyExistsException)) throw error;
  }
}

async function getIdentity(
  ses: SESv2Client,
  domain: string,
): Promise<GetEmailIdentityCommandOutput | null> {
  return call("ses:GetEmailIdentity", async () => {
    try {
      return await ses.send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  });
}

/** Whether AWS accepts the key. One that is real but lacks a permission is
 * accepted: setup then says which permission is missing. */
export async function checkSesKey(
  credentials: SesManagementCredentials,
  domain: string,
): Promise<void> {
  try {
    await getIdentity(sesClient(credentials), domain);
  } catch (error) {
    if (error instanceof EspSetupError && error.code === "permission_missing") return;
    throw error;
  }
}

/** The bounce (MAIL FROM) domain setup uses when there is none. */
const sesBounceDomain = (domain: string) => `bounce.${domain}`;

/** The records SES expects for the domain. What SES doesn't have yet, or won't
 * tell, is what setup will ask for. */
export async function sesDomainRecords(
  credentials: SesManagementCredentials,
  domain: string,
): Promise<ProviderDomainRecords> {
  const identity = await getIdentity(sesClient(credentials), domain).catch(() => null);
  return {
    dkim: sesDkimRecords(domain, identity?.DkimAttributes),
    mailFromDomain:
      identity?.MailFromAttributes?.MailFromDomain ?? sesBounceDomain(domain),
  };
}

/** Registers the From domain, or uses it as it is if SES already has it. */
export async function setUpSesDomain(
  credentials: SesManagementCredentials,
  domain: string,
): Promise<{ mailFromDomain: string | null; mailFromFailed: boolean }> {
  const ses = sesClient(credentials);
  let identity = await getIdentity(ses, domain);
  if (!identity) {
    await ignoreExisting(
      call("ses:CreateEmailIdentity", () =>
        ses.send(
          new CreateEmailIdentityCommand({
            EmailIdentity: domain,
            DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" },
          }),
        ),
      ),
    );
    identity = await getIdentity(ses, domain);
  }
  return {
    mailFromDomain: identity?.MailFromAttributes?.MailFromDomain ?? null,
    mailFromFailed: identity?.MailFromAttributes?.MailFromDomainStatus === "FAILED",
  };
}

/** Sets the bounce (MAIL FROM) domain. Until its DNS records exist, SES uses
 * its own domain, so mail is never held up. */
export async function setUpSesBounceDomain(
  credentials: SesManagementCredentials,
  domain: string,
  current: { mailFromDomain: string | null; mailFromFailed: boolean },
): Promise<void> {
  const bounceDomain = sesBounceDomain(domain);
  // SES stops looking for the records after 72 hours; setting the domain
  // again makes it look again. A domain someone else chose is left alone.
  const retry = current.mailFromFailed && current.mailFromDomain === bounceDomain;
  if (current.mailFromDomain && !retry) return;
  await call("ses:PutEmailIdentityMailFromAttributes", () =>
    sesClient(credentials).send(
      new PutEmailIdentityMailFromAttributesCommand({
        EmailIdentity: domain,
        MailFromDomain: bounceDomain,
        BehaviorOnMxFailure: "USE_DEFAULT_VALUE",
      }),
    ),
  );
}

/** The SNS topic and SES configuration set of a connection share this name. */
export function sesResourceName(connection: { connectionId: string }): string {
  return `sendlit-${connection.connectionId}`;
}

/** Whether the connection's topic is one SendLit didn't create. */
export function isManualSesConnection(connection: FeedbackConnection): boolean {
  return Boolean(
    connection.expectedTopicArn &&
      connection.expectedTopicArn.split(":").at(-1) !== sesResourceName(connection),
  );
}

/** Connects SES's bounce, complaint and delivery events to SendLit's webhook
 * through an SNS topic. `saveTopic` stores the topic on the connection. */
export async function setUpSesFeedback(
  credentials: SesManagementCredentials & { region: string },
  connection: FeedbackConnection,
  saveTopic: (topicArn: string) => Promise<unknown>,
): Promise<void> {
  const name = sesResourceName(connection);
  const ses = sesClient(credentials);
  const sns = new SNSClient({
    ...(process.env.SES_API_ENDPOINT ? { endpoint: process.env.SES_API_ENDPOINT } : {}),
    region: credentials.region,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    },
  });

  // Returns the existing topic when there is one.
  const { TopicArn: topicArn } = await call("sns:CreateTopic", () =>
    sns.send(new CreateTopicCommand({ Name: name })),
  );
  const [, partition, , , accountId] = topicArn?.split(":") ?? [];
  if (!topicArn || !partition || !accountId) throw new EspSetupError("setup_failed");

  // Only SES may publish, and only for this configuration set: anyone able to
  // publish here could fake bounces and get contacts suppressed.
  await call("sns:SetTopicAttributes", () =>
    sns.send(
      new SetTopicAttributesCommand({
        TopicArn: topicArn,
        AttributeName: "Policy",
        AttributeValue: JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Service: "ses.amazonaws.com" },
              Action: "sns:Publish",
              Resource: topicArn,
              Condition: {
                StringEquals: {
                  "AWS:SourceAccount": accountId,
                  "AWS:SourceArn": `arn:${partition}:ses:${credentials.region}:${accountId}:configuration-set/${name}`,
                },
              },
            },
          ],
        }),
      }),
    ),
  );
  // The webhook refuses topics it doesn't know, so this comes before anything
  // can publish or ask for confirmation.
  await saveTopic(topicArn);

  await ignoreExisting(
    call("ses:CreateConfigurationSet", () =>
      ses.send(new CreateConfigurationSetCommand({ ConfigurationSetName: name })),
    ),
  );
  await ignoreExisting(
    call("ses:CreateConfigurationSetEventDestination", () =>
      ses.send(
        new CreateConfigurationSetEventDestinationCommand({
          ConfigurationSetName: name,
          EventDestinationName: "sendlit",
          EventDestination: {
            Enabled: true,
            MatchingEventTypes: [
              "BOUNCE",
              "COMPLAINT",
              "DELIVERY",
              "DELIVERY_DELAY",
              "REJECT",
              "RENDERING_FAILURE",
            ],
            SnsDestination: { TopicArn: topicArn },
          },
        }),
      ),
    ),
  );
  // SNS answers this by posting a confirmation to the webhook, which accepts it.
  await call("sns:Subscribe", () =>
    sns.send(
      new SubscribeCommand({
        TopicArn: topicArn,
        Protocol: "https",
        Endpoint: webhookUrlFor(connection),
      }),
    ),
  );
  await saveSesConfigurationSet(connection.id, name);
}
