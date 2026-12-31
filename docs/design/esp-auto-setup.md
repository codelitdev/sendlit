# Connect an ESP with an API key

Status: built for Amazon SES (see [ADR 0017](../decisions/0017-connect-esps-with-api-keys.md)); other providers to follow
Date: 2026-12-27

## Problem

To start sending, a new user has to find SMTP settings, copy DKIM and SPF
records out of their provider's console, and wire up bounce notifications by
hand. On Amazon SES the last step alone means an SNS topic, a subscription and
a configuration set.

## Goal

The user picks a provider, pastes its API key and enters a From address.
SendLit does the rest. That includes the DNS records when Route 53 in the same
AWS account hosts the domain; otherwise the user copies them.

**Not in scope:** other DNS hosts, which would need a second key, sending through provider APIs instead
of SMTP, and changes to how SendLit Cloud verifies an organization's domains.
Setting up a domain at the ESP doesn't mark it verified in SendLit.

**Order:** Amazon SES first. Resend, SendGrid, Postmark and Mailgun follow, one
at a time. Everything below is about SES unless it says otherwise.

## What the user sees

1. **Form:** provider, From name, From email, then the provider's key fields.
   For SES: access key ID, secret access key and region. Host, port, username
   and TLS are gone. "Use SMTP credentials instead" keeps today's form.
2. **Key guide** next to those fields: short steps, a link to the right console
   page, and for SES a policy to copy. The docs hold the full version.
3. **Result:** one line each for the domain, bounce domain and bounce
   notifications: done, skipped, or failed with the missing permission named.
   **Run setup again** retries. The manual steps stay available.
4. **DNS records:** added by SendLit when the domain is on Route 53 and the user
   allowed it. Otherwise listed with their real values and copy buttons, checked until they
   pass.

The user then sends a test email and activates the ESP, as today.

## How it works

### Credentials

SendLit still sends over SMTP. It computes the SES SMTP password from the
secret key and region, using AWS's documented algorithm, and stores two values,
each encrypted with the existing `encryptSecret`:

| Column | Holds | Read by |
| --- | --- | --- |
| `encrypted_secret` | The SMTP password | Sending |
| `encrypted_management_secret` | The API key | Setup and domain checks only |

Both are written in one update. The code that sends mail never decrypts the
API key. (For Resend, SendGrid and Postmark the SMTP password is itself a key,
so this separation only helps SES and Mailgun.)

### Setup steps

Setup runs in the request, after the key is saved. Every step can be repeated
safely, and one failing doesn't stop the steps that don't depend on it.

1. **Domain.** Look up the From address's domain. If it's missing, create it
   with Easy DKIM. If it exists, use it and leave its DKIM settings alone.
2. **Bounce domain.** If none is set, use `bounce.<domain>` and tell SES to
   fall back to its own domain when the DNS record is missing, so mail is
   never blocked. An existing one is left alone.
3. **Bounce notifications**, in this order:
   1. Create the feedback connection.
   2. Create the SNS topic `sendlit-<connectionId>`, with a policy that lets
      SES publish to it.
   3. Save the topic ARN on the connection. The webhook rejects topics it
      doesn't know, so this must come before subscribing.
   4. Create the configuration set `sendlit-<connectionId>` and its SNS
      destination for bounces, complaints, deliveries, delays, rejects and
      rendering failures. Save its name.
   5. Subscribe SendLit's webhook URL. The existing webhook code confirms it.

4. **DNS records**, only when the request asks for it with `addDnsRecords`:
   1. Find who answers for the domain, from its public NS records. If that isn't
      Route 53, stop.
   2. Find the one public hosted zone with that name in the account. With none or
      several, stop rather than guess.
   3. Create each missing record. A name that already has one is left alone and
      reported.
   4. Add DMARC (`p=none`) only when neither the domain nor a parent has a record,
      and every lookup got an answer.

Step 3 is skipped when a feedback connection set up by hand already exists, or
when SendLit has no public HTTPS URL, as in local development.

### Sending

When a configuration set name is saved, SendLit adds
`X-SES-CONFIGURATION-SET` to every message, including test emails, replacing
any value the caller supplied. Other apps on the same domain aren't affected.

If someone deletes the configuration set in AWS, SES rejects the mail. SendLit
shows the error and suggests running setup again. It doesn't drop the header,
because that would silently lose bounces.

### Data and API

Two additive columns, so the previous release keeps working:

