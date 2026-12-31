# SendLit API

SendLit API powers email automation: contacts, templates, broadcasts,
sequences, tracking, unsubscribe handling, team-scoped API keys, and per-team
email provider configuration.

## What It Provides

- Transactional emails, broadcasts, sequences, and reusable templates.
- Contact management with tags, subscriptions, and email-based segmentation.
- Event-driven automation for tag changes, new subscribers, and scheduled
  broadcasts.
- Email delivery through BullMQ and nodemailer, using each team's configured
  ESP.
- Bounce and complaint webhook ingestion (Resend, Postmark, SendGrid,
  Mailgun, and Amazon SES via SNS) with a durable
  receipt inbox, canonical delivery events, and a per-workspace suppression
  list enforced on every send path.
- Open and click tracking, plus unsubscribe handling.
- Better Auth session login, OAuth2 bearer-token authentication, team-scoped
  API keys, and scoped organization API keys.
- An MCP server exposing the same core capabilities for API/MCP clients.

## Running Locally

1. Start the local dependencies from the repository root:

    ```sh
    docker compose -f docker-compose.local.yml up -d
    ```

2. Copy `.env.example` to `.env` and fill in the required values.
3. Push the database schema:

    ```sh
    bun --filter @sendlit/api db:push
    ```

4. Start the API:

    ```sh
    bun --filter @sendlit/api dev
    ```

The server listens on `PORT` from `.env` (`5000` in `.env.example`; `80` if
unset). The local Compose file publishes Postgres on `5434`, Redis on `6380`,
and Mailpit on SMTP/UI ports `1027`/`8027`; the example environment is set to
use them. These ports are distinct from the CourseLit and FrontLit local stacks.

## Database Migrations In Docker

Production-style Docker deployments should apply the checked-in Drizzle SQL
migrations before starting the API. The API image includes:

- `apps/api/drizzle` — generated migration SQL and metadata;
- `apps/api/src/db/migrate.ts` — a one-shot migration runner (`bun apps/api/src/db/migrate.ts`).

The root self-hosted deployment runs this through a Compose `init` service:

```sh
cp .env.example .env
# Fill in the required secrets and BOOTSTRAP_ORGANIZATION_OWNER_EMAIL.
docker compose up --build -d
docker compose logs init
```

Startup order:

1. Postgres starts and passes its health check.
2. Redis starts and passes its health check.
3. `init` runs `bun apps/api/src/db/migrate.ts`, ensures the configured
   initial organization owner and default organization/team exist, then
   registers configured organization keys from `.env`.
4. The init container exits successfully.
5. `api` starts.
6. `web` starts.

This mirrors an init-container pattern. The API process itself does not apply
migrations on every boot; it only checks that the database is reachable. For
local development, continue using `bun --filter @sendlit/api db:push` unless
you are explicitly testing generated migration files.

### Development-only template reset

The marketing/transactional template-purpose boundary intentionally has no
legacy-footer recognition or normalization because the product is still in
early development. Existing local/test rows created before the managed
`footer` block should be cleared instead of carried forward.

For a disposable local database only, reset the schema and recreate it:

```sh
# Verify DB_CONNECTION_STRING points at a disposable development/test database.
psql "$DB_CONNECTION_STRING" \
  -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
bun --filter @sendlit/api db:push
```

This destroys all rows in that database. Never run it against a deployment
whose data must be retained. Such a deployment requires a purpose/footer data
migration designed for its actual contents. The API never clears or rewrites
template data during startup.

## API Reference

Visit `GET /docs` on the running API for the Swagger UI. It contains the full
REST API reference, including request and response schemas.

Fetch `GET /openapi.json` for the raw OpenAPI document.

`GET /health` is a lightweight liveness check. `GET /ready` returns 503 until
startup finishes, while Postgres or Redis do not answer, and once shutdown
starts; use it for load balancers and the Compose health check. On `SIGTERM`
the API stops taking requests, lets workers finish their current job, then
closes Redis, Postgres and telemetry.

## Authentication

SendLit supports three authentication modes:

- **Better Auth sessions** for the first-party web dashboard. Browser login
  supports Google and Email OTP. The web app proxies `/api/auth/*` to this API
  and keeps the Better Auth session cookie httpOnly.
- **OAuth2 bearer tokens** for delegated REST and MCP clients. Better Auth's
  OAuth Provider endpoints are exposed under `/api/auth/oauth2/*`, with
  authorization-server metadata at
  `/.well-known/oauth-authorization-server` and OIDC metadata at
  `/.well-known/openid-configuration`.
