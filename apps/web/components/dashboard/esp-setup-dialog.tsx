"use client";

import { Check, Minus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Banner } from "@/components/dashboard/banner";
import { DialogSection } from "@/components/dashboard/dialog-section";
import { DnsRecordsTable } from "@/components/dashboard/dns-records-table";
import { CONNECT_DOCS_URL } from "@/components/dashboard/esp-key-fields";
import { Loading } from "@/components/dashboard/loading";
import { Badge } from "@/components/ui/codelit/badge";
import { Button } from "@/components/ui/codelit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import {
  type EspConfig,
  type EspSetupResult,
  runEspSetup,
  runOrganizationEspSetup,
} from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import { presentDeliverySourceError } from "@/lib/delivery-source";
import { cn } from "@/lib/utils";

type StepName = "domain" | "bounceDomain" | "bounceNotifications";
type Step = EspSetupResult[StepName];
type Section = StepName | "dns";

/** What to open: an ESP with the setup it just went through, or with null to
 * run setup now. */
export type EspSetup = { esp: EspConfig; result: EspSetupResult | null };

const STEPS: Record<StepName, { name: string; summary: string; done: string }> = {
  domain: {
    name: "Sending domain",
    summary: "Registers your From domain with Amazon SES.",
    done: "Your domain is registered in your SES account. It can send once its DNS records below are found.",
  },
  bounceDomain: {
    name: "Bounce domain",
    summary: "Makes SPF line up with your own domain.",
    done: "Bounces go to a subdomain of your own domain. Until its DNS records are found, SES uses its own domain, so mail still goes out.",
  },
  bounceNotifications: {
    name: "Bounce notifications",
    summary: "Stops email to addresses that bounce or complain.",
    done: "SES reports bounces and complaints to SendLit through Amazon SNS, and SendLit suppresses those addresses.",
  },
};
const STEP_NAMES = Object.keys(STEPS) as StepName[];

const explain = (name: StepName, step: Step) =>
  step.code ? explainProblem(step) : STEPS[name].done;

const STATUS = {
  done: { badge: "success", label: "Done", icon: <Check className="size-4" /> },
  skipped: { badge: "warning", label: "Skipped", icon: <Minus className="size-4" /> },
  failed: { badge: "destructive", label: "Failed", icon: "!" },
} as const;

const ICON_CLASS = {
  done: "bg-[var(--success-soft)] text-[#1f6b35]",
  skipped: "bg-[var(--warning-soft)] text-[var(--warning)]",
  failed: "bg-[var(--destructive-soft)] text-destructive",
};

/** What a step that isn't done needs. */
export function explainProblem(step: Step): string {
  switch (step.code) {
    case "permission_missing":
      return step.permission
        ? `Your key isn't allowed to use ${step.permission}. Add it to the key's IAM policy, then try again.`
        : "Your key lacks a permission for this step. Compare its IAM policy with the guide, then run setup again.";
    case "key_invalid":
      return "Amazon SES no longer accepts this key. Replace it from the ESP's edit dialog.";
    case "provider_limit":
      return "Your AWS account has reached a limit for this. Remove something you no longer use or ask AWS to raise it, then run setup again.";
    case "provider_unavailable":
      return "Couldn't reach AWS. Wait a minute, then run setup again.";
    case "domain_not_ready":
      return "This needs the sending domain. Fix that step first, then run setup again.";
    case "configured_manually":
      return "You already set up bounce notifications by hand, so SendLit left them alone.";
    case "public_url_required":
      return "AWS can only report bounces to a public HTTPS address, and this SendLit doesn't have one.";
    case "dns_zone_not_found":
      return "This key's AWS account doesn't hold your domain's DNS zone. Add the records below by hand.";
    case "dns_records_incomplete":
      return "SendLit couldn't add every record, because some names already have one. If SendLit added them a moment ago, just wait. Otherwise compare them with the values below in Route 53.";
    case "setup_failed":
      return "AWS refused this step. Run setup again; if it keeps failing, set this part up by hand.";
    default:
      return "This step didn't finish. Run setup again.";
  }
}

/** Nothing left for the user to do about this step. */
const settled = (step: Step) =>
  step.status === "done" || step.code === "configured_manually";

export const recordsToAdd = (result: EspSetupResult) =>
  result.domainAuthentication.records.filter((record) => !record.present).length;

function sectionsToOpen(result: EspSetupResult): Record<Section, boolean> {
  return {
    domain: !settled(result.domain),
    bounceDomain: !settled(result.bounceDomain),
    bounceNotifications: !settled(result.bounceNotifications),
    dns: recordsToAdd(result) > 0,
  };
}

