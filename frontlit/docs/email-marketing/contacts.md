---
title: Contacts
description: Manage subscribers and segmentation data.
nav_order: 10
---

Contacts represent subscribers in a team. Each contact has an email address, subscription state, tags, and custom fields.

Tags are the primary automation and segmentation primitive. They can be applied manually, through API calls, or as actions after sequence emails are sent.

Custom fields store generic contact attributes as scalar values or scalar arrays. Use namespaced keys for data synced from another system, for example `courselit.products: ["course_123"]` or `courselit.permissions: ["manageUsers"]`. SendLit treats these as CRM contact attributes; it does not need to understand the source system's product, community, or permission model.

A text value counts as a date only when it is an ISO 8601 date or date-time, such as `2026-01-10` or `2026-01-10T08:00:00Z`. Only those match the `before`, `after` and `on` filter conditions; anything else, such as a ZIP code or `01/10/2026`, is plain text.

## Import contacts

**Contacts → Import** takes a CSV export from beehiiv, Mailchimp, Substack,
Kit (ConvertKit) or any other tool. The file is read in your browser; you then
check how each column is imported. Common export headers are recognised
automatically: email, name (or first and last name), tags, status, signup
date (`created_at`, `signup_date`, ...), opt-in date (`OPTIN_TIME`,
`subscribed_at`, `CONFIRM_TIME`, ...), and beehiiv's `tier`, which becomes a
`tier:<value>` tag. Other columns become custom fields, or choose
"Don't import". You can add tags to every imported contact, for example
`beehiiv`. Step-by-step guides for [beehiiv](/docs/migrate/beehiiv),
[Substack](/docs/migrate/substack) and [Mailchimp](/docs/migrate/mailchimp) cover each
tool's export.

Importing anyone as subscribed asks you to confirm **These people agreed to
receive marketing email from us.** You can't import subscribed contacts
without it. The confirmation, your name and the import are kept in each
imported contact's [consent record](#consent-records), together with the
file's opt-in date as a claimed time. This is the same check Mailchimp,
Brevo and MailerLite make: only import people who opted in to hear from you.

If the file has no status column, the importer asks for the status of
everyone in it, and suggests one from Mailchimp's file names
(`unsubscribed_…`, `cleaned_…`).

An import never makes a contact's status less strict. The order is
subscribed, then unsubscribed, then bounced, then complained:

| Source status | Imported as |
| --- | --- |
| Active, subscribed, empty | Subscribed |
| Paused (beehiiv) | Subscribed, tagged `paused` |
| Inactive, unsubscribed, deactivated | Unsubscribed |
| Bounced, cleaned (Mailchimp) | Unsubscribed and added to the suppression list |
| Complained, spam | Unsubscribed and suppressed as a complaint |
| Pending, Needs approval | Skipped, or imported unsubscribed and tagged `pending` if you choose |

A contact that already exists is matched by email: tags and custom fields are
merged in, the name is updated, and an earlier signup date replaces a later
one, so growth charts keep the original dates. An unsubscribed or suppressed
contact is never re-subscribed. Imported contacts don't trigger sequences.
Subscribed contacts beyond your plan's limit are skipped. When the import
finishes you get counts of created, updated, unchanged, suppressed and
skipped rows, with the reason for each skipped row. Importing the same file
again is safe.

Over the API, `POST /contacts/import` takes up to 1000 rows per request with
each row's source `status` as it appears in the export, and an optional
`optedInAt`; the MCP tool is `import_contacts`. When any row would be
imported subscribed, pass `consentConfirmed: true`, or the import fails with
400 `consent_confirmation_required`. `consent.source` and `consent.wording`
say where and how the imported people opted in, if you know. The response's
`importId` appears on each imported contact's consent record.

## Export contacts

**Contacts → Export** downloads every contact matching the current filter as
CSV: email, name, status (subscribed, unsubscribed, bounced or complained),
tags, created_at, suppression_reason, the latest opt-in from the consent
history (opted_in_at, consent_channel, consent_source, consent_wording) and
one column per custom field. Over
the API use `GET /contacts/export` (optionally with `segmentId` or `filter`);
the MCP tool is `export_contacts`. The file can be imported again as is.