- **Team API keys** for server-to-server REST and MCP clients; send them with
  the `x-sendlit-apikey` header. **Organization API keys** are scoped to one
  organization and sent as Bearer credentials for provisioning and selected
  organization REST operations.

Session and OAuth requests resolve the active team through the
`X-Sendlit-Team-Id` header. If the account belongs to exactly one team, the
header may be omitted.

API keys are stored hashed and cannot be recovered after creation. If a key is
lost, create a new one and revoke the old key. Self-host bootstrap reads both
configured keys from the environment; neither is printed to logs.

When the API runs behind the web BFF or another reverse proxy, set
`ENABLE_TRUST_PROXY=true` so auth endpoint rate limits can use the real client
IP from `X-Forwarded-For`.

## Local REST Bearer Token

For local REST API testing with `Authorization: Bearer <token>`, run the API
package helper:

```sh
bun --filter @sendlit/api run access-token email@address.com
```

The email must already belong to a registered SendLit account and Better Auth
user. The account must also belong to a team. If the account belongs to more
than one team, pass the public team ID explicitly:

```sh
bun --filter @sendlit/api run access-token email@address.com --team team_...
```

The command prints only the access token. Use it in REST requests as:

```sh
curl http://localhost:5000/contacts \
  -H "Authorization: Bearer <token>" \
  -H "X-Sendlit-Team-Id: team_..."
```

The `X-Sendlit-Team-Id` header is optional only when the account belongs to
exactly one team.

## Headless organization setup

`BOOTSTRAP_ORGANIZATION_OWNER_EMAIL` selects the initial owner; it does not
grant a special global-admin role. Bootstrap also runs when this user already
exists, reuses their default organization, and registers configured
organization API keys from `BOOTSTRAP_DELIVERY_SETUP_API_KEY` and
`BOOTSTRAP_TEAM_PROVISIONING_API_KEY`. Both values are set in `.env`. Bootstrap stores
only their hashes, never logs the secrets, and fails closed if a key is
revoked, expired, belongs to another organization, or has different scopes.

Use separate keys: the short-lived delivery setup key has
`organization:read`, `esps:read`, `esps:manage`, `delivery:read`, and
`delivery:manage`; the runtime team provisioning key has only
`organization:read`, `teams:provision`, `teams:read`,
`teams:manage`, `teams:keys`, `teams:purge` (delete a provisioned team for
good), and `usage:read`. `delivery:manage`
also authorizes quota and team-delivery policy fields, so revoke it after
one-time setup if it is no longer needed. Compose passes both keys only to
`init` and clears them from the long-running API and web containers. Configure
the team key in the consuming integration's server-side environment.

Follow the [Headless organization setup guide](../docs/content/docs/developers/headless-provisioning.mdx)
for Compose configuration, REST examples, reruns, rotation, old-key migration, and the
team grant/default inheritance flow. The API's machine-readable contract is
available at `/openapi.json`. The raw Markdown guide is
[`../docs/integrations/headless-provisioning.md`](../docs/integrations/headless-provisioning.md).

## Teams And Tenancy

An `account` is only a login identity. A `team` is the tenant boundary and owns
contacts, templates, sequences, ESP configuration, API keys, sending identity,
mailing address, and quota.

Every account gets a default team on creation and can create more teams. API
keys are team-scoped, not account-scoped, so an API key always resolves to
exactly one team.

`POST /provisioning/teams` is a separate server-to-server endpoint for
multi-tenant consumers, such as CourseLit, to find or create one SendLit team
per external tenant. It requires a scoped organization API key as a Bearer
token; it is not authenticated by an end-user OAuth session or team API key.

`BOOTSTRAP_ORGANIZATION_OWNER_EMAIL` selects the initial local or self-hosted
organization owner; it is not the provisioning mechanism for multi-tenant
consumers. Integrations use `/provisioning/teams` with a narrowly scoped
organization key.

## Architecture

REST routes are defined once in the `ts-rest` contract at
`packages/api-contract` (`@sendlit/api-contract`). That contract is the source
of truth for:

- runtime request and response validation via `@ts-rest/express`;
- OpenAPI generation via `@ts-rest/open-api`;
- the typed web client in `apps/web`.

Route files in `apps/api/src/*/routes.ts` are intentionally thin adapters.
They read already-validated params, query, and body values, then delegate to
framework-agnostic domain logic in each module's `queries.ts`.

Email automation runs through two loops in `src/automation/start.ts`:

- `process-rules.ts` fires date-scheduled broadcasts.
- `process-ongoing-sequences.ts` finds due deliveries and hands them to a
  BullMQ queue processed by `process-ongoing-sequence.ts`.

Tag and subscriber-added automations are event-driven through
`automation/fire-event.ts`.

Each team can configure one or more of its own SMTP-compatible ESPs (`esp_configs`),
such as SendGrid, Mailgun, Postmark, SES, Resend, or a custom SMTP server, via
`GET/POST /settings/esps` and `GET/PATCH/DELETE /settings/esps/:espId`. One
user ESP is the team's default; a sequence, broadcast, or transactional send
may pin a different one with `espId`. Credentials are encrypted at rest with
AES-256-GCM in `src/utils/secret-crypto.ts` and are never returned to clients.
`/settings/esp` (singular) remains as a backward-compatible alias over the
team's default user ESP.

Amazon SES can also be connected with an IAM access key instead of SMTP
credentials (`POST /settings/esps/connect`, `PUT .../:espId/key`,
`POST .../:espId/setup`; the same three under `/organizations/:id/esps`).
SendLit then derives the SMTP login itself and sets up the domain, bounce domain
and SNS bounce notifications (`src/settings/esp/connect.ts`). See
[ADR 0017](../../docs/decisions/0017-connect-esps-with-api-keys.md).

Deleting an ESP never deletes delivery history. `DELETE /settings/esps/:espId`
(and MCP `delete_esp`) answers `409` with a reason code when the ESP can't go:

- `esp_is_default`: it is the team's live default delivery source. Make another
  source the default, or retire it (`POST /settings/esps/:espId/retire`, MCP
  `retire_esp`) first.
- `delivery_source_in_use`: a sending sequence or broadcast, or queued email,
  still needs it.
- `esp_has_delivery_history`: transactional email, a delivery-feedback
  connection, or organization grants point at it. Retire it instead; a retired
  ESP can't send and its history stays intact.

Otherwise the ESP is deleted: draft, paused, and completed sequences are
detached from it, sent campaign messages keep their provider snapshot, and a
retired default is replaced by another active team ESP (or cleared).
Organization ESPs follow the same rules, and in addition only a never-activated
draft is deleted (`esp_retire_instead` otherwise).

Every sequence and transactional email persists an internal `deliveryRoute`
(`custom` or `platform`) alongside the resolved user ESP's internal id
(`outboxId`). `custom` is the only route currently reachable — it always
pins a specific team-owned `esp_configs` row and is required before
transactional mail can be queued or a sequence/broadcast can be marked
active; `platform` is reserved for a future deployment-level SendLit-provided
transport (resolved from deployment configuration, never from `esp_configs`)
and isn't exposed by any endpoint yet. User-managed/custom ESP delivery never
consults or increments the account's SendLit mail quota — those counters are
reserved for the future platform route.

## Bounce And Complaint Feedback

Full design in [`docs/bounces-and-complaints.md`](./docs/bounces-and-complaints.md).
Summary of what's implemented:

- **Outbound ledger.** Every custom-route send (campaign or transactional)
  gets an `outbound_messages` row before transport, carrying a generated RFC
  `Message-ID`, the pinned ESP snapshot, and (once accepted) the transport's
  response. `src/delivery-feedback/outbound-send.ts` /
  `outbound-queries.ts`.
- **Feedback connections.** Each user ESP with a reviewed provider adapter
  (Resend, Postmark, SendGrid, Mailgun, and Amazon SES — see
  `feedbackCapableProviders` in
  `src/config/constants.ts`) can configure its own webhook connection under
  `GET/PUT /settings/esps/:espId/feedback`, `POST .../feedback/rotate`,
  `POST .../feedback/test`, `DELETE .../feedback`. Every configuration has
  its own opaque `whc_...` connection id/URL, credential, and health —
  switching the team's default ESP never moves or copies feedback config.
  Changing an ESP's provider retires the old connection and a later `PUT`
  creates a new one; deleting an eligible ESP retires its connection while
  preserving historical events/suppressions.
- **Public webhook route.** `POST /webhooks/esp/:provider/:connectionId`
  (`src/delivery-feedback/webhook-route.ts`) is mounted before global JSON
  parsing and before any session/API-key middleware — it authenticates
  purely via the resolved connection's provider adapter (Svix signature for
  Resend, a shared secret for Postmark, ECDSA Signed Event Webhook for
  SendGrid, HMAC over timestamp+token for Mailgun, Amazon SNS signatures
  plus the configured `TopicArn` for SES), commits a durable,
  encrypted receipt (`esp_webhook_receipts`) before returning `200`, and
  never itself normalizes the payload inline.
