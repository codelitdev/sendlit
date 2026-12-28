"use client";

import { ArrowLeft, ArrowRight, Check, KeyRound, RefreshCw, Send } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Banner } from "@/components/dashboard/banner";
import { DnsRecordsTable } from "@/components/dashboard/dns-records-table";
import {
  CONNECT_DOCS_URL,
  connectsWithKey,
  type EspKeyForm,
  emptyEspKeyForm,
  GuideLink,
  parseEspKeyForm,
  SesKeyGuide,
  SesKeyInputs,
  SesPolicyGuide,
  SesRegionField,
  SesUserGuide,
} from "@/components/dashboard/esp-key-fields";
import {
  explainProblem,
  recordsToAdd,
  UnsettledSteps,
} from "@/components/dashboard/esp-setup-dialog";
import { FeedbackRequirementNotice } from "@/components/dashboard/feedback-requirement-notice";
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
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { Switch } from "@/components/ui/codelit/switch";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  activateEsp,
  activateOrganizationEsp,
  connectEsp,
  connectOrganizationEsp,
  createEsp,
  createOrganizationEsp,
  type EspConfig,
  type EspProvider,
  type EspSetupResult,
  type FeedbackRequirement,
  hasRoute53Dns,
  runEspSetup,
  runOrganizationEspSetup,
  testEsp,
  testOrganizationEsp,
} from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import { presentDeliverySourceError } from "@/lib/delivery-source";
import { espProviderLabel } from "@/lib/esp-providers";
import { sendingDomainOf } from "@/lib/sending-domain";
import { portForTls, tlsPortMismatch } from "@/lib/smtp";
import { cn } from "@/lib/utils";

type Screen =
  | "provider"
  | "sender"
  | "region"
  | "permission"
  | "user"
  | "key"
  | "smtp"
  | "dns"
  | "test";

/** Shown as one step at the top. */
const AWS_SCREENS: Screen[] = ["region", "permission", "user", "key"];

/** The steps at the top. */
const KEY_STEPS: Array<{ label: string; screens: Screen[] }> = [
  { label: "Provider", screens: ["provider"] },
  { label: "Sender", screens: ["sender"] },
  { label: "AWS access", screens: AWS_SCREENS },
  { label: "DNS records", screens: ["dns"] },
  { label: "Test", screens: ["test"] },
];
const SMTP_STEPS: typeof KEY_STEPS = [
  { label: "Provider", screens: ["provider"] },
  { label: "Sender", screens: ["sender"] },
  { label: "Mail server", screens: ["smtp"] },
  { label: "Test", screens: ["test"] },
];

const TITLES: Record<Screen, { title: string; intro: string }> = {
  provider: {
    title: "Which email provider do you use?",
    intro: "SendLit sends your email through your own account with one of these.",
  },
  sender: {
    title: "Who is the email from?",
    intro: "Your contacts see this name and address in their inbox.",
  },
  region: {
    title: "Where is your Amazon SES?",
    intro: "AWS runs in many places, and your SES settings live in just one of them.",
  },
  permission: {
    title: "Choose what SendLit may do",
    intro:
      "AWS calls this a policy. You'll create one that allows only what SendLit needs.",
  },
  user: {
    title: "Create a user for SendLit",
    intro:
      "This gives SendLit its own login to your AWS account, limited to the policy you just made.",
  },
  key: {
    title: "Paste the user's access key",
    intro:
      "SendLit checks the key, then sets up your domain and bounce handling. It takes a few seconds.",
  },
  smtp: {
    title: "Connect to your mail server",
    intro: "Your provider lists these under SMTP settings or SMTP credentials.",
  },
  dns: {
    title: "Add these DNS records",
    intro: "They prove to Gmail, Outlook and others that the email really is from you.",
  },
  test: {
    title: "Send yourself a test email",
    intro: "It goes to the address you sign in with.",
  },
};