- `esp_configs.connection_type`: `smtp` (default) or `api_key`
- `esp_feedback_connections.ses_configuration_set`: null unless SendLit made it

| Endpoint (team; organizations get the same three) | Does |
| --- | --- |
| `POST /settings/esps/connect` | Creates an ESP from a key, runs setup |
| `PUT /settings/esps/{espId}/key` | Replaces the key, or moves an SMTP ESP to one |
| `POST /settings/esps/{espId}/setup` | Runs setup again |

`GET /settings/dns-host` says whether a domain is on Route 53, so the dashboard
can offer the right policy before there is a key.

Setup results are returned, not stored. DNS and webhook state are read live
from the provider and the feedback connection. No jobs or new tables.

`domain-providers.ts` gains the bounce domain and feedback calls. The existing
`management-credentials` endpoints stay for SMTP mailboxes that use a key only
for team domains, and refuse `api_key` ones.

### Removing or replacing a key

- **Replace:** the new key is checked, both secrets change together, and the
  ESP returns to draft until tested, as any credential change does today.
- **Switch to SMTP:** needs the full SMTP settings, including a password. The
  API key and configuration set name are cleared. Bounce notifications then
  need setting up by hand.
- **Retire or delete:** SendLit deletes both secrets.

SendLit doesn't delete the topic, configuration set or domain in AWS. They're
harmless once unused, and leaving them means the key needs no delete
permissions. The UI lists what to remove, and says to **delete the key in AWS
too**, since removing it from SendLit doesn't revoke it.

## SES policy

