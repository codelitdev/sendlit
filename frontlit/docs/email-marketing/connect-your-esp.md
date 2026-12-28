---
title: Connect your email provider
description: Connect Amazon SES with an access key and let SendLit set up DKIM, SPF and bounce notifications, or use SMTP.
nav_order: 65
---

SendLit sends through your own email provider account. How you connect it
depends on the provider:

| Provider | Connect with | What SendLit sets up |
| --- | --- | --- |
| Amazon SES | [An access key](#amazon-ses) | Sending domain, bounce domain and bounce notifications |
| Resend, SendGrid, Postmark, Mailgun | [SMTP](#smtp) | Nothing yet: follow the manual guides |
| Any other server | [SMTP](#smtp) | Nothing |

If Amazon Route 53 hosts your domain's DNS, SendLit can also
[add the DNS records](#dns-records-in-route-53) for you. Otherwise you add them
yourself: SendLit shows the exact records to copy.

Connecting a provider needs a team admin. For a mailbox shared by several teams,
use **Organizations → Shared mailboxes** instead; the steps are the same.

## Amazon SES

SES doesn't have simple API keys like other providers. You need an **IAM access
key**: an ID and a secret that belong to a user in your AWS account.

### 1. Create the policy

The policy decides what the key may do. This one can send from your domain and
set it up in SES, and nothing else in your AWS account.

1. Open [IAM → Create policy](https://console.aws.amazon.com/iam/home#/policies/create)
   and choose **JSON**.
2. Paste the policy below. Replace `REGION` with your SES region, such as
   `eu-west-1`, and `example.com` with the domain of your From address. The
   dashboard shows this policy with both already filled in.
3. Save it as `sendlit`.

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

#### DNS records in Route 53

If your domain's DNS is in Route 53 in the same AWS account, the wizard offers
**Add my DNS records for me**. The policy then also has these two statements:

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

- **It can only add records.** The key can't change or delete the ones you have,
  and it can only add the DKIM, bounce and DMARC records of this domain.
- **It can list your hosted zones**, to find the right one. That shows the names
  of all zones in the account, not their records. AWS can't limit this further.

To allow it later, add both statements to the `sendlit` policy in AWS. Then press
**Continue setup** on the ESP and **Add them for me**.

If a name already has a record, SendLit leaves it alone and says so. The DMARC
record it adds is `v=DMARC1; p=none;`, which only monitors, and only when neither
your domain nor its parent has one.

### 2. Create the user and its key

1. Open [IAM → Create user](https://console.aws.amazon.com/iam/home#/users/create).
   Leave console access off and attach the `sendlit` policy.
2. Open the user, go to **Security credentials → Create access key** and choose
   **Other**.
3. Copy the **access key ID** (it starts with `AKIA`) and the **secret access
   key**. AWS shows the secret only once.

Temporary keys, which start with `ASIA`, don't work: SES refuses them for
sending.

### 3. Connect it in SendLit

1. In **Settings → Email service providers**, press **New ESP** and choose
   **Amazon SES**. SendLit asks one thing at a time.
2. Enter your From address and pick your AWS region. The region is in the top bar
   of the SES console.
3. Follow the screens for the policy, the user and the key above. The policy is
   ready to copy.
4. Press **Connect and set up**. SendLit checks the key first and saves nothing
   if AWS refuses it.
5. Add the DNS records it shows at your DNS provider, unless SendLit added them to
   Route 53 for you. Then press **Check again**. They can take a few hours. Press **Finish later** to leave, and
   **Continue setup** in the ESP list to carry on.
6. Press **Send test email**. When it arrives, press **It arrived, start sending**.

SendLit names the ESP after your domain. To rename it, or to set a reply-to
address, sending limits or warm-up, edit it from the list.

A new SES account is in the *sandbox*: it can only email addresses you have
verified in SES. Request production access in the SES console before you send
to your contacts.

### What SendLit creates in your AWS account

| Step | In AWS | Why |
| --- | --- | --- |
| Sending domain | An SES identity for your From domain, with Easy DKIM. A domain you already have is reused, and its DKIM settings stay as they are. | Signs your email |
| Bounce domain | `bounce.<your domain>` as the identity's custom MAIL FROM domain, unless it already has one. Until its DNS records are found, SES uses its own domain, so email is never held up. | Lines SPF up with your domain |
| DNS records | Only if you allow it: the domain's DKIM, bounce and DMARC records in Route 53. | [Saves you copying them](#dns-records-in-route-53) |
| Bounce notifications | An SNS topic and an SES configuration set, both named `sendlit-…`, that report bounces and complaints to SendLit. | [Suppresses bad addresses](/docs/email-marketing/delivery-feedback) |

Each step shows **Done**, **Skipped** or **Failed**. When the key lacks a
permission, SendLit names it: add it to the policy and press **Run setup again**.
Running setup again is always safe, because it only creates what is missing.

Bounce notifications are skipped when you already set them up by hand, or when
a self-hosted SendLit has no public HTTPS address for AWS to reach.

If you change the From address to another domain, SendLit runs setup for the new
one. Add that domain to the policy first.

### How the key is stored

SendLit encrypts the key and never shows it again. It uses the key only for
setup and domain checks. Email goes out with a separate SMTP password made from
the key, so the part of SendLit that sends never reads the key itself.

### Replace the key

Edit the ESP and press **Replace key**. SendLit checks the new key before it
replaces the old one. The ESP goes back to draft: send a test email and activate
it again. Then **delete the old key in AWS**, since replacing it in SendLit
doesn't revoke it.

An SES ESP that uses SMTP credentials can move to a key the same way, with
**Connect with a key**. If you set up its bounce notifications by hand, they stay as
they are.

### Stop using it

Retiring or removing the ESP deletes the key from SendLit. In AWS, delete:

- the access key and the `sendlit` user and policy;
- the SNS topic and the SES configuration set named `sendlit-…`;
- the SES identity and its DNS records, only if nothing else sends from that
  domain.

### Shared mailboxes whose teams use their own domains

[Team sending domains](/docs/self-hosting/team-sending-domains) are registered
in the same SES account, so the key needs access to every identity and
permission to remove one. Use this wider policy only for that case:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ses:CreateEmailIdentity",
        "ses:DeleteEmailIdentity",
        "ses:GetEmailIdentity",
        "ses:PutEmailIdentityMailFromAttributes",
        "ses:SendRawEmail"
      ],
      "Resource": "arn:aws:ses:REGION:*:identity/*"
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

## SMTP

Every other provider connects with the SMTP host, port, username and password
from its console. SendLit fills in what it knows. For Amazon SES, press **Already
have SES SMTP credentials?** on the region screen.

Then set up the rest by hand:

1. [Authenticate your domain](/docs/email-marketing/domain-authentication) with
   SPF, DKIM and DMARC.
2. [Set up bounce and complaint feedback](/docs/email-marketing/delivery-feedback).
   For Amazon SES, follow
   [Amazon SES bounces and complaints](/docs/self-hosting/amazon-ses-feedback).

## Over the API

`POST /settings/esps/connect` creates an ESP from a key,
`PUT /settings/esps/{espId}/key` replaces the key and
`POST /settings/esps/{espId}/setup` runs setup again. Pass `addDnsRecords: true` to
the first or last to add the DNS records in Route 53 too. Organizations have the same
three under `/organizations/{organizationId}/esps`. See the
[API reference](/docs/api-reference).

Keys can't be passed through the [MCP server](/docs/developers/mcp), so they
never reach an AI model. An assistant can still run setup again with
`run_esp_setup`.