const PROVIDERS: Array<{ value: EspProvider; label: string; hint: string }> = [
  {
    value: "ses",
    label: "Amazon SES",
    hint: "SendLit sets up your domain and bounces",
  },
  { value: "resend", label: "Resend", hint: "Paste an API key" },
  { value: "sendgrid", label: "SendGrid", hint: "Paste an API key" },
  { value: "postmark", label: "Postmark", hint: "Paste a server token" },
  { value: "mailgun", label: "Mailgun", hint: "Paste SMTP credentials" },
  { value: "smtp", label: "Something else", hint: "Any server that supports SMTP" },
];

type SmtpForm = {
  host: string;
  port: string;
  secure: boolean;
  username: string;
  password: string;
};
const emptySmtp: SmtpForm = {
  host: "",
  port: "587",
  secure: false,
  username: "",
  password: "",
};

/** What is the same for every customer of a provider, and what to paste. */
const SMTP_PRESETS: Partial<
  Record<EspProvider, { host: string; username?: string; help: string }>
> = {
  resend: {
    host: "smtp.resend.com",
    username: "resend",
    help: "Only the password is missing: paste a Resend API key.",
  },
  sendgrid: {
    host: "smtp.sendgrid.net",
    username: "apikey",
    help: "Only the password is missing: paste a SendGrid API key. The username really is the word “apikey”.",
  },
  postmark: {
    host: "smtp.postmarkapp.com",
    help: "Paste your Postmark server API token as both the username and the password. For broadcasts and sequences, change the host to smtp-broadcasts.postmarkapp.com.",
  },
  mailgun: {
    host: "smtp.mailgun.org",
    help: "Copy the SMTP credentials of your Mailgun domain. If your account is in the EU, copy the host from Mailgun too.",
  },
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** How long to wait for a DNS answer that only makes setup more convenient. */
const DNS_HOST_TIMEOUT_MS = 5_000;

const canAddDnsRecords = (domain: string) =>
  Promise.race([
    hasRoute53Dns(domain).catch(() => false),
    new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), DNS_HOST_TIMEOUT_MS),
    ),
  ]);

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? presentDeliverySourceError(err.message) : fallback;
}

/** Walks a new user from picking a provider to a working ESP, one question at a
 * time. Leaving after the key is saved is fine: opening it again with `esp`
 * carries on from the DNS records. */
