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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { Switch } from "@/components/ui/codelit/switch";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { sesPolicy } from "@/lib/ses-policy";
import { SES_REGIONS } from "@/lib/ses-regions";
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
  region: "Choose your AWS region.",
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

/** Amazon SES access key fields, with the guide to getting a key, on one page:
 * for an ESP that already exists. A new one uses `EspWizard`. */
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
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-4">
      <SesRegionField
        value={value.region}
        onChange={(region) => onChange({ ...value, region })}
      />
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
        <CollapsibleContent className="space-y-5 pt-3">
          <SesPolicyGuide domain={domain} region={value.region} shared={shared} />
          <SesUserGuide />
          <SesKeyGuide />
        </CollapsibleContent>
      </Collapsible>
      <SesKeyInputs value={value} onChange={onChange} />
    </div>
  );
}

export function SesRegionField({
  value,
  onChange,
}: {
  value: string;
  onChange: (region: string) => void;
}) {
  const known = SES_REGIONS.some(({ code }) => code === value);
  return (
    <div className="space-y-1.5">
      <Label htmlFor="esp-region">AWS region</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id="esp-region">
          <SelectValue placeholder="Choose a region" />
        </SelectTrigger>
        <SelectContent>
          {/* An ESP set up by hand may use a region that isn't listed. */}
          {value && !known && <SelectItem value={value}>{value}</SelectItem>}
          {SES_REGIONS.map(({ code, name }) => (
            <SelectItem key={code} value={code}>
              {name} <span className="font-mono text-xs">{code}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        Already use Amazon SES? Pick the region shown at the top of the{" "}
        <GuideLink href="https://console.aws.amazon.com/ses/home">
          SES console
        </GuideLink>
        . New to it? Pick the one closest to you.
      </p>
    </div>
  );
}

/** Makes the IAM policy: what SendLit may do in the AWS account. */
export function SesPolicyGuide({
  domain,
  region,
  shared,
  dnsRecords,
  onDnsRecordsChange,
}: {
  domain: string | null;
  region: string;
  shared: boolean;
  /** Whether SendLit may add the DNS records. */
  dnsRecords?: boolean;
  /** Set to offer it, for a domain on Route 53. */
  onDnsRecordsChange?: (value: boolean) => void;
}) {
  const [teamDomains, setTeamDomains] = useState(false);
  const policy = sesPolicy({
    region: region || "REGION",
    domain: domain ?? "example.com",
    teamDomains,
    dnsRecords,
  });
  return (
    <div className="space-y-3 text-sm">
      {shared && (
        <div className="flex items-center gap-2">
          <Switch
            id="esp-policy-team-domains"
            checked={teamDomains}
            onCheckedChange={setTeamDomains}
          />
          <Label htmlFor="esp-policy-team-domains">
            Teams will send from their own domains
          </Label>
        </div>
      )}
      {onDnsRecordsChange && (
        <div className="flex items-start gap-3 rounded-lg border bg-muted/40 px-4 py-3">
          <Switch
            id="esp-policy-dns"
            checked={dnsRecords}
            onCheckedChange={onDnsRecordsChange}
            aria-describedby="esp-policy-dns-help"
          />
          <div className="space-y-1">
            <Label htmlFor="esp-policy-dns">Add my DNS records for me</Label>
            <p id="esp-policy-dns-help" className="text-muted-foreground">
              Your domain uses Amazon Route 53, so SendLit can add the email records it
              needs. It can&apos;t change or delete the ones you have. It can see the
              names of your other domains there, but not their records.
            </p>
          </div>
        </div>
      )}
      <ol className="list-decimal space-y-3 pl-5">
        <li>
          Copy this policy. It only lets SendLit send email and set up{" "}
          {teamDomains ? "your teams' domains" : (domain ?? "your domain")}.
          <div className="relative mt-2">
            <pre
              data-testid="ses-policy"
              className="max-h-32 overflow-auto rounded-md border bg-card p-3 pr-10 font-mono text-xs leading-5"
            >
              {policy}
            </pre>
            <div className="absolute top-3 right-4">
              <CopyButton value={policy} label="Copy IAM policy" />
            </div>
          </div>
        </li>
        <li>
          Open{" "}
          <GuideLink href="https://console.aws.amazon.com/iam/home#/policies/create">
            Create policy in AWS
          </GuideLink>{" "}
          and choose <strong>JSON</strong>.
        </li>
        <li>
          Replace what&apos;s there with the policy you copied, then press{" "}
          <strong>Next</strong>.
        </li>
        <li>
          Name it <CopyableName value="sendlit" label="Copy policy name" /> and press{" "}
          <strong>Create policy</strong>.
        </li>
      </ol>
    </div>
  );
}

/** Makes the IAM user the key belongs to. */
export function SesUserGuide() {
  return (
    <ol className="list-decimal space-y-3 pl-5 text-sm">
      <li>
        Open{" "}
        <GuideLink href="https://console.aws.amazon.com/iam/home#/users/create">
          Create user in AWS
        </GuideLink>
        , name it <CopyableName value="sendlit" label="Copy user name" /> and press{" "}
        <strong>Next</strong>. Leave console access off.
      </li>
      <li>
        Choose <strong>Attach policies directly</strong>, search for{" "}
        <span className="font-mono">sendlit</span> and tick it.
      </li>
      <li>
        Press <strong>Next</strong>, then <strong>Create user</strong>.
      </li>
    </ol>
  );
}

/** Makes the user's access key. */
export function SesKeyGuide() {
  return (
    <ol className="list-decimal space-y-3 pl-5 text-sm">
      <li>
        Open your{" "}
        <GuideLink href="https://console.aws.amazon.com/iam/home#/users">
          users in AWS
        </GuideLink>{" "}
        and click <span className="font-mono">sendlit</span>.
      </li>
      <li>
        On <strong>Security credentials</strong>, press{" "}
        <strong>Create access key</strong>.
      </li>
      <li>
        Choose <strong>Other</strong>, press <strong>Next</strong>, then{" "}
        <strong>Create access key</strong>.
      </li>
      <li>Copy both values here. AWS shows the secret only once.</li>
    </ol>
  );
}

export function SesKeyInputs({
  value,
  onChange,
}: {
  value: EspKeyForm;
  onChange: (value: EspKeyForm) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="esp-access-key">Access key ID</Label>
        <Input
          id="esp-access-key"
          value={value.accessKeyId}
          onChange={(event) => onChange({ ...value, accessKeyId: event.target.value })}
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
      <p className="text-xs text-muted-foreground">
        SendLit encrypts the key and never shows it again.
      </p>
    </div>
  );
}

function CopyableName({ value, label }: { value: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1 align-middle">
      <span className="font-mono">{value}</span>
      <CopyButton value={value} label={label} />
    </span>
  );
}

export function GuideLink({ href, children }: { href: string; children: ReactNode }) {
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
