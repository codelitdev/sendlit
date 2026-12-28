/** The IAM policy an Amazon SES key needs for SendLit's setup and sending,
 * and nothing more. The docs (`connect-your-esp.md`) show the same one, which
 * `ses-policy.test.ts` checks. */
export function sesPolicy({
  region,
  domain,
  teamDomains = false,
  dnsRecords = false,
}: {
  region: string;
  domain: string;
  /** For a shared mailbox whose teams register their own sending domains. */
  teamDomains?: boolean;
  /** Let SendLit create the domain's DNS records in Route 53. */
  dnsRecords?: boolean;
}): string {
  const identity = teamDomains ? "*" : domain;
  return JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: [
            "ses:CreateEmailIdentity",
            ...(teamDomains ? ["ses:DeleteEmailIdentity"] : []),
            "ses:GetEmailIdentity",
            "ses:PutEmailIdentityMailFromAttributes",
            "ses:SendRawEmail",
          ],
          Resource: `arn:aws:ses:${region}:*:identity/${identity}`,
        },
        {
          Effect: "Allow",
          Action: [
            "ses:CreateConfigurationSet",
            "ses:CreateConfigurationSetEventDestination",
            "ses:SendRawEmail",
          ],
          Resource: `arn:aws:ses:${region}:*:configuration-set/sendlit-*`,
        },
        {
          Effect: "Allow",
          Action: ["sns:CreateTopic", "sns:SetTopicAttributes", "sns:Subscribe"],
          Resource: `arn:aws:sns:${region}:*:sendlit-*`,
        },
        ...(dnsRecords
          ? [
              {
                Effect: "Allow",
                // To find the domain's zone. AWS can't limit this one.
                Action: "route53:ListHostedZonesByName",
                Resource: "*",
              },
              {
                Effect: "Allow",
                Action: "route53:ChangeResourceRecordSets",
                Resource: "arn:aws:route53:::hostedzone/*",
                Condition: {
                  "ForAllValues:StringLike": {
                    "route53:ChangeResourceRecordSetsNormalizedRecordNames": [
                      `*._domainkey.${domain}`,
                      `bounce.${domain}`,
                      `_dmarc.${domain}`,
                    ],
                  },
                  "ForAllValues:StringEquals": {
                    "route53:ChangeResourceRecordSetsRecordTypes": [
                      "CNAME",
                      "MX",
                      "TXT",
                    ],
                    // Not UPSERT or DELETE: existing records stay as they are.
                    "route53:ChangeResourceRecordSetsActions": ["CREATE"],
                  },
                },
              },
            ]
          : []),
      ],
    },
    null,
    2,
  );
}
