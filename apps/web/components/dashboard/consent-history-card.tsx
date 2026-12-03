"use client";

import type { ConsentEvent } from "@sendlit/api-contract";
import { ChevronDown, History, MailCheck, MailX, ShieldOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Loading } from "@/components/dashboard/loading";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/codelit/badge";
import { Button } from "@/components/ui/codelit/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { getContactConsent } from "@/lib/api";

const ACTIONS: Record<
  ConsentEvent["action"],
  {
    label: string;
    variant: "success" | "destructive" | "warning";
    icon: typeof MailCheck;
  }
> = {
  opt_in: { label: "Opted in", variant: "success", icon: MailCheck },
  opt_out: { label: "Opted out", variant: "destructive", icon: MailX },
  suppressed: { label: "Suppressed", variant: "warning", icon: ShieldOff },
};

const CHANNELS: Record<ConsentEvent["channel"], string> = {
  form: "Signup form",
  import: "Import",
  api: "API",
  mcp: "MCP",
  dashboard: "Dashboard",
  unsubscribe_link: "Unsubscribe link",
  list_unsubscribe: "One-click unsubscribe",
  suppression: "Suppression",
  pre_tracking: "Recorded before consent tracking",
};

const ACTORS: Record<ConsentEvent["actorType"], string> = {
  contact: "The contact",
  member: "A team member",
  api_key: "An app (API key)",
  system: "SendLit",
};

const when = (iso: string) => new Date(iso).toLocaleString();

function Detail({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? "break-all font-mono" : "break-words"}>{value}</dd>
    </div>
  );
}

function ConsentEventItem({ event }: { event: ConsentEvent }) {
  const action = ACTIONS[event.action];
  const Icon = event.channel === "pre_tracking" ? History : action.icon;
  const details: { label: string; value: string; mono?: boolean }[] = [];
  if (event.consentedAt) {
    details.push({
      label: "Claimed time",
      value: `${when(event.consentedAt)} (${event.channel === "import" ? "from the imported file" : "as the caller stated"})`,
    });
  }
  details.push({ label: "Recorded", value: when(event.recordedAt) });
  if (event.source) details.push({ label: "Source", value: event.source, mono: true });
  details.push({
    label: "Made by",
    value:
      ACTORS[event.actorType] +
      (event.externalActorId ? ` (${event.externalActorId})` : ""),
  });
  if (event.apiKeyId)
    details.push({ label: "API key", value: event.apiKeyId, mono: true });
  if (event.formId) details.push({ label: "Form", value: event.formId, mono: true });
  if (event.doubleOptIn !== null) {
    details.push({
      label: "Double opt-in",
      value: event.doubleOptIn ? "Confirmed by email" : "No (single opt-in)",
    });
  }
  if (event.importId)
    details.push({ label: "Import", value: event.importId, mono: true });
  if (event.importConfirmed) {
    details.push({
      label: "Importer confirmed",
      value: "These people agreed to receive marketing email",
    });
  }
  if (event.ipAddress)
    details.push({ label: "IP address", value: event.ipAddress, mono: true });
  if (event.userAgent) details.push({ label: "Browser", value: event.userAgent });

  return (
    <li className="rounded-lg border p-3 text-sm">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full flex-wrap items-center gap-2 text-left">
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <Badge
            variant={event.channel === "pre_tracking" ? "neutral" : action.variant}
          >
            {action.label}
          </Badge>
          <span className="font-medium">{CHANNELS[event.channel]}</span>
          <span className="text-xs text-muted-foreground">
            {when(event.consentedAt ?? event.recordedAt)}
          </span>
          <ChevronDown className="ml-auto size-4 transition-transform group-data-[state=closed]:-rotate-90" />
        </CollapsibleTrigger>
        {event.wording && (
          <blockquote className="mt-2 border-l-2 pl-3 text-muted-foreground">
            “{event.wording}”
          </blockquote>
        )}
        {event.channel === "pre_tracking" && (
          <p className="mt-2 text-xs text-muted-foreground">
            This contact was already{" "}
            {event.action === "opt_in" ? "subscribed" : "unsubscribed"} when SendLit
            started keeping consent records. How and when they opted in wasn't recorded.
          </p>
        )}
        <CollapsibleContent>
          <dl className="mt-3 space-y-1.5 text-xs">
            {details.map((detail) => (
              <Detail key={detail.label} {...detail} />
            ))}
          </dl>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/**
 * The contact's consent history, newest first: proof of how and when they
 * opted in or out. Loads on its own so a failure here doesn't block the
 * rest of the contact page.
 */
export function ConsentHistoryCard({
  contactId,
  refreshKey,
}: {
  contactId: string;
  /** Changes when the page saved a subscription change, to reload. */
  refreshKey?: unknown;
}) {
  const [events, setEvents] = useState<ConsentEvent[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setEvents(await getContactConsent(contactId));
    } catch {
      setFailed(true);
    }
  }, [contactId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey reloads on purpose
  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Consent history</CardTitle>
      </CardHeader>
      <CardContent>
        {failed ? (
          <div className="flex items-center justify-between gap-3 text-sm">
            <p className="text-muted-foreground">
              Couldn't load this contact's consent history.
            </p>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        ) : !events ? (
          <Loading />
        ) : events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No consent records yet.</p>
        ) : (
          <ul className="space-y-2">
            {events.map((event) => (
              <ConsentEventItem key={event.consentEventId} event={event} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