An export holds up to 500 different custom fields. If your contacts have more,
export a segment that uses fewer (the API answers `400` with
`export_too_many_custom_fields`). `export_contacts` also refuses files over
about 10 MB, because it returns the CSV in its reply.

## Consent records

To send marketing email you need to be able to show that each person agreed
to it (GDPR Art. 7(1)). SendLit keeps a consent history for every contact:
each opt-in, opt-out and suppression, in order. Nothing in it is ever edited;
a new choice adds a new entry, and the contact's subscription shows the
latest one. Open a contact to see it under **Consent history**.

Each entry records:

| Field | What it holds |
| --- | --- |
| Action | Opted in, opted out, or suppressed (mail stopped by a bounce or suppression without the person opting out) |
| Channel | How it reached SendLit: signup form, import, API, MCP, dashboard, unsubscribe link, one-click unsubscribe, suppression |
| Source | Where consent was collected, in your own words (for example `checkout` or `storefront_signup`), or the suppression reason |
| Wording | The exact text the person agreed to, such as your checkbox label |
| Time | When SendLit recorded it, plus a claimed time when an import or your app says it happened earlier |
| Made by | The contact themself, a team member, an app's API key, or SendLit |
| Form details | The form, whether double opt-in was confirmed, and the person's IP address and browser |
| Import details | The import, and your confirmation that these people agreed to marketing email |

SendLit records it everywhere a subscription changes:

- **Signup forms**: the person's IP address and browser, the form's wording
  and, for double opt-in, the confirmation click.
- **Imports**: the import, your confirmation, who imported, and the file's
  opt-in date.
- **The API and MCP**: what your app passes as `consent` on
  `POST /contacts`, `PATCH /contacts/{contactId}` and
  `POST /forms/{formId}/submissions`.
- **The dashboard**: the team member who changed the subscription.
- **Unsubscribe links** and mailbox providers' one-click unsubscribe.
- **Spam complaints** (an opt-out) and **hard bounces and other
  suppressions** (suppressed).

Contacts that existed before SendLit kept consent records start with one
entry marked **Recorded before consent tracking**. It holds their
subscription at that moment and nothing else: SendLit doesn't guess how they
opted in. If you have that proof elsewhere (for example in the tool you
imported from), keep it.

Deleting a contact deletes its consent history with it. The suppression list
keeps an opted-out address, so it is never mailed again.

### Pass consent from your app

Send what the person saw and did with the change. With the
[SDK](/docs/developers/sdk):

```ts
await sendlit.contacts.create({
  email: user.email,
  consent: {
    source: "checkout",
    wording: "Email me about new courses",
    actor: "contact",
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
  },
});
```

| Field | Notes |
| --- | --- |
| `source` | Your name for where consent was collected. Lowercase letters, digits and `_ . : -`, up to 64 characters. |
| `wording` | The exact text the person agreed to, up to 2,000 characters. |
| `actor` | `contact` when the person did it themself, `app` (default) when your app or its admin did. The API key or team member is recorded either way. |
| `externalActorId` | Your own id for whoever made the change, for example your admin's user id. |
| `consentedAt` | When the person agreed, if earlier than the call. Kept as a claimed time. |
| `ipAddress`, `userAgent` | The person's, if your app saw them. |

`POST /contacts` records consent only when it creates the contact; for an
existing contact use `PATCH /contacts/{contactId}` with `subscribed`.

To keep a record of someone who hasn't opted in, such as a customer or an
app user whose profile you store as custom fields, create them with
`subscribed: false`. They get no marketing email and nothing goes in their
consent history until they opt in. A
`PATCH` records an entry when `subscribed` changes, or when you send
`consent` with an unchanged `subscribed` to record a fresh opt-in (for
example at a second checkout). Read the history with
`GET /contacts/{contactId}/consent`, `sendlit.contacts.consent(contactId)`,
or the MCP tool `get_contact_consent`.

