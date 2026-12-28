# 0016: Connect ESPs with an API key

- Status: accepted
- Date: 2026-12-27

## Context

To start sending, a user had to find SMTP settings, copy DKIM and SPF records out
of their provider's console and wire up bounce notifications by hand. On Amazon
SES the last step alone takes an SNS topic, a subscription and a configuration
set. Many never finished.

An API key lets SendLit do all of that. DNS records are the exception, unless the
domain's DNS is in Route 53, which the same AWS key can reach.

## Decision

- **Supported providers ask for an API key; SMTP stays available.** Amazon SES is
  first. The other providers follow one at a time.
- **SendLit still sends over SMTP.** It derives the SES SMTP password from the
  key with AWS's documented algorithm and stores the two separately, both
  encrypted. The sending code reads only the password, never the key.
- **SendLit owns the connection of a key-connected ESP.** Host, port, username and
  TLS come from the provider, TLS is required, and the settings can only be
  replaced as a whole. So a stored key can't be pointed at another server.
- **The key is checked before anything is saved.** Setup then runs in the request.
  Every step can be repeated, one failing doesn't stop the others, and results are
  returned rather than stored. There are no jobs and no setup state to go stale.
- **Bounces go through a topic and configuration set per ESP**, both named
  `sendlit-<connection id>`. The topic accepts only that configuration set, and
  SendLit names the set on every message, overriding any value the caller sends.
- **Only the ESP's own From domain is reused** if it already exists at the
  provider. Team domains keep ADR 0013's rule: never adopt one.
- **DNS records are added only in Route 53, and only when the user asks.** The
  request says so each time; a key that could do it is not consent. SendLit only
  creates records and never replaces one, and the policy enforces that together
  with the exact names and types. Other DNS hosts would need a second key, so
  their users copy the records.
- **Keys don't go through MCP**, so they never reach an AI model. `run_esp_setup`
  does.
- **Errors carry our own codes and the missing permission**, never the provider's
  text, which can hold account ids and user names.
- **SendLit deletes nothing at the provider**, so the key needs no delete
  permissions, except for shared mailboxes whose teams use their own domains.

## Consequences

- SendLit holds long-lived AWS keys. SES's SMTP interface needs one, and
  self-hosted installs may have no AWS account to assume a role from. The policy
  limits a key to one domain and to SendLit's own topics and sets.
- A provider rejection that is about the ESP account (a revoked key, a missing
  permission, a deleted configuration set) is not treated as a recipient bounce.
  Otherwise one bad key would suppress every recipient.
- The IAM policy appears in the dashboard and in the docs. A test keeps them the
  same.
- A new provider needs its key fields, guide, setup steps and docs section, and its
  entry in `apiKeyProviders`.