export function EspWizard({
  open,
  esp: resumed = null,
  organizationId,
  feedbackRequirement,
  onOpenChange,
  onChanged,
}: {
  open: boolean;
  /** A key-connected draft to finish. */
  esp?: EspConfig | null;
  /** Set for an organization's shared ESP. */
  organizationId?: string;
  feedbackRequirement?: FeedbackRequirement | null;
  onOpenChange: (open: boolean) => void;
  /** The ESP was created, tested or activated. */
  onChanged: () => void | Promise<void>;
}) {
  const [screen, setScreen] = useState<Screen>("provider");
  const [provider, setProvider] = useState<EspProvider | null>(null);
  const [useSmtp, setUseSmtp] = useState(false);
  const [fromName, setFromName] = useState("");
  const [fromEmail, setFromEmail] = useState("");
  const [keyForm, setKeyForm] = useState<EspKeyForm>(emptyEspKeyForm);
  const [smtp, setSmtp] = useState<SmtpForm>(emptySmtp);
  const [esp, setEsp] = useState<EspConfig | null>(null);
  const [setup, setSetup] = useState<EspSetupResult | null>(null);
  /** The domain's DNS is in Route 53, so SendLit can offer to add the records. */
  const [onRoute53, setOnRoute53] = useState(false);
  const [addDns, setAddDns] = useState(true);
  const [dnsAdded, setDnsAdded] = useState(false);
  const [checkedAgain, setCheckedAgain] = useState(false);
  const [tested, setTested] = useState(false);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Changes each time the wizard opens or closes, so that an answer to an
   * earlier one isn't shown in it. */
  const session = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  const withKey = !useSmtp && (!provider || connectsWithKey(provider));
  const steps = withKey ? KEY_STEPS : SMTP_STEPS;
  const current = steps.findIndex((step) => step.screens.includes(screen));
  const domain = sendingDomainOf(fromEmail);
  const missing = setup ? recordsToAdd(setup) : 0;
  const dnsReady = setup !== null && setup.domain.status === "done" && missing === 0;

  function go(next: Screen) {
    setError(null);
    setScreen(next);
    // Screen readers announce the new step, and the body starts at its top.
    requestAnimationFrame(() => heading.current?.focus());
  }

  /** Runs one request with the shared busy and error states. `changes`: the
   * page behind the wizard has to reload, even if the wizard was closed. */
  async function attempt<T>(
    request: () => Promise<T>,
    show: (result: T) => void,
    fallback: string,
    { changes = false } = {},
  ) {
    const started = session.current;
    const current = () => session.current === started;
    setBusy(true);
    setError(null);
    try {
      const result = await request();
      if (current()) show(result);
      if (changes) await onChanged();
    } catch (err) {
      if (current()) setError(errorText(err, fallback));
    } finally {
      if (current()) setBusy(false);
    }
  }

  const checkSetup = (espId: string, { again = false, addDnsRecords = false } = {}) =>
    attempt(
      () =>
        organizationId
          ? runOrganizationEspSetup(organizationId, espId, { addDnsRecords })
          : runEspSetup(espId, { addDnsRecords }),
      (result) => {
        setSetup(result);
        if (addDnsRecords) setDnsAdded(result.dnsRecords.status === "done");
        if (again) setCheckedAgain(true);
      },
      "Couldn't check your setup. Try again.",
    );

  // biome-ignore lint/correctness/useExhaustiveDependencies: start over only when the wizard is opened
  useEffect(() => {
    session.current += 1;
    if (!open) return;
    setBusy(false);
    setScreen(resumed ? "dns" : "provider");
    setProvider(resumed?.provider ?? null);
    setUseSmtp(false);
    setFromName(resumed?.fromName ?? "");
    setFromEmail(resumed?.fromEmail ?? "");
    setKeyForm(emptyEspKeyForm);
    setSmtp(emptySmtp);
    setEsp(resumed);
    setSetup(null);
    setOnRoute53(false);
    setAddDns(true);
    setDnsAdded(false);
    setCheckedAgain(false);
    setTested(false);
    setActive(false);
    setError(null);
    if (resumed) void checkSetup(resumed.espId);
  }, [open]);

  function chooseProvider(value: EspProvider) {
    setProvider(value);
    setUseSmtp(false);
    const preset = SMTP_PRESETS[value];
    setSmtp({
      ...emptySmtp,
      host: preset?.host ?? "",
      username: preset?.username ?? "",
    });
  }

  /** The user renames it later if they like; one less thing to decide now. */
  const sender = () => ({
    name: `${provider === "smtp" ? "SMTP" : espProviderLabel(provider ?? "ses")} (${domain})`.slice(
      0,
      100,
    ),
    ...(fromName.trim() ? { fromName: fromName.trim() } : {}),
    fromEmail: fromEmail.trim(),
  });

  function connectKey() {
    const parsed = parseEspKeyForm(keyForm);
    if ("error" in parsed) return setError(parsed.error);
    const addDnsRecords = onRoute53 && addDns;
    const input = { ...sender(), credentials: parsed.credentials, addDnsRecords };
    void attempt(
      () =>
        organizationId
          ? connectOrganizationEsp(organizationId, input)
          : connectEsp(input),
      (connected) => {
        setEsp(connected.esp);
        setSetup(connected.setup);
        setDnsAdded(addDnsRecords && connected.setup.dnsRecords.status === "done");
        setKeyForm(emptyEspKeyForm);
        go("dns");
      },
      "Failed to connect Amazon SES",
      { changes: true },
    );
  }

  function createSmtp() {
    const port = Number(smtp.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return setError("Enter a port between 1 and 65535.");
    }
    const input = {
      ...sender(),
      provider: provider ?? ("smtp" as const),
      host: smtp.host.trim(),
      port,
      secure: smtp.secure,
      ...(smtp.username.trim() ? { username: smtp.username.trim() } : {}),
      ...(smtp.password ? { password: smtp.password } : {}),
    };
    void attempt(
      () =>
        organizationId
          ? createOrganizationEsp(organizationId, input)
          : createEsp(input),
      (created) => {
        setEsp(created);
        setSmtp(emptySmtp);
        go("test");
      },
      "Failed to save the mail server",
      { changes: true },
    );
  }

  function sendTest(espId: string) {
    void attempt(
      () =>
        organizationId ? testOrganizationEsp(organizationId, espId) : testEsp(espId),
      (result) => {
        if (result.success) setTested(true);
        else setError(result.error ?? "The test email wasn't sent.");
      },
      "The test email wasn't sent. Try again.",
      { changes: true },
    );
  }

  function activate(espId: string) {
    void attempt(
      () =>
        organizationId
          ? activateOrganizationEsp(organizationId, espId)
          : activateEsp(espId),
      () => setActive(true),
      "Failed to turn on this ESP",
      { changes: true },
    );
  }

  const back: Partial<Record<Screen, Screen>> = {
    sender: "provider",
    region: "sender",
    permission: "region",
    user: "permission",
    key: "user",
    smtp: "sender",
    ...(withKey ? { test: "dns" as const } : {}),
  };

  /** The one thing to do on this screen. */
  function primary(): {
    label: string;
    icon?: ReactNode;
    disabled?: boolean;
    run: () => void;
  } {
    switch (screen) {
      case "provider":
        return { label: "Continue", disabled: !provider, run: () => go("sender") };
      case "sender":
        return {
          label: "Continue",
          disabled: !fromEmail.trim(),
          run: () =>
            EMAIL.test(fromEmail.trim())
              ? go(withKey ? "region" : "smtp")
              : setError("Enter a full email address, like you@yourdomain.com."),
        };
      case "region":
        return {
          label: busy ? "Checking…" : "Continue",
          disabled: !keyForm.region,
          // Settled before the policy is shown, which depends on it.
          run: () =>
            void attempt(
              async () => domain !== null && (await canAddDnsRecords(domain)),
              (route53) => {
                setOnRoute53(route53);
                go("permission");
              },
              "Something went wrong. Try again.",
            ),
        };
      case "permission":
        return { label: "I created the policy", run: () => go("user") };
      case "user":
        return { label: "I created the user", run: () => go("key") };
      case "key":
        return {
          label: busy ? "Setting up…" : "Connect and set up",
          icon: <KeyRound className="size-4" />,
          disabled: !keyForm.accessKeyId.trim() || !keyForm.secretAccessKey.trim(),
          run: connectKey,
        };
      case "smtp":
        return {
          label: busy ? "Saving…" : "Save and continue",
          disabled: !smtp.host.trim(),
          run: createSmtp,
        };
      case "dns":
        if (dnsReady) return { label: "Continue", run: () => go("test") };
        return {
          label: busy ? "Checking…" : "Check again",
          icon: <RefreshCw className={cn("size-4", busy && "animate-spin")} />,
          run: () => {
            if (esp) void checkSetup(esp.espId, { again: true });
          },
        };
      case "test":
        if (active) return { label: "Finish", run: () => onOpenChange(false) };
        if (tested) {
          return {
            label: busy ? "Turning on…" : "It arrived, start sending",
            icon: <Check className="size-4" />,
            run: () => esp && activate(esp.espId),
          };
        }
        return {
          label: busy ? "Sending…" : "Send test email",
          icon: <Send className="size-4" />,
          run: () => esp && sendTest(esp.espId),
        };
    }
  }

  const action = primary();
  const previous = active ? undefined : back[screen];
  const part = AWS_SCREENS.indexOf(screen) + 1;
  const { title, intro } = active
    ? {
        title: "You're ready to send",
        intro: organizationId
          ? "Assign this ESP to a team so that team can send with it."
          : "Your broadcasts, sequences and transactional email can use this ESP now.",
      }
    : screen === "dns" && dnsAdded
      ? { title: "Your DNS records", intro: TITLES.dns.intro }
      : TITLES[screen];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex max-h-[90vh] flex-col p-0",
          screen === "dns" ? "sm:max-w-3xl" : "sm:max-w-2xl",
        )}
        // A stray click shouldn't lose a key AWS shows only once.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="gap-3 border-b px-6 pt-6 pb-5">
          <DialogTitle>{resumed ? `Finish ${resumed.name}` : "New ESP"}</DialogTitle>
          <DialogDescription className="sr-only">
            Connect your email provider step by step.
          </DialogDescription>
          <Stepper
            labels={steps.map((step) => step.label)}
            current={active ? steps.length : current}
            skipped={setup && !dnsReady ? "DNS records" : undefined}
          />
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (!busy && !action.disabled) action.run();
          }}
        >
          <div
            key={active ? "active" : screen}
            className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-6"
          >
            <div className="space-y-1">
              {part > 0 && (
                <p className="text-xs font-medium text-muted-foreground">
                  Part {part} of {AWS_SCREENS.length}
                </p>
              )}
              <h3
                ref={heading}
                tabIndex={-1}
                className="text-lg font-semibold outline-none"
              >
                {title}
              </h3>
              <p className="text-sm text-muted-foreground">{intro}</p>
            </div>
            {error && <Banner>{error}</Banner>}

            {screen === "provider" && (
              <>
                <RadioGroup
                  value={provider ?? ""}
                  onValueChange={(value) => chooseProvider(value as EspProvider)}
                  aria-label="Email provider"
                  className="sm:grid-cols-2"
                >
                  {PROVIDERS.map((item) => (
                    <Label
                      key={item.value}
                      htmlFor={`esp-provider-${item.value}`}
                      className="flex cursor-pointer items-start gap-3 rounded-lg border bg-card p-4 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-[var(--primary-soft)]"
                    >
                      <RadioGroupItem
                        id={`esp-provider-${item.value}`}
                        value={item.value}
                        aria-label={item.label}
                        className="mt-0.5"
                      />
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          {item.label}
                          {connectsWithKey(item.value) && (
                            <Badge variant="success">Automatic setup</Badge>
                          )}
                        </span>
                        <span className="block text-sm font-normal text-muted-foreground">
                          {item.hint}
                        </span>
                      </span>
                    </Label>
                  ))}
                </RadioGroup>
                <p className="text-sm text-muted-foreground">
                  Don&apos;t have one yet? Create an account with any of them first,
                  then come back.{" "}
                  <GuideLink href={CONNECT_DOCS_URL}>Read the guide</GuideLink>
                </p>
              </>
            )}

            {screen === "sender" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="esp-from-name">From name</Label>
                  <Input
                    id="esp-from-name"
                    value={fromName}
                    onChange={(event) => setFromName(event.target.value)}
                    placeholder="Your name or company"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="esp-from-email">From email</Label>
                  <Input
                    id="esp-from-email"
                    type="text"
                    inputMode="email"
                    value={fromEmail}
                    onChange={(event) => setFromEmail(event.target.value)}
                    placeholder="you@yourdomain.com"
                    autoComplete="off"
                  />
                  <p className="text-xs text-muted-foreground">
                    Use a domain you own. Addresses at Gmail, Outlook or Yahoo
                    won&apos;t work.
                  </p>
                </div>
              </>
            )}

            {screen === "permission" && (
              <SesPolicyGuide
                domain={domain}
                region={keyForm.region}
                shared={Boolean(organizationId)}
                dnsRecords={onRoute53 && addDns}
                onDnsRecordsChange={onRoute53 ? setAddDns : undefined}
              />
            )}

            {screen === "region" && (
              <>
                <SesRegionField
                  value={keyForm.region}
                  onChange={(region) => setKeyForm({ ...keyForm, region })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="-ml-3 text-muted-foreground"
                  onClick={() => {
                    setUseSmtp(true);
                    go("smtp");
                  }}
                >
                  Already have SES SMTP credentials? Use those instead
                </Button>
              </>
            )}

            {screen === "user" && <SesUserGuide />}

            {screen === "key" && (
              <>
                <SesKeyGuide />
                <SesKeyInputs value={keyForm} onChange={setKeyForm} />
              </>
            )}

            {screen === "smtp" && (
              <SmtpFields
                value={smtp}
                onChange={setSmtp}
                help={provider ? SMTP_PRESETS[provider]?.help : undefined}
                hostPlaceholder={
                  provider === "ses"
                    ? "email-smtp.us-east-1.amazonaws.com"
                    : "smtp.example.com"
                }
              >
                <FeedbackRequirementNotice requirement={feedbackRequirement} newEsp />
              </SmtpFields>
            )}

            {screen === "dns" &&
              (setup ? (
                <DnsStep
                  setup={setup}
                  added={dnsAdded}
                  checkedAgain={checkedAgain && !busy}
                  busy={busy}
                  onAdd={() =>
                    esp && void checkSetup(esp.espId, { addDnsRecords: true })
                  }
                />
              ) : (
                !error && <Loading />
              ))}

            {screen === "test" && !active && (
              <TestStep
                tested={tested}
                sender={esp?.fromEmail ?? fromEmail}
                ses={provider === "ses"}
                dnsPending={setup !== null && !dnsReady}
              />
            )}
            {active && !withKey && (
              <p className="text-sm">
                To stay out of spam, authenticate your domain next
                {provider !== "smtp" && " and set up bounce reports"}.{" "}
                <GuideLink href={`${CONNECT_DOCS_URL}#smtp`}>See how</GuideLink>
              </p>
            )}
          </div>

          <DialogFooter className="mt-0 flex-wrap justify-between gap-3 border-t px-6 py-4 sm:justify-between">
            {previous ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (screen === "smtp") setUseSmtp(false);
                  go(previous);
                }}
              >
                <ArrowLeft className="size-4" />
                Back
              </Button>
            ) : (
              <span className="text-sm text-muted-foreground">
                {screen === "dns" &&
                  !dnsAdded &&
                  "New records can take a few hours to show up."}
              </span>
            )}
            <div className="flex gap-2.5">
              {esp && !active && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                >
                  Finish later
                </Button>
              )}
              {screen === "dns" && setup && !dnsReady && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => go("test")}
                >
                  Skip
                </Button>
              )}
              <Button type="submit" disabled={busy || action.disabled}>
                {action.icon}
                {action.label}
                {!action.icon && !active && <ArrowRight className="size-4" />}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Stepper({
  labels,
  current,
  skipped,
}: {
  labels: string[];
  current: number;
  /** A step that was passed without being done, so it gets no tick. */
  skipped?: string;
}) {
  return (
    <div>
      <ol className="flex gap-2">
        {labels.map((label, index) => (
          <li
            key={label}
            aria-current={index === current ? "step" : undefined}
            className="min-w-0 flex-1 space-y-1.5"
          >
            <span
              className={cn(
                "block h-1 rounded-full",
                index <= current ? "bg-primary" : "bg-muted",
              )}
            />
            <span
              className={cn(
                "hidden items-center gap-1 text-xs sm:flex",
                index === current ? "font-medium" : "text-muted-foreground",
              )}
            >
              {index < current && label !== skipped && (
                <Check className="size-3 text-primary" aria-label="Done" />
              )}
              {label}
            </span>
          </li>
        ))}
      </ol>
      {current < labels.length && (
        <p className="mt-1.5 text-xs text-muted-foreground sm:hidden">
          Step {current + 1} of {labels.length}: {labels[current]}
        </p>
      )}
    </div>
  );
}

