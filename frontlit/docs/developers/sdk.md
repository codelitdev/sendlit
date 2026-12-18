---
title: TypeScript SDK
description: Call the SendLit API from Node.js with the official typed client.
nav_order: 40
---

The `sendlit` package is the official server-side SDK for the SendLit REST
API. Its request and response types come from the same contract the API
validates against.

```bash
npm install sendlit
```

The SDK requires Node.js 18 or later and runs on the server only. It throws if
it's constructed in a browser, so an API key can't end up in client code.

## Quickstart

```ts
import { SendLit } from "sendlit";

const sendlit = new SendLit({ apiKey: process.env.SENDLIT_API_KEY });

const contact = await sendlit.contacts.create({
    email: "ada@example.com",
    name: "Ada Lovelace",
    tags: ["signup"],
});

await sendlit.contacts.addTag(contact.contactId, "onboarding");
```

## Configuration

| Option        | Env var            | Description                                                                                                                                  |
| ------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`      | `SENDLIT_API_KEY`  | A [team key](/docs/developers/api-keys) (`sl_live_…`) or an organization key (`sl_org_live_…`). The SDK sends each in the header the API expects. |
| `accessToken` | —                  | An OAuth access token. Use it instead of `apiKey`.                                                                                           |
| `endpoint`    | `SENDLIT_ENDPOINT` | The API base URL. Defaults to `https://api.sendlit.app`. Set it to your own API URL when self-hosting.                                       |
| `teamId`      | `SENDLIT_TEAM_ID`  | The team to act on, when the credential can reach more than one team. A team key is already bound to one team.                               |
| `maxRetries`  | —                  | How many times to retry a failed call. Default `2`.                                                                                          |
| `timeout`     | —                  | Per-attempt timeout in milliseconds. Default `30000`.                                                                                        |

## Resources

| Resource                 | Covers                                                                  |
| ------------------------ | ----------------------------------------------------------------------- |
| `sendlit.contacts`       | Contacts, tags, and the emails and events of a contact                  |
| `sendlit.segments`       | Saved segments                                                          |
| `sendlit.templates`      | Team templates and built-in starters                                    |
| `sendlit.sequences`      | Broadcasts and sequences, their emails, and stats                       |
| `sendlit.emails`         | [Transactional email](/docs/developers/transactional)                        |
| `sendlit.events`         | [Custom events](/docs/developers/events) and the team's event definitions    |
| `sendlit.provisioning`   | [Provisioned teams](/docs/developers/provisioning), with an organization key |
| `sendlit.suppressions`   | The team's do-not-send list                                             |
| `sendlit.deliveryEvents` | Delivery, bounce, and complaint history                                 |

List methods return one page as `{ items, total }`. Methods named `listAll`
return an async iterator that fetches the remaining pages as you go:

```ts
for await (const contact of sendlit.contacts.listAll()) {
    console.log(contact.email);
}
```

## Contacts and onboarding sequences

`contacts.create` finds or creates a contact by email within the team.

- A new contact fires `subscriber:added`, which enrolls it in every active
  sequence with that trigger. Use this to start an onboarding sequence when a
  user signs up.
- If the email already exists, SendLit returns the existing contact unchanged
  and fires no event. A repeat signup doesn't re-enroll the contact.
- Tags passed to `create` don't fire `tag:added`.
- `contacts.update` with `tags` fires `tag:added` for each tag it adds and
  `tag:removed` for each tag it removes, like `addTag` and `removeTag`.

## Consent records

Pass what the person agreed to as `consent` on `contacts.create`,
`contacts.update` and `forms.submit`, and read the history with
`contacts.consent(contactId)`:

```ts
await sendlit.contacts.update(contact.contactId, {
    subscribed: true,
    consent: { source: "checkout", wording: "Email me about new courses", actor: "contact" },
});
const history = await sendlit.contacts.consent(contact.contactId);
```