function SetupStep({
  name,
  step,
  open,
  onOpenChange,
}: {
  name: StepName;
  step: Step;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const status = STATUS[step.status];
  return (
    <DialogSection
      open={open}
      onOpenChange={onOpenChange}
      icon={status.icon}
      iconClassName={ICON_CLASS[step.status]}
      name={STEPS[name].name}
      summary={STEPS[name].summary}
      badge={<Badge variant={status.badge}>{status.label}</Badge>}
    >
      <p className="text-sm">{explain(name, step)}</p>
    </DialogSection>
  );
}

/** Only the steps that still need the user, each with what to do. */
export function UnsettledSteps({ result }: { result: EspSetupResult }) {
  return STEP_NAMES.filter((name) => !settled(result[name])).map((name) => (
    <SetupStep key={name} name={name} step={result[name]} open />
  ));
}

/** What SendLit set up at the provider, step by step, and the DNS records
 * only the user can add. */
export function EspSetupDialog({
  setup,
  organizationId,
  onOpenChange,
}: {
  /** `null` closes the dialog. */
  setup: EspSetup | null;
  /** Set for an organization's shared ESP. */
  organizationId?: string;
  onOpenChange: (open: boolean) => void;
}) {
  const [result, setResult] = useState<EspSetupResult | null>(null);
  const [open, setOpen] = useState<Partial<Record<Section, boolean>>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Changes with each ESP, so a late answer isn't shown for another one. */
  const session = useRef(0);

  function show(next: EspSetupResult) {
    setResult(next);
    setOpen(sectionsToOpen(next));
  }

  async function run(espId: string) {
    const started = session.current;
    const current = () => session.current === started;
    setRunning(true);
    setError(null);
    try {
      const next = await (organizationId
        ? runOrganizationEspSetup(organizationId, espId)
        : runEspSetup(espId));
      if (current()) show(next);
    } catch (err) {
      if (!current()) return;
      setError(
        err instanceof ApiError
          ? presentDeliverySourceError(err.message)
          : "Failed to run setup",
      );
    } finally {
      if (current()) setRunning(false);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: start over only when another setup is opened
  useEffect(() => {
    session.current += 1;
    setRunning(false);
    setResult(null);
    setError(null);
    if (setup?.result) show(setup.result);
    else if (setup) void run(setup.esp.espId);
  }, [setup]);

  const missing = result ? recordsToAdd(result) : 0;
  const finished = result
    ? STEP_NAMES.filter((name) => settled(result[name])).length +
      (missing === 0 ? 1 : 0)
    : 0;
  const section = (name: Section) => ({
    open: open[name] ?? false,
    onOpenChange: (value: boolean) =>
      setOpen((current) => ({ ...current, [name]: value })),
  });

  return (
    <Dialog open={setup !== null} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col p-0 sm:max-w-3xl">
        <DialogHeader className="gap-2 border-b px-6 pt-6 pb-5">
          <DialogTitle>Set up {setup?.esp.name}</DialogTitle>
          <DialogDescription>
            SendLit set up what it could in your Amazon SES account. Add the DNS records
            yourself, then send a test email and activate this ESP.
          </DialogDescription>
          {result && (
            <p className="pt-1 text-sm">
              <span className="font-medium">{finished} of 4 done</span>
              {missing > 0 && (
                <span className="text-muted-foreground">
                  {" "}
                  · {missing} DNS record{missing === 1 ? "" : "s"} to add
                </span>
              )}
            </p>
          )}
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-5">
          {error && <Banner>{error}</Banner>}
          {!result && !error && <Loading />}
          {result &&
            STEP_NAMES.map((name) => (
              <SetupStep
                key={name}
                name={name}
                step={result[name]}
                {...section(name)}
              />
            ))}
          {result && (
            <DialogSection
              {...section("dns")}
              icon={missing ? "!" : <Check className="size-4" />}
              iconClassName={missing ? ICON_CLASS.skipped : ICON_CLASS.done}
              name="DNS records"
              summary="Prove to inboxes that you own the domain."
              badge={
                <Badge variant={missing ? "warning" : "success"}>
                  {missing
                    ? `${missing} record${missing === 1 ? "" : "s"} to add`
                    : "Found"}
                </Badge>
              }
            >
              <p className="text-sm">
                {missing
                  ? `Add these records at the DNS provider of ${result.domainAuthentication.domain}.`
                  : `All records of ${result.domainAuthentication.domain} are in place.`}
              </p>
              <DnsRecordsTable
                records={result.domainAuthentication.records}
                domain={result.domainAuthentication.domain}
                hostDetail={(record) => record.purpose}
                missingValue={
                  <span className="text-muted-foreground">
                    Shown once the sending domain is set up
                  </span>
                }
              />
            </DialogSection>
          )}
          <p className="text-xs text-muted-foreground">
            Prefer to do a step by hand?{" "}
            <a
              href={CONNECT_DOCS_URL}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              See the guide
            </a>
            .
          </p>
        </div>

        <DialogFooter className="mt-0 flex-wrap justify-between gap-3 border-t px-6 py-4">
          <p className="text-sm text-muted-foreground">
            DNS changes can take a few hours to show up.
          </p>
          <div className="flex gap-2.5">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button
              disabled={!setup || running}
              onClick={() => setup && void run(setup.esp.espId)}
            >
              <RefreshCw className={cn("size-4", running && "animate-spin")} />
              {running ? "Running…" : "Run setup again"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