function DnsStep({
  setup,
  added,
  checkedAgain,
  busy,
  onAdd,
}: {
  setup: EspSetupResult;
  /** SendLit added the records, so there is nothing to do but wait. */
  added: boolean;
  checkedAgain: boolean;
  busy: boolean;
  onAdd: () => void;
}) {
  const { domain, records } = setup.domainAuthentication;
  const missing = recordsToAdd(setup);
  const failed = setup.dnsRecords.status === "failed";
  const onRoute53 = setup.dnsRecords.code === "not_requested";
  return (
    <>
      <UnsettledSteps result={setup} />
      {missing === 0 && records.length > 0 && (
        <Banner variant="success">All records are in place.</Banner>
      )}
      {missing > 0 && added && (
        <Banner variant="success">
          SendLit added these records to Route 53. They usually show up within 15
          minutes, so you can close this and come back later.
        </Banner>
      )}
      {missing > 0 && !added && (failed || onRoute53) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
          <p className="min-w-0 flex-1 basis-64">
            {failed
              ? explainProblem(setup.dnsRecords)
              : "Your domain uses Amazon Route 53, so SendLit can add these for you if your key allows it."}{" "}
            <GuideLink href={`${CONNECT_DOCS_URL}#dns-records-in-route-53`}>
              What the key needs
            </GuideLink>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onAdd}
          >
            {failed ? "Try again" : "Add them for me"}
          </Button>
        </div>
      )}
      {missing > 0 && !added && checkedAgain && (
        <Banner variant="info">
          {missing} of {records.length} records not found yet. If you&apos;ve added
          them, that&apos;s normal: give it some time. You can close this and carry on
          later.
        </Banner>
      )}
      {missing > 0 && !added && (
        <ol className="list-decimal space-y-1.5 pl-5 text-sm">
          <li>
            Sign in where you manage <span className="font-mono">{domain}</span>
            {failed || onRoute53
              ? ": Amazon Route 53."
              : ", such as GoDaddy, Namecheap or Cloudflare."}
          </li>
          <li>Open its DNS settings.</li>
          <li>Add each record below. Copy the type, host and value exactly.</li>
        </ol>
      )}
      <DnsRecordsTable
        records={records}
        domain={domain}
        missingLabel={added ? "Waiting" : undefined}
      />
    </>
  );
}

