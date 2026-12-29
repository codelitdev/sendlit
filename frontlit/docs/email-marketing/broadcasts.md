---
title: Broadcasts
description: One-time email sends.
nav_order: 40
---

A broadcast is a one-off send to subscribed contacts matching an audience filter. An empty filter (the default "Everyone" audience) sends to all subscribed contacts.

Use **Exclude** to leave contacts out even when they match the audience, for
example everyone tagged `newsletter` except those tagged `customer`. Over the
API and MCP this is the sequence's `excludeFilter`; send `null` to clear it.
The recipient count in the editor already accounts for exclusions.

Broadcasts accept only templates whose `purpose` is `marketing`. Selecting or
submitting a transactional template returns `422 template_not_marketing`.
Marketing templates contain one final managed footer. SendLit renders the
workspace mailing address and recipient-specific unsubscribe URL at delivery
time.

## Edit a scheduled broadcast

Once a broadcast is scheduled, changes to its subject and content are saved
as a draft and the broadcast keeps the last published version. Until you
click **Publish changes**, the **Content** section shows **Unpublished
changes** and warns that the broadcast will send the published version at its
send time. **Discard** throws the draft away, and **Version history**, in the
**⋯** menu next to **Edit content**, restores an earlier published version
into the draft. Its title stays the published subject until you publish a new one.
When the broadcast starts sending, any unpublished changes are dropped, and a
broadcast that has started sending can't be changed. Cancelling the
schedule makes it a draft again, and edits are saved directly. See
[Edit a running sequence](/docs/email-marketing/sequences#edit-a-running-sequence)
for the API and MCP calls; a broadcast has no contacts in flight, so
publishing it takes no `scope`.

## Plain text and the web version

Every broadcast and sequence email is sent with a plain-text part generated
from the HTML, which spam filters and text-only mail clients expect.

The managed footer links a hosted web version of the email
("View in browser"). The link is signed and personal to the recipient, so the
web version shows their merge-tag data and their unsubscribe link. It has no
open or click tracking and isn't indexed by search engines. To place the link
elsewhere in your content, use the `{{ view_in_browser_url }}` merge tag.

The web version shows the email as it was sent. If you edit a sequence email
later, people who already got it still see the version they received, and a
test's link shows the email as you tested it.

Once a broadcast is [published to the web](/docs/email-marketing/web-archive), the
footer link goes to its public page instead, and so does the
`{{ web_version_url }}` merge tag. Before that, `{{ web_version_url }}` is the
recipient's own web version.

### Turn the web version off

Some emails don't belong on the web, such as onboarding, trial or account
emails. New sequences start with **View in browser** off. Turn it off on a
broadcast or an older sequence (through the
API or MCP `update_sequence`, this is `viewInBrowser: false`). Its emails are
then sent without the footer link, `{{ view_in_browser_url }}` is empty, and
the web versions behind links already sent stop working. Turning it back on
restores them. It doesn't affect a broadcast's
[public page](/docs/email-marketing/web-archive), which you publish separately.

## See who bounced or complained

On a broadcast's or sequence's page, **Bounce rate** and **Spam complaints**
in Email Performance open the recipients behind the number once it is above
zero. Each row shows the address, whether it was a hard bounce (the address
doesn't exist or never accepts mail) or a soft one (temporary, such as a full
mailbox), your email provider's reason, when it happened, and whether the
address is now on your [suppression list](/docs/email-marketing/delivery-feedback).
Reasons appear once your provider reports the bounce or complaint, so
[connect its feedback webhook](/docs/email-marketing/delivery-feedback) to get them.

A contact's page shows the same outcome for every email it was sent
(delivered, bounced, spam complaint) under **Delivery history**. Through the
API, use `GET /sequences/{sequenceId}/deliveries?outcome=bounced` (or
`complained`); over MCP, `list_sequence_deliveries`.

## Automatic pause on bounces and complaints

While a broadcast or sequence sends, SendLit watches its bounce and spam
complaint rates. Once at least 100 of its emails went out, it pauses
automatically when more than 2% bounce or more than 0.08% are marked as spam.
It also pauses after five failed sends in a row, or straight away when your
email provider refuses to send at all (for example an account that is
suspended or a sender that isn't verified). Throttling never pauses it; those
emails just wait.

The broadcast's page then explains why and shows the bounce and complaint
rates, and the organization's owners get an email. Emails that haven't gone
out yet stay queued: clean your list or fix your provider, then choose
**Resume**. Rates after a resume start over. Self-hosters can tune the
thresholds with `AUTO_PAUSE_MIN_SENT`, `AUTO_PAUSE_BOUNCE_BPS`,
`AUTO_PAUSE_COMPLAINT_BPS` and `AUTO_PAUSE_CONSECUTIVE_FAILURES`.

## Send a test

Use **Send test** in the broadcast editor (or the full-screen content editor)
to send yourself a copy before launching. It saves your changes first, then
sends the email exactly as recipients will get it (merge tags, footer,
tracking) with `[Test]` added to the subject, through the delivery source the
real send will use. It defaults to your own address and accepts up to five.
When the recipient is one of your contacts, merge tags use their data.
Opens, clicks and the unsubscribe link in a test change nothing, and
suppressed addresses are skipped.
The email's `lastTestSentAt` records when the last test went out.

### Test limits

Tests don't count towards your plan, so they have limits of their own, like
other email marketing platforms. Every address counts as one test:

- **100 tests per team** in any 24 hours, and no more than 50 in any 3 hours.
- **20 tests per email** in any 24 hours.

When you reach a limit, Send test says so; earlier tests age out of the
window over time. Tests sent through an organization's shared mailbox also
count against your team's shared-delivery quota, because the organization
pays for that mailbox. Tests through your team's own ESP don't.

Self-hosters can change the limits with `TEST_SEND_DAILY_LIMIT`,
`TEST_SEND_BURST_LIMIT`, `TEST_SEND_BURST_HOURS` and
`TEST_SEND_EMAIL_DAILY_LIMIT`.

Over the API: `POST /sequences/{sequenceId}/emails/{emailId}/test` with an
optional `{ "to": ["you@example.com"] }`. API keys have no signed-in user, so
they must pass `to`. The MCP tool is `send_sequence_email_test`.

## Unsubscribing

Opening the unsubscribe URL shows a confirmation page; the contact is
unsubscribed only when they confirm. Security scanners and mail clients that
prefetch links therefore can't unsubscribe anyone. A `POST` to the same URL
unsubscribes immediately, which is how mailbox providers' one-click
unsubscribe (RFC 8058) works.

Broadcast delivery uses the same sequence state machine as automations:

- `draft` means the broadcast is editable.
- `active` with a future send time means scheduled.
- `active` after the send time means sending.
- `completed` means sent.

The first email's `delayInMillis` stores the absolute send timestamp for broadcasts.
Over the API or MCP you can change it while the broadcast is scheduled, without
pausing it: the send moves to the new time, and a time in the past sends it
right away. Once the scheduled time has come, changing it fails with "This
broadcast has already been sent" (MCP reason `mail_already_sent`) and the
request saves nothing.

## Delete or archive a broadcast

Use the **⋯** menu on the Broadcasts list, or the buttons on the broadcast
page.

- **Drafts and scheduled broadcasts** can be deleted. Deleting a scheduled
  broadcast cancels its send. Images only it used are deleted from the media
  library. Deleting is permanent.
- **A broadcast that is sending** can't be deleted or archived. Pause it first.
- **A sent broadcast** can't be deleted, so its report is never lost (the API
  answers `409 broadcast_sent`). Archive it instead. An archived broadcast:
  - leaves the Broadcasts list. Pick **Archived** in the list's filter to see
    it;
  - keeps its report, delivery history and images, and the "view in browser"
    links in the emails you sent keep working;
  - leaves the [web archive](/docs/email-marketing/web-archive), its RSS feed and
    sitemap.

  **Unarchive** puts it back in the list, and back on the web archive if it
  was published there.

With the API, `DELETE /sequences/{sequenceId}` deletes,
`POST /sequences/{sequenceId}/archive` and `/unarchive` archive and restore,
and `GET /sequences?type=broadcast&archived=only` lists archived broadcasts.
MCP clients use `delete_sequence`, `archive_broadcast` and
`unarchive_broadcast`.
