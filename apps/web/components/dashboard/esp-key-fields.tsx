"use client";

import {
  apiKeyProviders,
  type EspKeyCredentials,
  espKeyCredentialsSchema,
} from "@sendlit/api-contract";
import { ChevronRight, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import { CopyButton } from "@/components/dashboard/dns-records-table";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { Switch } from "@/components/ui/codelit/switch";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { sesPolicy } from "@/lib/ses-policy";
import { cn } from "@/lib/utils";

export const CONNECT_DOCS_URL =
  "https://docs.sendlit.app/email-marketing/connect-your-esp";

/** Whether SendLit can set this provider up from an API key. */
export function connectsWithKey(provider: string): boolean {
  return (apiKeyProviders as readonly string[]).includes(provider);
}

export type EspKeyForm = {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
};

export const emptyEspKeyForm: EspKeyForm = {
  accessKeyId: "",
  secretAccessKey: "",
  region: "",
};

const FIELD_ERRORS: Record<string, string> = {
  accessKeyId:
    "Enter a long-lived access key ID. It starts with AKIA; temporary keys (ASIA…) can't send.",
  secretAccessKey: "Enter the secret access key exactly as AWS shows it.",
  region: "Enter your SES region as a code, like eu-west-1.",
};

/** The credentials to send, or what to fix in the form. */
export function parseEspKeyForm(
  form: EspKeyForm,
): { credentials: EspKeyCredentials } | { error: string } {
  const parsed = espKeyCredentialsSchema.safeParse({ provider: "ses", ...form });
  if (parsed.success) return { credentials: parsed.data };
  const field = String(parsed.error.issues[0]?.path[0]);
  return { error: FIELD_ERRORS[field] ?? "Check the key and try again." };
}

/** Amazon SES access key fields, with the guide to getting a key. */
export function EspKeyFields({
  value,
  onChange,
  domain,
  shared,
}: {
  value: EspKeyForm;
  onChange: (value: EspKeyForm) => void;
  /** The From address's domain, once entered. */
  domain: string | null;
  /** A shared mailbox, whose teams may use their own sending domains. */
  shared: boolean;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="esp-region">SES region</Label>
        <Input
          id="esp-region"
          value={value.region}
          onChange={(event) => onChange({ ...value, region: event.target.value })}
          placeholder="e.g. eu-west-1"
          className="max-w-xs font-mono"
          autoComplete="off"
        />
        <p className="text-xs text-muted-foreground">
          Shown in the top bar of the SES console.
        </p>
      </div>
      <SesKeyGuide domain={domain} region={value.region.trim()} shared={shared} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="esp-access-key">Access key ID</Label>
          <Input
            id="esp-access-key"
            value={value.accessKeyId}
            onChange={(event) =>
              onChange({ ...value, accessKeyId: event.target.value })
            }
            placeholder="AKIA…"
            className="font-mono"
            autoComplete="off"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="esp-secret-key">Secret access key</Label>
          <Input
            id="esp-secret-key"
            type="password"
            value={value.secretAccessKey}
            onChange={(event) =>
              onChange({ ...value, secretAccessKey: event.target.value })
            }
            className="font-mono"
            autoComplete="new-password"
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        The key is stored encrypted and never shown again. SendLit uses it to set up
        your account; emails go out with a separate password made from it.
      </p>
    </div>
  );
}

function SesKeyGuide({
  domain,
  region,
  shared,
}: {
  domain: string | null;
  region: string;
  shared: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [teamDomains, setTeamDomains] = useState(false);
  const policy = sesPolicy({
    region: region || "REGION",
    domain: domain ?? "example.com",
    teamDomains,
  });
  const unfilled = [
    ...(region ? [] : ["REGION"]),
    ...(domain || teamDomains ? [] : ["example.com"]),
  ];
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="rounded-lg border bg-muted/40 px-4 py-3"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded text-left text-sm font-medium outline-none focus-visible:shadow-[var(--shadow-focus)]">
        <ChevronRight
          className={cn("size-4 transition-transform", open && "rotate-90")}
        />
        How to get an Amazon SES access key
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-3 text-sm">
        <ol className="list-decimal space-y-3 pl-5">
          <li>
            In{" "}
            <GuideLink href="https://console.aws.amazon.com/iam/home#/policies/create">
              IAM → Create policy
            </GuideLink>
            , choose JSON, paste this policy and save it as{" "}
            <span className="font-mono">sendlit</span>. It lets SendLit send and set up
            your domain, and nothing else.
            {shared && (
              <span className="mt-2 flex items-center gap-2">
                <Switch
                  id="esp-policy-team-domains"
                  checked={teamDomains}
                  onCheckedChange={setTeamDomains}
                />
                <Label htmlFor="esp-policy-team-domains">
                  Teams will send from their own domains
                </Label>
              </span>
            )}
            <div className="relative mt-2">
              <pre
                data-testid="ses-policy"
                className="max-h-48 overflow-auto rounded-md border bg-card p-3 pr-10 font-mono text-xs leading-5"
              >
                {policy}
              </pre>
              <div className="absolute top-3 right-4">
                <CopyButton value={policy} label="Copy IAM policy" />
              </div>
            </div>
            {unfilled.length > 0 && (
              <span className="mt-1 block text-xs text-muted-foreground">
                Fill in the {domain || teamDomains ? "" : "From email"}
                {unfilled.length === 2 ? " and " : ""}
                {region ? "" : "SES region"} above first, and SendLit replaces{" "}
                <span className="font-mono">{unfilled.join(" and ")}</span> for you.
              </span>
            )}
          </li>
          <li>
            In{" "}
            <GuideLink href="https://console.aws.amazon.com/iam/home#/users/create">
              IAM → Create user
            </GuideLink>
            , add a user without console access and attach the{" "}
            <span className="font-mono">sendlit</span> policy.
          </li>
          <li>
            Open the user, go to Security credentials → Create access key, and choose
            “Third-party service”. Copy both values below.
          </li>
        </ol>
        <p className="text-xs text-muted-foreground">
          A new SES account can only email verified addresses until AWS grants it
          production access. <GuideLink href={CONNECT_DOCS_URL}>Full guide</GuideLink>
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function GuideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
    >
      {children}
      <ExternalLink className="size-3.5" />
    </a>
  );
}
