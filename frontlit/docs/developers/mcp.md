---
title: MCP server
description: Connect MCP clients to SendLit email operations.
nav_order: 60
---

SendLit exposes the same team-scoped email capabilities through a Model Context Protocol (MCP) server over stateless Streamable HTTP at:

```text
https://api.sendlit.app/mcp
```

For a local installation, replace the origin with the API origin configured in your environment, for example `http://localhost:5000/mcp`.

In the dashboard, **Settings → AI assistants** shows your server URL with setup
steps for Claude, Claude Code, Cursor, VS Code and other clients.

## Connect and authenticate

SendLit supports both the current `2026-07-28` protocol and the existing `2025-11-25` Streamable HTTP initialize handshake. Modern clients may call `server/discover`, then `tools/list` and `tools/call`; existing clients begin with `initialize`. Every request is self-contained: there is no MCP session ID or retained server-side transport state.

The retired SSE transport is not supported. In particular, `GET /mcp` is not an MCP endpoint; clients must use HTTP `POST` to `/mcp`.

Current clients construct the protocol envelope and the `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name` headers. Do not set those headers manually unless you are implementing an MCP client.

Authenticate with one of these headers:

```http
Authorization: Bearer <oauth-access-token>
```

or a team API key in `x-sendlit-apikey` (or the standard `X-API-Key`; send only one):

```http
x-sendlit-apikey: sl_live_...
```

OAuth-capable clients should discover the protected-resource metadata before starting authorization:

```text
GET /.well-known/oauth-protected-resource
GET /.well-known/oauth-protected-resource/mcp
GET /.well-known/oauth-authorization-server
GET /.well-known/openid-configuration
```

OAuth authorization, consent, token, introspection, revocation, and userinfo endpoints are provided under `/api/auth/oauth2/*`. SendLit supports pre-registered clients, Client ID Metadata Documents (CIMD), and Dynamic Client Registration (DCR). For CIMD, the OAuth `client_id` is the HTTPS URL of the client's metadata document. Modern clients should prefer CIMD; DCR remains available for existing clients such as MCP Inspector.

Use Authorization Code with S256 PKCE, request only the scopes your client needs, and keep any refresh token in the client's secure credential store. The authorization request must include an explicit, non-empty `scope`; SendLit does not turn a missing value into a full-access grant. Every authorization requires a SendLit user to sign in, select a team when necessary, and approve consent.

Team API keys always select one fixed team and currently grant the complete
MCP tool set for that team, except the API key management tools
(`list_api_keys`, `create_api_key`, `delete_api_key`), which require OAuth.
Organization API keys, dashboard session cookies, and `X-Sendlit-Team-Id` are
not accepted as MCP authentication. Use the REST API for organization
discovery, shared-delivery setup, and team provisioning; see
[Headless organization setup](/docs/developers/headless-provisioning).
Deleting an account is dashboard-only and has no MCP tool; see
[Account](/docs/workspace/account#delete-your-account).

OAuth clients (including MCP clients like Claude) have no way to send a custom header during authorization, so a multi-team account instead picks a team as part of the OAuth flow itself: after login, and before the consent screen, the account is shown a "select a team" step (mirroring how apps like Notion resolve their own multi-workspace ambiguity). The chosen team is baked into the issued access token and used for every subsequent request — no header needed. Accounts with exactly one team skip this step entirely.

### OAuth scopes

OAuth access is default-deny: every tool needs the scope of the REST operation it performs. Read and write permissions are separate:

- `contacts:read`, `contacts:write`
- `templates:read`, `templates:write`
- `media:read`, `media:write`
- `sequences:read`, `sequences:write`
- `emails:read`, `emails:send`
- `settings:read`, `settings:write`
- `esp:read`, `esp:write`
- `teams:read`, `teams:write`
- `api_keys:read`, `api_keys:write`
- `feedback:read`, `feedback:write`
- `delivery_events:read`
- `suppressions:read`, `suppressions:write`

A scope says what a token may do; it does not change what the person behind it
may do in their team. Changing the team's ESP (`create_esp`, `update_esp`,
`update_esp_config`, `delete_esp`, `delete_esp_config`, `activate_esp`, `retire_esp`, `test_esp`, `run_esp_setup`,
`send_test_email`), changing its bounce feedback (`upsert_esp_feedback_connection`,
`test_esp_feedback_connection`, `delete_esp_feedback_connection`) and connecting or disconnecting Google Postmaster Tools or SNDS need a team
admin, exactly as in the dashboard and REST API. ESP changes also need
the organization to allow team ESPs. A team member with `esp:write` or
`settings:write` gets `forbidden` with reason `team_admin_required` or
`team_esp_disabled`. Team API keys count as the team's own credential and are
allowed.