SendLit fills in `REGION` and `example.com` from the form.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ses:CreateEmailIdentity",
        "ses:GetEmailIdentity",
        "ses:PutEmailIdentityMailFromAttributes",
        "ses:SendRawEmail"
      ],
      "Resource": "arn:aws:ses:REGION:*:identity/example.com"
    },
    {
      "Effect": "Allow",
      "Action": [
        "ses:CreateConfigurationSet",
        "ses:CreateConfigurationSetEventDestination",
        "ses:SendRawEmail"
      ],
      "Resource": "arn:aws:ses:REGION:*:configuration-set/sendlit-*"
    },
    {
      "Effect": "Allow",
      "Action": ["sns:CreateTopic", "sns:SetTopicAttributes", "sns:Subscribe"],
      "Resource": "arn:aws:sns:REGION:*:sendlit-*"
    }
  ]
}
```

When the user lets SendLit add the DNS records, the policy also has:

```json
[
  {
    "Effect": "Allow",
    "Action": "route53:ListHostedZonesByName",
    "Resource": "*"
  },
  {
    "Effect": "Allow",
    "Action": "route53:ChangeResourceRecordSets",
    "Resource": "arn:aws:route53:::hostedzone/*",
    "Condition": {
      "ForAllValues:StringLike": {
        "route53:ChangeResourceRecordSetsNormalizedRecordNames": [
          "*._domainkey.example.com",
          "bounce.example.com",
          "_dmarc.example.com"
        ]
      },
      "ForAllValues:StringEquals": {
        "route53:ChangeResourceRecordSetsRecordTypes": ["CNAME", "MX", "TXT"],
        "route53:ChangeResourceRecordSetsActions": ["CREATE"]
      }
    }
  }
]
```

A shared organization ESP whose teams use their own domains needs `identity/*`
and `ses:DeleteEmailIdentity` as well. Only that form shows the wider policy.

## Security review

This reviews the design against the current source. Nothing was run against
AWS or a live system.

**What we protect:** the provider key, which can send as the customer and
change their ESP account, and the integrity of bounce data.

**Who we don't trust:** other tenants, team members who aren't admins, teams on
a shared ESP, anyone who can reach the public webhook, and callers' input.

### Gaps in the first design, now fixed above

| # | Gap | Fix |
| --- | --- | --- |
| 1 | The policy could change or delete any domain in the AWS account | Limited to the From domain; no delete permissions |
| 2 | An API key would sit in the same place the sending code reads from | SES sends with a derived password; the key is stored apart |
| 3 | A stored key could be sent to a host the caller chooses | On `api_key` ESPs the server sets host, port, username and TLS. They can't be edited |
| 4 | On port 587, `transport.ts` upgrades to TLS only if the server offers it, so an attacker on the network could strip TLS and read the login | `requireTLS` for `api_key` ESPs |
| 5 | A free-text region could change the host SendLit connects to | The region must match the AWS format, end to end |
| 6 | Passing keys through MCP would put them in an AI model's context | `connect` and `key` are REST and dashboard only. MCP can run `setup` |
| 7 | Using an existing domain could let one team take over another's on a shared ESP | Only the ESP's own From domain may be reused, by someone who can manage that ESP. Team domains keep ADR 0013's rule: never adopt |
| 8 | Another AWS account could publish fake bounces to the topic | The topic policy allows only SES, with `aws:SourceAccount` and `aws:SourceArn` set to this configuration set |
| 9 | A team on a shared ESP could send its own `X-SES-CONFIGURATION-SET` header and hide its bounces from the shared-ESP guard | SendLit's value always wins. On shared ESPs set up by hand, where SendLit has no value of its own, the caller's header is dropped |
| 10 | AWS error text contains account IDs and user names | Return and log only our own error code and the name of the permission |
| 11 | DNS access could redirect the customer's website or email | The key can only create records, only MX, TXT and CNAME, and only the bounce, DKIM and DMARC names of this domain. It can't change or delete any |
| 12 | A broad key could let SendLit edit DNS nobody asked it to | Each request must ask for it. Nothing is inferred from the key or remembered |
| 13 | A new DMARC record could weaken a stricter one on a parent domain | Added only when none exists, and never after a failed lookup |

### Fixed first, in v0.0.3

A stored key relies on these, so they shipped before it (#265):

- Changing an ESP's connection settings needs its password again.
- Changing an ESP's bounce connection needs the same permission as the ESP.
- Retiring an ESP clears its saved secrets.

### Checks that already hold

- Secrets are encrypted with AES-256-GCM and never returned by the API.
- The webhook checks Amazon's signature and the exact topic ARN, and fetches
  only from pinned SNS hosts.
- A bounce can only match a message sent through the same feedback connection,
  so one customer's events can't affect another's messages.
- ESP changes need a team admin or team key, or organization ESP permission.

### Accepted risks

- **A long-lived AWS key.** An assumed role would be safer, but SES SMTP needs
  a long-lived key and self-hosted installs may have no AWS account. The narrow
  policy limits the damage, and temporary keys are refused.
- **A compromised SendLit server** holding both the database and the encryption
  key can use customers' keys, as it can use their SMTP passwords today.
- **The key can list all hosted zones in the account**, by name. AWS can't limit
  that action, and it is only in the policy when the user wants the records added.
- **A leaked key could add its own DKIM key for the domain.** It could already send
  as that domain through SES, so this adds a way that outlives the key. Removing a
  leaked key includes checking the zone for unknown `_domainkey` records.
- **Other providers' keys are broader.** Resend setup needs a full-access key,
  for example. Each guide must say what its key can do, and SMTP stays
  available.

## Found while building

- **A bad key could suppress everyone.** The transactional worker treated every
  permanent SMTP error as a recipient bounce. A revoked key, missing permission or
  deleted configuration set now fails the ESP, not the recipient.
- **SES gives up on a bounce domain after 72 hours** without DNS records. Running
  setup again makes it look again.
- **Changing the From domain** of a key-connected ESP runs setup for the new one.
- **Domain checks** read the real DKIM and bounce records from SES, so nobody has
  to paste a token.

## Tests

- Password derivation against AWS's published algorithm and a known value.
- Setup against a fake AWS client: fresh account, existing domain, each
  permission missing, and a second run after a partial failure.
- One test for every numbered gap.
- The policy shown in the UI and docs is the same.
- A real SES account on QA, including a sandbox account: a delivery and a
  simulator bounce both arrive. **Check here that the policy is sufficient.**
  SES may also check the recipient's identity while an account is in sandbox.
- The Route 53 statements against real AWS: the records are created, and changing
  or deleting one with the same key is refused.

## Docs

A new `frontlit/docs/email-marketing/connect-your-esp.md` covers each provider:
getting the key, what SendLit sets up, replacing or removing it, and the manual
route. The existing settings, delivery feedback, SES feedback and team sending
domain pages link to it. Each provider's section ships with its support.

## Build order

1. The v0.0.3 fixes above.
2. SES connect, setup and sending, with REST, OpenAPI and MCP.
3. Dashboard form, guide and results.
4. Docs, and an ADR recording the decisions here.
5. Local and QA smoke tests, then the next provider.
