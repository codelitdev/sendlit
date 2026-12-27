/** The IAM policy an Amazon SES key needs for SendLit's setup and sending,
 * and nothing more. The docs (`connect-your-esp.md`) show the same one, which
 * `ses-policy.test.ts` checks. */
export function sesPolicy({
  region,
  domain,
  teamDomains = false,
}: {
  region: string;
  domain: string;
  /** For a shared mailbox whose teams register their own sending domains. */
  teamDomains?: boolean;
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
      ],
    },
    null,
    2,
  );
}