## Available tools

### Contacts and segments

- `list_contacts`, `get_contact`, `create_contact`, `update_contact`, `delete_contact`
- `preview_delete_contacts`, `delete_contacts` (bulk, by ids or by search/segment/filter; requires the previewed `expectedCount` for a match) and `get_contact_deletion` (progress of a large background deletion). See [Delete contacts](/docs/email-marketing/contacts#delete-contacts).
- `add_contact_tag`, `remove_contact_tag`, `get_contact_deliveries`
- `get_contact_consent` (the contact's [consent history](/docs/email-marketing/contacts#consent-records)); `create_contact` and `update_contact` take `consent` details
- `import_contacts` (up to 1000 rows per call, statuses only get stricter; importing anyone as subscribed needs `consentConfirmed: true`, which an agent must get from the user) and `export_contacts` (CSV)
- `list_segments`, `get_segment`, `create_segment`, `update_segment`, `delete_segment`
- `list_tags` (with contact counts), `get_tag_references`, `rename_tag`, `delete_tag` (team-wide; contacts scopes)
- `list_signup_forms`, `get_signup_form`, `create_signup_form`, `update_signup_form`, `delete_signup_form`, `submit_signup_form` (public [signup forms](/docs/email-marketing/signup-forms); contacts scopes)

Segments save reusable filters over contact fields, tags, subscription state, signup date, and custom fields.

### Custom events

- `track_event` records a [custom event](/docs/developers/events) for a contact and starts the sequences it triggers. It takes the `POST /events` body, including `createContact`, `contact`, `idempotencyKey` and `backfill`.
- `list_event_definitions`, `get_event_definition`, `create_event_definition`, `update_event_definition`, `delete_event_definition`
- `get_contact_events` lists a contact's events, newest first, with the sequences each one started.

Event tools use the contacts scopes: `contacts:read` for reads and `contacts:write` for `track_event` and definition changes. `track_event` is for agents and people trying things out; send production events through the REST API, which allows far more requests per minute.

### Templates and media

- `list_system_templates`, `list_templates`, `get_template`, `create_template`, `update_template`, `duplicate_template`, `delete_template`
- `list_media`, `get_media`, `update_media`, `delete_media`, `list_media_references`

Templates and media are scoped to the selected team. Template list tools accept
an optional `purpose` filter; `create_template` requires a purpose and returns
the computed `requiredVariables`. System templates expose transactional
variable descriptions and examples, but are starters rather than team-owned
sendable templates. Use `duplicate_template` to copy or safely convert one.

Template and sequence-email content is validated as a complete SendLit email
document on every write. The `style` must include `colors`,
`typography.header`, `typography.text`, `typography.link`, `interactives`, and
`structure`; blocks must be one of text, link, image, separator, spacer, columns, social, html, conditional, or footer. A conditional section shows its content only to contacts with (or without) a tag, so it is marketing-only (`conditional_not_allowed` on transactional content).
Metadata supports only optional `previewText` and an optional `utm` object with
`source`, `medium`, and `campaign` strings.
For AI-created content, start with `list_system_templates` and
`duplicate_template` rather than constructing a document shape from scratch.

### Broadcasts and sequences

Broadcasts use the sequence resource with one email and an audience filter. For sequences, `update_sequence` sets the trigger, including `event:custom` with a `triggerFilter`, and who can enter (`reentry`, `reentryPeriodDays`); see [Sequences](/docs/email-marketing/sequences#custom-events). It also takes an `excludeFilter`; contacts matching it are never sent the broadcast or enrolled in the sequence. Set `viewInBrowser: false` to send without the "View in browser" link and take down the web versions already linked. Sequence tools include:

- `list_sequences`, `get_sequence`, `create_sequence`, `update_sequence`
- `add_sequence_email`, `update_sequence_email`, `delete_sequence_email`
- `publish_sequence_changes`, `discard_sequence_changes`, `list_sequence_email_versions`, `restore_sequence_email_version`: while a broadcast or sequence is active, `update_sequence_email` saves subject and content changes as a draft, and they reach contacts only after `publish_sequence_changes`
- `preview_sequence_deletion`, `delete_sequence` (destructive: pause an active sequence first; its enrollments and stats are deleted). Draft and scheduled broadcasts can be deleted; sent ones can't (`broadcast_sent`)
- `archive_broadcast`, `unarchive_broadcast` hide a sent broadcast from the list and the web archive, keeping its report. `list_sequences` takes `archived` (`exclude` by default, `only`, `include`)
- `send_sequence_email_test` sends a `[Test]` copy of one email to you (or up to five addresses)
- `start_sequence`, `pause_sequence`, `get_sequence_stats`, `list_sequence_deliveries` (each send's outcome; `outcome: bounced` or `complained` lists the recipients behind the bounce and complaint rates), `get_sequence_schedule`, `list_sequence_email_waiting_contacts`, `get_sequence_subscribers`
- `get_broadcast_web_publishing`, `update_broadcast_web_publishing`, `list_web_issues`, `get_web_issue` ([web archive](/docs/email-marketing/web-archive))

Send a test with `send_sequence_email_test` and use `start_sequence` only after the audience, trigger, email content, delays, and optional tag actions are correct. Use `pause_sequence` to stop future sequence processing. To change a running sequence, edit with `update_sequence_email`, send a test (it uses the draft), and confirm with the user before `publish_sequence_changes`.

### Transactional email

- `send_email` sends one API-triggered email.
- `get_email` retrieves one delivery record.
- `list_emails` lists transactional delivery records.

Transactional sends are separate from broadcasts and sequences; they do not enroll a contact or use a campaign audience.
`send_email` accepts only team-owned transactional templates and reports
`template_not_transactional` or the missing variable paths without creating a
send. Broadcast and sequence tools accept only marketing templates and report
`template_not_marketing`.

### Sending configuration

- `get_general_settings`, `update_general_settings`, `get_web_settings`, `update_web_settings`
- `get_tracking_domain`, `set_tracking_domain`, `verify_tracking_domain` ([tracking domain](/docs/email-marketing/tracking-domain))
- `get_reputation`, `sync_reputation`, `connect_google_postmaster` (returns a sign-in URL for a person to open), `disconnect_google_postmaster`, `connect_snds`, `disconnect_snds` ([sender reputation](/docs/email-marketing/reputation))
- `get_esp_config`, `update_esp_config`, `delete_esp_config`, `send_test_email`
- `list_esps`, `create_esp`, `get_esp`, `update_esp`, `delete_esp`, `test_esp`
- `run_esp_setup` sets up the sending domain, bounce domain and bounce notifications again for an ESP [connected with an API key](/docs/email-marketing/connect-your-esp). With `addDnsRecords`, it also adds the missing DNS records in Route 53 if the key allows it. Connecting an ESP with a key, or replacing the key, is REST and dashboard only, so keys never reach an AI model.
- `check_esp_domain_authentication` (live SPF, DKIM and DMARC check of the From domain, with the records to add)

`update_general_settings` takes the footer's mailing address as
`postalAddress`: `line1`, optional `line2`, `city`, `region` and `postalCode`,
and an uppercase ISO 3166-1 alpha-2 `country`. SendLit formats it into the
footer. An unknown country is `postal_country_invalid`, and
`postalAddress: null` clears the address.

The ESP tools manage the team’s sending providers and default provider. Secrets are accepted for writes but are not returned in read responses.

### Teams and API keys

- `list_teams`, `create_team`, `rename_team`, `delete_team`
- `get_plan_usage` returns the current team's parent-organization plan, usage, and limits. It never returns provider IDs or portal links.
- `list_api_keys`, `create_api_key`, `delete_api_key`

Mutating tools such as `create_team`, `create_contact`, `update_contact`, `send_email`, and `start_sequence` return plan-gate errors as a `forbidden` error whose `details.reason` is the REST code (`plan_limit_reached`, `plan_feature_unavailable`, `sending_paused`). Checkout, portal, and invoice tools are not exposed through MCP.

API key management tools are refused when the caller authenticates with an API key; connect with OAuth to use them. The full API key secret is returned only by `create_api_key`. Store it immediately; it cannot be recovered from a later listing.

### Delivery feedback and suppressions

- `get_esp_feedback_connection`, `upsert_esp_feedback_connection`, `test_esp_feedback_connection`, `delete_esp_feedback_connection`
- `list_delivery_events`, `get_delivery_event`
- `list_suppressions`, `get_suppression`, `add_suppression`, `release_suppression`

Delivery-feedback connections are supported only for providers with a reviewed asynchronous feedback adapter: Resend, Postmark, SendGrid, Mailgun, and Amazon SES. For SES, pass `expectedTopicArn` (the SNS topic subscribed to the webhook URL) to `upsert_esp_feedback_connection` instead of `credential`; see [Amazon SES bounces and complaints](/docs/self-hosting/amazon-ses-feedback). Releasing a SendLit suppression does not remove a provider-native suppression, and complaint suppressions are not releasable through the owner API.

## Tool results and errors

Every tool has a title, and its annotations say whether it only reads (`readOnlyHint`), can delete or permanently change data (`destructiveHint`), or reaches outside your team's workspace (`openWorldHint`, for example sending email). Destructive tools such as `delete_contact`, `delete_sequence` or `retire_esp` take a `confirm` argument and refuse to run unless it is `true`: confirm the target with the person first.

A failed call is a tool result with `isError: true` and `structuredContent` of `{ code, message, details }`. `code` is one of `validation_failed`, `not_found`, `conflict`, `forbidden`, `rate_limited`, `unauthenticated` or `internal_error`. `details.reason` carries SendLit's own error code (for example `plan_limit_reached`, `sending_paused`, `template_not_transactional`, `insufficient_scope` or `broadcast_sent`) and `details.message` explains it; plan limits keep the limit, usage and upgrade link REST returns.

## Example client configuration

The exact configuration shape depends on the MCP client. For clients that support a URL-based MCP server entry, use:

```json
{
    "mcpServers": {
        "sendlit": {
            "url": "https://api.sendlit.app/mcp",
            "headers": {
                "x-sendlit-apikey": "${SENDLIT_API_KEY}"
            }
        }
    }
}
```

Prefer the client’s secure secret-store or environment-variable mechanism. Do not paste a live API key into a checked-in configuration file.

## Discovery

Clients that support [MCP Server Cards](https://modelcontextprotocol.io/seps/2127-mcp-server-cards) can find SendLit from the API domain alone. Both documents are public and need no credentials:

- `GET https://api.sendlit.app/.well-known/ai-catalog.json` lists SendLit's MCP server.
- `GET https://api.sendlit.app/mcp/server-card` describes it: name (`dev.codelit/sendlit`), version, endpoint and transport, and names CodeLit as the operator.

The card does not list tools. Clients still read the tool catalog through `tools/list` after authenticating.

## Operational limits

The MCP endpoint is rate limited to 60 requests per minute. High-impact tools such as sending email, tracking events (`track_event`), activating sequences, testing ESPs, managing API keys, deleting teams, deleting contacts in bulk (`delete_contacts`), and releasing suppressions are limited to 20 requests per minute. A missing or invalid credential returns HTTP 401 with a `WWW-Authenticate` challenge, a missing OAuth scope returns a `forbidden` tool error with reason `insufficient_scope`, an unsupported protocol revision is rejected, and a non-JSON request returns HTTP 415. Because requests are stateless, retry only operations that are safe to repeat.