## Manage tags

**Contacts → Tags** lists every tag your contacts carry, with how many
contacts have each one. From there you can:

- **Rename** a tag. SendLit renames it on every contact and in the segments,
  broadcast and sequence filters, tag triggers, email tag actions and signup
  forms that use it. Renaming to a tag that already exists merges the two.
  Sent broadcasts keep their original filters.
- **Delete** a tag. It is removed from every contact. Before you confirm,
  SendLit shows how many contacts have it and everything that still uses it.
  Those keep the old name: a filter on a deleted tag matches nobody, and a
  trigger, email action or signup form can add the tag again, so update them
  first.

Renaming or deleting a tag doesn't start tag-added or tag-removed sequences.
The API endpoints are under `/tags` (the Tags section in the API reference);
the MCP tools are `list_tags`, `get_tag_references`, `rename_tag` and
`delete_tag`.

## Delete contacts

Delete one contact from its row, or several at once:

- **Select rows** with the checkboxes on **Contacts**, then choose **Delete**.
- **Select everything that matches**: filter the list (or pick a segment),
  tick the header checkbox, then choose **Select all N matching**. This covers
  every page, not only the one you see.

Before deleting, SendLit shows how many contacts will go and how many of them
are unsubscribed. Deleting all matching contacts, or more than 100, asks you
to type the number to confirm. Up to 1000 contacts are deleted straight away; larger deletions
run in the background and the page shows their progress. If the matching
contacts change between the preview and your confirmation (for example a
signup arrives), nothing is deleted and you see the new count. Contacts added
while a background deletion runs are kept.

What happens to a deleted contact:

- Its tags, custom fields, consent history, sequence progress, events and
  per-contact delivery history are deleted with it. Deleting doesn't trigger any sequence.
- Suppressions are kept. If the contact had unsubscribed, its address is added
  to the suppression list (reason **manual**, "Unsubscribed contact was
  deleted"), because unsubscribe status lives on the contact. Re-importing or
  re-adding the address can't mail it again. You can release a manual
  suppression from **Suppressions** if the person asks to hear from you again.
- Broadcast and sequence reports keep their totals.

Deleting contacts is not a full privacy (GDPR) erasure: delivery logs and the
suppression list still hold the address, so that SendLit never mails someone
who opted out. Contacts have no uploaded media, so there are no files to
delete.

Over the API, `POST /contacts/bulk-delete/preview` returns the count and
`POST /contacts/bulk-delete` deletes either up to 1000 `contactIds` or every
contact that `match`es a search (`q`), `segmentId` and `filter`. With `match`,
pass the preview's count as `expectedCount`; a different live count returns
409 `count_changed`. A large deletion answers 202 with a `deletionId` to poll
at `GET /contacts/bulk-delete/{deletionId}`. The MCP tools are
`preview_delete_contacts`, `delete_contacts` and `get_contact_deletion`.

## Segments

A segment is a saved, named contact filter — a combination of tag, email, subscription status, and signup date conditions joined with `and`/`or`. Build the filter once, save it as a segment, and reuse it instead of rebuilding it for every broadcast or sequence.

Segments are dynamic: they store the filter, not a list of contacts, so the matching contacts are computed at the time the segment is used. Manage them via the `/segments` endpoints (the Segments section in the API reference), and preview the currently matching contacts with `GET /contacts?segmentId={segmentId}`. For one-off filtering, `GET /contacts` also accepts `filter` as serialized `ContactFilterWithAggregator` JSON. Filters can target fixed contact fields, tags, and `customField` keys. `q`, `segmentId`, and `filter` combine with AND.

For a custom field, `is` matches a number or boolean whether it was stored as such or as text, so `is 42` finds both `42` and `"42"`. Text has to match exactly: `is 501` doesn't find the ZIP code `"00501"`. `is_not` matches every other contact, including those without the field.