- **Async processing.** A BullMQ `esp-feedback` queue/worker
  (`feedback-queue.ts`/`feedback-worker.ts`) plus a recovery poller
  (`poller.ts`, 30s interval) drain receipts through
  `process-receipt.ts`: provider adapter → canonical `email_delivery_events`
  (idempotent per `(connectionId, providerEventKey)`) → correlate to an
  `outbound_messages` row (`correlation.ts`) → delivery-state projection
  (`projection.ts`) → suppression side effects. A committed receipt is
  always the recovery source of truth if Redis is unavailable.
- **Suppression.** `email_suppressions` is workspace-wide and
  route-independent, keyed by an HMAC (`SUPPRESSION_HASH_KEY`) over the
  normalized address — never derived from `contacts.subscribed`, so it
  survives contact deletion/reimport. Checked before enqueue (transactional
  `422 recipient_suppressed`; sequence sends skip the recipient without
  counting it as sent) and again immediately before transport in the worker.
  `GET/POST /suppressions*` exposes the list and owner release action;
  complaint suppressions can only be released by a `sendlit_operator` actor.
- **Retention.** `retention.ts` (hourly loop) purges raw receipt payloads
  after 30 days and delivery events after 13 months, in bounded batches.
- **Amazon SES.** SES has no webhooks of its own: it publishes to an SNS
  topic, which POSTs to the connection URL. The SES connection stores the
  topic's ARN (`expectedTopicArn`) instead of a secret. The adapter
  (`adapters/ses.ts`, `adapters/sns.ts`) verifies SNS signature versions 1
  and 2 against a certificate fetched only from an exact
  `sns.<region>.amazonaws.com` host (no redirects, cached), confirms the
  subscription by fetching its `SubscribeURL` (recorded as
  `subscription_confirmed_at`), and answers `503` when the certificate
  can't be fetched so SNS retries. SES sends carry an
  `X-SES-MESSAGE-TAGS: sendlit_message_id=msg_...` header, so
  configuration-set events correlate even before the SES message id (parsed
  from the `250 Ok <id>` SMTP reply) is saved. `mail.headers` is stripped
  before storage, and `Delivery` receipts drop their raw payload once
  processed. Setup steps for self-hosters are in the docs site's "Amazon SES
  bounces and complaints" page; the original design is
  [`docs/aws-bounces-and-complaints.md`](./docs/aws-bounces-and-complaints.md).
- **Not yet implemented:** a provider without an adapter is never presented
  as feedback-capable. Observability is limited
  to the existing `captureEvent`/`captureError` posthog pattern — dedicated
  dashboards/alerting and load/chaos testing are deployment-level follow-ups.

## MCP Server

The MCP server is exposed at `POST /mcp` using the TypeScript SDK 2's stateless
Streamable HTTP handler. Clients using the `2026-07-28` protocol use the modern
request pattern, while 2025-era Streamable HTTP clients use the SDK's stateless
`initialize` compatibility path. Neither path creates or retains session IDs,
and the legacy HTTP+SSE transport is not supported.

MCP clients authenticate the same way as REST clients:

- `Authorization: Bearer <token>`
- `x-sendlit-apikey`

OAuth-capable MCP clients can discover metadata from:

- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/openid-configuration`

OAuth authorization, token, introspection, revocation, and userinfo endpoints
are served by Better Auth under `/api/auth/oauth2/*`. Modern clients can use
CIMD, while existing clients can use Dynamic Client Registration (DCR); static
pre-registered clients are also supported. OAuth tool access is
default-deny using the scope map in `src/mcp/policy.ts`. Team API keys have full
tool access to their fixed team, while browser session cookies are rejected.
OAuth authorization requests must include an explicit, non-empty `scope` so a
missing value cannot expand to the client's complete capability set.

MCP tools live in `src/mcp/tools/*` and cover contacts, templates, sequences,
ESP settings (both the default-ESP singleton tools and the multi-ESP
collection tools — `list_esps`/`create_esp`/`get_esp`/`update_esp`/
`delete_esp`/`test_esp`/`run_esp_setup`), teams, API keys, and bounce/complaint delivery
feedback (`get_esp_feedback_connection`/`upsert_esp_feedback_connection`/
`test_esp_feedback_connection`/`delete_esp_feedback_connection`,
`list_delivery_events`/`get_delivery_event`,
`list_suppressions`/`get_suppression`/`release_suppression`).

## Billing operations

Cloud billing (`SENDLIT_DEPLOYMENT_MODE=cloud`) runs on `@codelitdev/billing`
with the `@codelitdev/platform` billing adapters. The engine owns paid state;
SendLit reads it with `commercialState` and adds plan limits, operator
overrides, the fair-use ramp and the 7-day past-due grace. The Dodo webhook URL
is `POST /webhooks/billing/dodo`.

Background work starts with `startBillingMaintenance()` (`src/billing/lifecycle.ts`):

- Platform billing workers, every minute: catalog verification, the webhook
  inbox, reconciliation (including stuck checkouts, plan changes and stale
  subscriptions), deadlines (expired checkouts and lapsed paid access), and
  hourly retention of stored secrets. The first batch runs one minute after
  boot, never at boot.
- SendLit loops: expired send reservations every 5 seconds (all modes), and
  hourly pending-organization cleanup, sending-domain checks, reputation, and
  SLO alerts.

The shared mailbox guard (`src/delivery/shared-esp-guard.ts`, ADR 0013) runs
its own hourly sweep in every mode, plus a throttled check after each bounce
or complaint through an organization ESP. It does nothing unless
`SHARED_ESP_GUARD` is on (the default in cloud).

Shutdown awaits `stop()`, which waits for work already running.

### Operator CLI

Run `bun --filter @sendlit/api billing <command>` with the production
environment. Commands that change state or decrypt data require
`--operator <id>` (your user ID or handle) and are audited.

| Command | Use |
| --- | --- |
| `health` | Inbox age, quarantined webhooks and jobs, stuck work, catalog state |
| `catalog-status`, `catalog-verify` | Inspect, record and verify the requested catalog |
| `catalog-abandon <revision> --operator <id> --reason <text>` | Abandon the requested revision (only that one) |
| `inspect-org <org_id>` | The engine's paid state for an organization |
| `reconcile-org <org_id> --operator <id>` | Re-read the organization's subscription from the provider |
| `settle-plan-change <org_id> --operator <id>` | Check a pending plan change's payment with the provider now: a failed payment ends the change, a paid one completes it, one still being collected is left alone. Reconciliation does this on its own about hourly. |
| `reconcile-cancellations [--dry-run]` | Report scheduled cancellations and queued cancellation jobs |
| `reconcile-cancellations --apply --operator <id>` | Re-read each of them from the provider |
| `webhook-retry <event_id> --operator <id> [--new-budget]` | Retry one webhook (drains the inbox) |
| `webhook-inspect <event_id> --operator <id> --reason <text>` | Show one webhook, with its decrypted payload |
| `set-override <org_id> --teams <n>\|none --contacts <n>\|none --operator <id> --reason <text>` | Operator limit overrides (audited) |
| `cancel-subscription <org_id> --operator <id> --reason <text>` | Schedule cancellation at the period end. To end immediately, cancel in the Dodo dashboard. |

### Deploying the 0.4.1 billing release

`@codelitdev/billing` 0.4.1 stops paid access for a subscription whose
cancellation was scheduled for the period end once its paid-through date has
passed, even if the provider still reports it as active. The previous release
kept such rows paid. The first deadline batch after deploy releases them, so a
stale row (the customer renewed or resumed in Dodo and the webhook was missed)
would be downgraded wrongly.

Operators must run `reconcile-cancellations` once against production right
after deploying this release, before the first billing worker tick (one
minute after the API starts). Ideally, run it from the new image before
switching traffic:

1. Dry run and review the report: `subscriptions` (rows with
   `paidThroughPassed: true` lose paid access unless Dodo says otherwise) and
   `queuedCancellationJobs`. Queued cancellation jobs from the old release now
   schedule cancellation at the period end when retried, instead of ending the
   subscription immediately. Check them in Dodo first.

   ```bash
   bun --filter @sendlit/api billing reconcile-cancellations
   ```

2. Apply. Each subscription is re-read from Dodo and projected, so the
   deadline batch then acts on current provider state:

   ```bash
   bun --filter @sendlit/api billing reconcile-cancellations --apply --operator <your-id>
   ```

   The command exits non-zero if any subscription could not be reconciled;
   rerun it, or use `reconcile-org` for that organization.

3. Run `billing health` and check that nothing is quarantined.

Other one-time effects: action tokens issued in the five minutes before the
deploy are rejected (the dashboard asks the person to retry), and the first
reconciliation runs queue a one-time burst of Dodo reads for subscriptions not
reconciled in the last hour.

## More Context

See the root [`ARCHITECTURE.md`](../../ARCHITECTURE.md) for the broader
CourseLit/MediaLit porting map and roadmap.
