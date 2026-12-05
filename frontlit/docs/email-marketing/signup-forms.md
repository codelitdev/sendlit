---
title: Signup forms
description: Let people subscribe themselves from a hosted page or a form on your website.
nav_order: 20
---

A signup form adds the people who fill it in to your contacts. Create one in
**Signup forms → New form**. Each form has:

- **Tags** added to everyone who subscribes through it, for example
  `newsletter`. Use them in segments, or start a sequence on the tag.
- **Double opt-in** (on by default). SendLit emails a confirmation link and
  subscribes the person only once they click it and press **Confirm
  subscription**. This keeps typos, fake addresses and spam traps off your
  list, which protects your sender reputation. The link is valid for three
  days.
- **Redirect after signup** (optional): an `http(s)` URL to send people to
  after they submit the form, and after they confirm. Without it, SendLit shows
  its own thank-you page.

New subscribers trigger "subscriber added" sequences, so a welcome sequence
starts on its own. The confirmation email is sent through your team's email
provider and appears in the transactional log.

## Double opt-in needs a sending mailbox

The confirmation email has to come from somewhere, so you can't create a
double opt-in form, or switch a form to double opt-in, until your team can
send email. Add a mailbox under **Settings → Email service providers** (or
ask your organization to share one), or use single opt-in.

If sending stops working later, for example because the mailbox was removed
or sending was paused, the **Signup forms** page warns you and marks the
affected forms **Can't send confirmations**. Until you fix it, those forms
turn signups away with "This form can't accept signups right now" rather than
pretending a confirmation email was sent. The API returns the reason in the
form's `sendingIssue` field.

## Share or embed a form

Every form has a hosted page at `https://<your SendLit API>/f/<formId>`. Open
it from the form's row, or link to it from anywhere.

To put the form on your own website, choose **Embed** and paste the HTML. Style
it as you like, but keep the field names: `email` (required), `name`
(optional) and the hidden `website` field, which catches spam bots. The
hidden `consent_wording` field is kept in each subscriber's
[consent record](/docs/email-marketing/contacts#consent-records) as the text
they agreed to, so make it match what your form says.

```html
<form action="https://<your SendLit API>/f/frm_..." method="post">
  <input type="email" name="email" placeholder="you@example.com" required>
  <input type="text" name="name" placeholder="Your name">
  <input type="text" name="website" tabindex="-1" autocomplete="off"
    style="position:absolute;left:-9999px" aria-hidden="true">
  <input type="hidden" name="consent_wording"
    value="Subscribe to our emails. You can unsubscribe at any time.">
  <button type="submit">Subscribe</button>
</form>
```

From JavaScript, post JSON to the same URL; it allows cross-origin requests:

```js
await fetch("https://<your SendLit API>/f/frm_...", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, name, consent_wording: "Send me your newsletter" }),
});
// 200 { "status": "confirmation_sent" | "subscribed" }
// 400 { "error": "invalid_email" }, 429 { "error": "too_many_requests" }
// 503 { "error": "form_unavailable", "message": "..." } when the team can't
//     send the confirmation email
```

## What SendLit filters out

The answer is the same whether or not an address was accepted, so a form
can't be used to find out who is on your list. (A form that can't send
confirmations answers `503` to every address alike.) SendLit quietly drops:

- addresses on your [suppression list](/docs/activity/suppressions), and disposable
  email domains (from the community-maintained
  [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains)
  list, refreshed weekly);
- submissions that fill in the hidden `website` field;
- more than two confirmation emails a day to one address.

Each form takes at most 10 submissions an hour from one network and 1,000 a
day in total; beyond that it answers `429`.

A single opt-in form subscribes new addresses straight away, but never
resubscribes someone who unsubscribed. They can come back through a double
opt-in form, because clicking the confirmation link proves it's them.

## Collect signups on your own pages

If your own server collects the email address, for example in a signup form
your app renders itself, submit it to a form with your team's API key:

```js
await fetch("https://<your SendLit API>/forms/frm_.../submissions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-sendlit-apikey": process.env.SENDLIT_API_KEY,
  },
  body: JSON.stringify({ email, name, clientIp }),
});
// 200 { "status": "confirmation_sent" | "subscribed" }
```

It works like the public form: the same double opt-in email, filters and
answers. Pass the visitor's IP address as `clientIp`, so the per-network
limit counts them and not your server. A double opt-in form doesn't email
someone who is already subscribed. With the SDK, call
`sendlit.forms.submit(formId, { email, name, clientIp })`.

### Send your own confirmation email

For a double opt-in form, you can write the confirmation email yourself and
point its link at your own page, for example to match your site's language.
Add `confirmation` to the submission:

```js
body: JSON.stringify({
  email,
  name,
  clientIp,
  confirmation: {
    url: "https://example.com/newsletter/confirm/{{token}}",
    email: {
      subject: "Confirm your subscription",
      html: '<p><a href="{{confirmUrl}}">Yes, subscribe me</a></p>',
      text: "Confirm your subscription: {{confirmUrl}}",
    },
  },
}),
```

- `url` must contain `{{token}}`, which is replaced with the confirmation token.
- Both bodies must contain `{{confirmUrl}}`, which is replaced with the link.
- You can pass either one on its own. Without `url`, the link opens SendLit's
  confirmation page. Without `email`, SendLit sends its own email.

Your page confirms the signup when the person presses a button on it:

```js
await fetch("https://<your SendLit API>/forms/frm_.../confirmations", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-sendlit-apikey": process.env.SENDLIT_API_KEY,
  },
  body: JSON.stringify({ token }),
});
// 200 { "status": "confirmed" }, or 400 { "error": "invalid_token" }
```

Don't confirm when the page loads: email security scanners open links too.
The token works for three days, and only with the form it was sent from. With
the SDK, call `sendlit.forms.confirm(formId, token)`.

Send the person's IP address and browser too (`clientIp` and `userAgent` in
the body, or `sendlit.forms.confirm(formId, token, { clientIp, userAgent })`)
so their consent history shows who confirmed. Without them it shows the
details from the signup.

## API and MCP

Manage forms with the `/forms` endpoints in the [API reference](/docs/api-reference)
or the `*_signup_form` MCP tools. The submission URL itself is public and
needs no API key.
