# ADR 0014: Consent is an append-only history per contact

Status: accepted
Date: 2026-12-03

## Context

GDPR Art. 7(1) requires whoever sends marketing email to show that each
person consented. A contact only had `subscribed`, a boolean overwritten on
every change: no record of when, how, by whom, or with what wording. SendLit's
customers need that proof, and CourseLit (which sends all school email through
SendLit) wants to pass its own consent details and show them to admins and in
the learner data export (codelitdev/courselit#958).

## Decision

- `contact_consent_events` is an append-only, team-scoped table. Each change
  to `contacts.subscribed` adds one row (`opt_in`, `opt_out`, or `suppressed`
  for a bounce or suppression that stops mail without the person opting out)
  **in the same transaction** as the change. `subscribed` stays the current
  state, so nothing that reads it changes.
- `channel` (how the change reached SendLit) is set by SendLit from the
  credential and route: `form`, `import`, `api`, `mcp`, `dashboard`,
  `unsubscribe_link`, `list_unsubscribe`, `suppression`, `pre_tracking`.
  `source` is the client app's own free label (`checkout`,
  `storefront_signup`), validated only for shape, so SendLit carries no
  CourseLit enums.
- Clients pass `consent` (source, wording, actor, claimed time, external
  actor id, IP, user agent) on create, update and form submissions. A claimed
  time is stored as `consented_at` next to `recorded_at`, never in place of
  it. The API key or member a change came through is always recorded, even
  when the client says the person acted themself.
- `createContactInTx` and `updateContactInTx` require a consent context, and
  changing `subscribed` without one throws, so a new code path can't skip the
  record silently.
- Importing anyone as subscribed requires `consentConfirmed: true`
  (Mailchimp, Brevo and MailerLite ask the same); the confirmation, the
  importer and an `importId` are stored on each imported contact's event.
- Existing contacts got one synthetic `pre_tracking` event in the migration,
  holding their state at that moment and nothing else, instead of a flag on
  `contacts`: the history then reads the same for old and new contacts, and
  later changes append after it. No history is invented.
- The history is deleted with its contact (FK cascade), so contact deletion
  and the account/organization erasures remove it. The suppression list's
  hashed record is what keeps an opted-out address from being mailed again.

## Consequences

Every route that changes a subscription has to build a consent context;
that's the point. Rows are never updated, so a correction is a new event.
Consent wording and IP addresses are personal data and are exposed only to
the team (REST, MCP, dashboard, CSV export), and they leave with the contact.