function TestStep({
  tested,
  sender,
  ses,
  dnsPending,
}: {
  tested: boolean;
  sender: string;
  ses: boolean;
  dnsPending: boolean;
}) {
  if (tested) {
    return (
      <Banner variant="success">
        Sent from {sender}. Check your inbox, and your spam folder too.
      </Banner>
    );
  }
  return (
    <>
      {dnsPending && (
        <Banner variant="warning">
          Your DNS records aren&apos;t all in place yet, so this test will probably
          fail. You can finish later, once they are.
        </Banner>
      )}
      {ses && (
        <div className="space-y-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
          <p className="font-medium">New to Amazon SES?</p>
          <p>
            AWS starts every account in a trial mode that only emails addresses
            you&apos;ve verified. To email your contacts, open the{" "}
            <GuideLink href="https://console.aws.amazon.com/ses/home#/account">
              SES dashboard
            </GuideLink>{" "}
            and request production access.
          </p>
        </div>
      )}
    </>
  );
}

function SmtpFields({
  value,
  onChange,
  help,
  hostPlaceholder,
  children,
}: {
  value: SmtpForm;
  onChange: (value: SmtpForm) => void;
  help?: string;
  hostPlaceholder: string;
  children: ReactNode;
}) {
  const mismatch = tlsPortMismatch(value.port, value.secure);
  return (
    <>
      {children}
      {help && <p className="text-sm">{help}</p>}
      <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
        <div className="space-y-1.5">
          <Label htmlFor="esp-host">SMTP host</Label>
          <Input
            id="esp-host"
            value={value.host}
            onChange={(event) => onChange({ ...value, host: event.target.value })}
            placeholder={hostPlaceholder}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="esp-port">Port</Label>
          <Input
            id="esp-port"
            inputMode="numeric"
            value={value.port}
            onChange={(event) => onChange({ ...value, port: event.target.value })}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="esp-username">Username</Label>
        <Input
          id="esp-username"
          value={value.username}
          onChange={(event) => onChange({ ...value, username: event.target.value })}
          autoComplete="off"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="esp-password">Password or API key</Label>
        <Input
          id="esp-password"
          type="password"
          value={value.password}
          onChange={(event) => onChange({ ...value, password: event.target.value })}
          autoComplete="new-password"
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center gap-3">
          <Switch
            id="esp-secure"
            checked={value.secure}
            onCheckedChange={(secure) =>
              onChange({ ...value, secure, port: portForTls(value.port, secure) })
            }
          />
          <Label htmlFor="esp-secure">Use TLS (port 465)</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          Leave this off unless your provider tells you to use port 465.
        </p>
        {mismatch && (
          <p role="alert" className="text-sm text-[var(--warning)]">
            {mismatch}
          </p>
        )}
      </div>
    </>
  );
}