`contacts.import` needs `consentConfirmed: true` to import anyone as
subscribed. See [Consent records](/docs/email-marketing/contacts#consent-records)
for every field.

## Custom events

`events.track` records an event for a contact and starts every active
sequence triggered by it. An unknown email creates the contact unless you pass
`createContact: false`.

```ts
await sendlit.events.track({
    email: user.email,
    eventName: "course purchased",
    properties: { courseName: course.title, price: order.amount },
    idempotencyKey: order.id,
});
```

`events.definitions` has `list`, `get`, `create`, `update` and `delete` for
the team's events, by name. `contacts.events(contactId)` lists the events a
contact sent. See [Custom events](/docs/developers/events).

## Errors

Every failed call rejects with a `SendLitError`. It has these fields:

- `status`: the HTTP status, or `0` when no response was received.
- `code`: the API's `error` value. See [Errors](/docs/developers/errors).
- `message`: a readable description.
- `body`: the full response body.

The SDK validates resource IDs before it sends a request. An empty or
malformed ID rejects with `invalid_argument` and never reaches the API.

## Retries

The SDK retries with exponential backoff and honors `Retry-After`.

- A `429` is retried for every call, because the API rejected the request
  before doing any work.
- A `5xx`, timeout, or network error is retried only when the call is safe to
  repeat. That covers reads, `PUT` and `DELETE` requests, `contacts.create`,
  `contacts.addTag`, `provisioning.provisionTeam`, and `emails.send` and
  `events.track` with an `idempotencyKey`.

```ts
await sendlit.emails.send({
    to: "ada@example.com",
    subject: "Your receipt",
    templateId: "tpl_…",
    variables: { amount: "$10" },
    idempotencyKey: `receipt-${order.id}`,
});
```

## Platform example

A multi-tenant platform provisions one team per tenant with its organization
key, then uses each team's own key for contacts and email.

```ts
import { SendLit } from "sendlit";

const platform = new SendLit({ apiKey: process.env.SENDLIT_ORG_API_KEY });

const team = await platform.provisioning.provisionTeam({
    externalId: tenant.id,
    name: tenant.name,
    postalAddress: {
        line1: tenant.street,
        city: tenant.city,
        postalCode: tenant.postalCode,
        country: tenant.country, // ISO 3166-1 alpha-2, such as "GB"
    },
});
if (team.created) {
    // The plaintext key is returned only once. Encrypt and store it now.
    await saveTeamKey(tenant.id, team.teamId, team.apiKey);
}

const sendlit = new SendLit({ apiKey: await loadTeamKey(tenant.id) });

await sendlit.contacts.create({ email: user.email, name: user.name });

const [template] = await sendlit.templates.list({ purpose: "marketing" });
const broadcast = await sendlit.sequences.create({
    type: "broadcast",
    templateId: template.templateId,
});
await sendlit.sequences.updateEmail(
    broadcast.sequenceId,
    broadcast.emails[0].emailId,
    { subject: "What's new", published: true, delayInMillis: Date.now() },
);
await sendlit.sequences.start(broadcast.sequenceId);
```

Starting a broadcast or sequence requires a mailing address in the team's
settings and a way to send email: an organization delivery grant or the
team's own ESP.

The address is a structured `postalAddress`; SendLit formats it into the
footer, and `get()` returns the same fields, so you can show them again for
editing:

```ts
await sendlit.settings.general.update({
    postalAddress: {
        line1: "18 Harbour Lane",
        city: "Bristol",
        postalCode: "BS1 4RN",
        country: "GB", // ISO 3166-1 alpha-2
    },
});
// The footer shows "18 Harbour Lane", "Bristol, BS1 4RN", "United Kingdom".
```

`postalAddress: null` clears it. A country code that isn't a current ISO
3166-1 alpha-2 code is a 400 `postal_country_invalid`. Use
`formatPostalAddress` from `@sendlit/email-blocks/postal-address` to show the
address the way the footer does.

While a broadcast or sequence is active, `updateEmail` saves subject and
content changes as a draft, and contacts keep getting the published version
until you call `sendlit.sequences.publishChanges(sequenceId)`. See
[Edit a running sequence](/docs/email-marketing/sequences#edit-a-running-sequence).
