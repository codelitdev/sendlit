# ADR 0016: An integration can purge a team it provisioned

Status: accepted
Date: 2026-12-29

## Context

A platform such as CourseLit provisions one SendLit team per customer. When it
deletes a customer it promises to delete their data, but SendLit could only
archive the team. Contacts could be deleted one by one; sent broadcasts, the
single-email log, delivery events and suppressed addresses stayed, and they
hold the emails of the customer's own users.

## Decision

- `POST /provisioning/teams/:teamId/purge` irreversibly deletes a team the
  calling organization provisioned. The body repeats the team's `externalId`
  as a check against deleting the wrong tenant. Teams made in the dashboard
  can't be purged. Archiving never leads to a purge.
- It needs its own scope, `teams:purge`. Keys that could only do reversible
  things must not become able to destroy data in an upgrade. The bootstrap
  provisioning key gets the scope, because its scopes are set by SendLit; a
  key made in the dashboard has to be replaced.
- It isn't behind the plan's provisioning capability: an organization can
  always delete the personal data it holds here.
- The request does the part that must be immediate, in one transaction: the
  team is archived (so queued mail is refused), loses its keys and members,
  gives up its external id and is not found by any other route. A worker
  erases the rest, starting two minutes later so a send already talking to the
  ESP can finish and be counted.
- The work is a row in `team_purges`, not a queue job: a purge must survive a
  lost Redis. The worker leases it, deletes in batches of 500, and retries
  with backoff until it succeeds. It is complete when a whole pass finds
  nothing left to erase.
- Repeating the request returns the same purge, so a caller can poll with
  either `POST` or `GET`.

### What stays, without people

| Kept | Why |
| --- | --- |
| The `teams` row, named "Deleted team" | Ledger, quota and audit rows point at it |
| `outbound_messages`, without addresses | Monthly sends, the rolling marketing allowance and shared-mailbox bounce rates are counted from it. Deleting it would hand quota back and hide a bad list |
| Plan and mailbox usage counters, and the grant they hang off (sender names cleared) | Same |
| Audit events and `team_purges` | Who deleted what. They name the external id, and can name the team or its sending domain, never a recipient |
| Abuse flags, without the content they quote, and sending controls | The organization's standing with SendLit. A purge must not launder it |

Suppressions are deleted. They belong to one team, which can never send again,
so nothing is left for them to protect. If the platform provisions the same
external id again, that new team starts with an empty suppression list.

### Webhooks that arrive later

- An event matched to a purged team updates the outcome on the ledger row and
  nothing else, and its raw copy is dropped.
- Some providers only name the address. Without a trace of the purged team,
  such an event would be matched to another team that mailed the same person
  through the shared mailbox and suppress them there. So ledger rows from the
  last seven days (the matching window) hold a keyed hash of the recipient
  until seven days after the purge.
- An event no team can be matched to is now stored without the address or the
  provider's reason. No team could read or erase it.

## Consequences

- New tables with a `team_id` must be handled in `team/purge-worker.ts`. The
  test in `team/purge.test.ts` fails until they are seeded there.
- Raw, encrypted webhook copies that matched no team can still hold an address
  until the existing 30-day retention removes them.
- Database backups keep purged data until they expire.
