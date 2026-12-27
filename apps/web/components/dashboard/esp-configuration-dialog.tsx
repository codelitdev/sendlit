"use client";

import {
  defaultMaxSendRates,
  warmupDailyLimit,
  warmupDays,
} from "@sendlit/api-contract";
import { KeyRound, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Banner } from "@/components/dashboard/banner";
import { EspKeyDialog } from "@/components/dashboard/esp-key-dialog";
import {
  connectsWithKey,
  EspKeyFields,
  type EspKeyForm,
  emptyEspKeyForm,
  parseEspKeyForm,
} from "@/components/dashboard/esp-key-fields";
import { type EspSetup, EspSetupDialog } from "@/components/dashboard/esp-setup-dialog";
import { FeedbackRequirementNotice } from "@/components/dashboard/feedback-requirement-notice";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { Switch } from "@/components/ui/codelit/switch";
import {
  connectEsp,
  connectOrganizationEsp,
  type EspConfig,
  type EspConnectionInput,
  type EspProvider,
  type FeedbackRequirement,
} from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import { presentDeliverySourceError } from "@/lib/delivery-source";
import { ESP_PROVIDERS, espProviderLabel } from "@/lib/esp-providers";
import { portForTls, tlsPortMismatch } from "@/lib/smtp";

type FormState = {
  name: string;
  provider: EspProvider;
  host: string;
  port: string;
  secure: boolean;
  username: string;
  password: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  maxSendRate: string;
  dailySendLimit: string;
  warmupEnabled: boolean;
  warmupTarget: string;
};

const emptyForm: FormState = {
  name: "",
  provider: "smtp",
  host: "",
  port: "587",
  secure: false,
  username: "",
  password: "",
  fromName: "",
  fromEmail: "",
  replyTo: "",
  maxSendRate: "",
  dailySendLimit: "",
  warmupEnabled: false,
  warmupTarget: "10000",
};

function formFor(esp: EspConfig | null): FormState {
  if (!esp) return emptyForm;
  return {
    name: esp.name,
    provider: esp.provider,
    host: esp.host,
    port: String(esp.port),
    secure: esp.secure,
    username: esp.username ?? "",
    password: "",
    fromName: esp.fromName ?? "",
    fromEmail: esp.fromEmail ?? "",
    replyTo: esp.replyTo ?? "",
    maxSendRate: esp.maxSendRate ? String(esp.maxSendRate) : "",
    dailySendLimit: esp.dailySendLimit ? String(esp.dailySendLimit) : "",
    warmupEnabled: Boolean(esp.warmup),
    warmupTarget: String(esp.warmup?.targetDailyVolume ?? 10_000),
  };
}

const domainOf = (email: string | null) => email?.trim().split("@")[1] || null;

/** Creates and edits an ESP. Providers SendLit can set up itself ask for an
 * API key instead of SMTP settings, with SMTP as the way out. */
export function EspConfigurationDialog({
  open,
  esp,
  organizationId,
  onOpenChange,
  onSubmit,
  onChanged,
  createTitle = "New ESP",
  editTitle,
  createLabel = "Create ESP",
  saveLabel = "Save ESP",
  namePlaceholder = "e.g. Marketing SMTP",
  feedbackRequirement,
}: {
  open: boolean;
  esp: EspConfig | null;
  /** Set for an organization's shared ESP. */
  organizationId?: string;
  onOpenChange: (open: boolean) => void;
  /** Saves SMTP settings, or the other settings of a key-connected ESP. */
  onSubmit: (input: EspConnectionInput & { name: string }) => Promise<void>;
  /** An ESP was connected, or its key replaced. */
  onChanged: () => void | Promise<void>;
  createTitle?: string;
  editTitle?: (esp: EspConfig) => string;
  createLabel?: string;
  saveLabel?: string;
  namePlaceholder?: string;
  /** Explains, while creating an ESP, when it will need delivery feedback. */
  feedbackRequirement?: FeedbackRequirement | null;
}) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const providerDefaultRate = defaultMaxSendRates[form.provider];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyForm, setKeyForm] = useState<EspKeyForm>(emptyEspKeyForm);
  const [useSmtp, setUseSmtp] = useState(false);
  const [keyEsp, setKeyEsp] = useState<EspConfig | null>(null);
  const [setup, setSetup] = useState<EspSetup | null>(null);

  // Creating with a key, editing an ESP that has one, or moving it to SMTP.
  const connecting = !esp && !useSmtp && connectsWithKey(form.provider);
  const managed = esp?.connectionType === "api_key" && !useSmtp;
  const leavingKey = esp?.connectionType === "api_key" && useSmtp;
  const showSmtp = !connecting && !managed;

  useEffect(() => {
    if (!open) return;
    setForm(formFor(esp));
    setKeyForm(emptyEspKeyForm);
    setUseSmtp(false);
    setError(null);
  }, [open, esp]);

  // The API keeps a saved password only for the server it was entered for.
  const passwordNeeded = Boolean(
    esp?.hasPassword &&
      (leavingKey ||
        form.host.trim() !== esp.host ||
        Number(form.port) !== esp.port ||
        form.secure !== esp.secure),
  );

  async function connect() {
    const fromEmail = form.fromEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) {
      setError("Enter a valid sender email address.");
      return;
    }
    const parsed = parseEspKeyForm(keyForm);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    const fromName = form.fromName.trim();
    const input = {
      name: form.name.trim(),
      ...(fromName ? { fromName } : {}),
      fromEmail,
      credentials: parsed.credentials,
    };
    setSaving(true);
    setError(null);
    try {
      const { esp: connected, setup: result } = await (organizationId
        ? connectOrganizationEsp(organizationId, input)
        : connectEsp(input));
      onOpenChange(false);
      setSetup({ esp: connected, result });
      await onChanged();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? presentDeliverySourceError(err.message)
          : "Failed to connect the ESP",
      );
    } finally {
      setSaving(false);
    }
  }

  async function submit() {
    const port = Number(form.port);
    const fromEmail = form.fromEmail.trim();
    if (
      !form.name.trim() ||
      !form.host.trim() ||
      !fromEmail ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) {
      setError("Enter a valid sender email address.");
      return;
    }
    const maxSendRate = form.maxSendRate.trim() ? Number(form.maxSendRate) : null;
    if (maxSendRate !== null && !(maxSendRate > 0 && maxSendRate <= 10_000)) {
      setError("Enter a send rate between 0 and 10,000 emails per second.");
      return;
    }
    const dailySendLimit = form.dailySendLimit.trim()
      ? Number(form.dailySendLimit)
      : null;
    if (
      dailySendLimit !== null &&
      !(Number.isInteger(dailySendLimit) && dailySendLimit > 0)
    ) {
      setError("Enter a whole number of emails per day.");
      return;
    }
    const warmupTarget = Number(form.warmupTarget);
    if (
      form.warmupEnabled &&
      !(Number.isInteger(warmupTarget) && warmupTarget >= 100)
    ) {
      setError("Enter a warm-up target of at least 100 emails per day.");
      return;
    }
    const replyTo = form.replyTo.trim();
    if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) {
      setError("Enter a valid reply-to email address.");
      return;
    }

    if (leavingKey && !(form.username.trim() && form.password)) {
      setError(presentDeliverySourceError("esp_managed_by_key"));
      return;
    }
    if (passwordNeeded && !form.password) {
      setError(presentDeliverySourceError("esp_password_required"));
      // Save sits below the fold from the error, so go to the field to fix.
      document.getElementById("esp-password")?.focus();
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        name: form.name.trim(),
        provider: form.provider,
        host: form.host.trim(),
        port,
        secure: form.secure,
        username: form.username.trim() || undefined,
        ...(form.password ? { password: form.password } : {}),
        fromName: form.fromName.trim() || undefined,
        fromEmail,
        // "" clears a previously saved reply-to on edit.
        ...(replyTo || esp?.replyTo ? { replyTo } : {}),
        maxSendRate,
        dailySendLimit,
        // Only send a change, so saving other fields keeps the ramp's day.
        ...(form.warmupEnabled
          ? warmupTarget !== esp?.warmup?.targetDailyVolume && {
              warmupTargetDailyVolume: warmupTarget,
            }
          : esp?.warmup && { warmupTargetDailyVolume: null }),
      });
      onOpenChange(false);
      // Another From domain has to be registered with the provider too.
      if (managed && esp && domainOf(fromEmail) !== domainOf(esp.fromEmail)) {
        setSetup({ esp, result: null });
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? presentDeliverySourceError(err.message)
          : "Failed to save ESP",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90vh] flex-col p-0 sm:max-w-2xl">
          <DialogHeader className="gap-2 border-b px-6 pt-6 pb-5">
            <DialogTitle>
              {esp ? (editTitle?.(esp) ?? `Edit ${esp.name}`) : createTitle}
            </DialogTitle>
            <DialogDescription>
              {connecting
                ? "SendLit sends through your own Amazon SES account. Give it an access key and it sets up your domain and bounce notifications for you."
                : "SendLit sends through your own email provider account."}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
            {!esp && !connecting && (
              <FeedbackRequirementNotice requirement={feedbackRequirement} newEsp />
            )}
            {error && <Banner>{error}</Banner>}
            {managed && esp && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-3">
                <p className="text-sm">
                  Connected to {espProviderLabel(esp.provider)} with an API key (
                  <span className="font-mono">{esp.username}</span>).
                </p>
                {esp.status !== "retired" && (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onOpenChange(false);
                        setSetup({ esp, result: null });
                      }}
                    >
                      <RefreshCw className="size-4" />
                      Run setup again
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onOpenChange(false);
                        setKeyEsp(esp);
                      }}
                    >
                      <KeyRound className="size-4" />
                      Replace key
                    </Button>
                  </div>
                )}
              </div>
            )}
            {esp?.connectionType === "smtp" &&
              connectsWithKey(esp.provider) &&
              esp.status !== "retired" && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-3">
                  <p className="text-sm">
                    With an API key, SendLit sets up your domain and bounce
                    notifications.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onOpenChange(false);
                      setKeyEsp(esp);
                    }}
                  >
                    <KeyRound className="size-4" />
                    Connect with a key
                  </Button>
                </div>
              )}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="esp-name">Name</Label>
                <Input
                  id="esp-name"
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  placeholder={namePlaceholder}
                />
              </div>
              {!managed && (
                <div className="space-y-1.5">
                  <Label>Provider</Label>
                  <Select
                    value={form.provider}
                    onValueChange={(provider) =>
                      setForm({
                        ...form,
                        provider: provider as EspProvider,
                      })
                    }
                  >
                    <SelectTrigger className="w-full" aria-label="Provider">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ESP_PROVIDERS.map((provider) => (
                        <SelectItem key={provider.value} value={provider.value}>
                          {provider.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {showSmtp && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="esp-host">SMTP host</Label>
                    <Input
                      id="esp-host"
                      value={form.host}
                      onChange={(event) =>
                        setForm({ ...form, host: event.target.value })
                      }
                      placeholder="smtp.example.com"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="esp-port">Port</Label>
                    <Input
                      id="esp-port"
                      inputMode="numeric"
                      value={form.port}
                      onChange={(event) =>
                        setForm({ ...form, port: event.target.value })
                      }
                      placeholder="587"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="esp-username">Username</Label>
                    <Input
                      id="esp-username"
                      value={form.username}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          username: event.target.value,
                        })
                      }
                      autoComplete="username"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="esp-password">
                      {esp && !passwordNeeded
                        ? "Password / API key (leave blank to keep)"
                        : "Password / API key"}
                    </Label>
                    <Input
                      id="esp-password"
                      type="password"
                      value={form.password}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          password: event.target.value,
                        })
                      }
                      placeholder={
                        passwordNeeded
                          ? "Enter it again for the new server"
                          : esp?.hasPassword
                            ? "•••••••• (saved — leave blank to keep)"
                            : undefined
                      }
                      autoComplete="new-password"
                    />
                    {passwordNeeded && (
                      <p className="text-xs text-muted-foreground">
                        Needed again because the host, port or TLS setting changed.
                      </p>
                    )}
                  </div>
                </>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="esp-from-name">From name</Label>
                <Input
                  id="esp-from-name"
                  value={form.fromName}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      fromName: event.target.value,
                    })
                  }
                  placeholder="Your name or company"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="esp-from-email">From email</Label>
                <Input
                  id="esp-from-email"
                  type="email"
                  value={form.fromEmail}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      fromEmail: event.target.value,
                    })
                  }
                  placeholder="you@yourdomain.com"
                />
              </div>
              {connecting && (
                <div className="col-span-full space-y-4">
                  <EspKeyFields
                    value={keyForm}
                    onChange={setKeyForm}
                    domain={domainOf(form.fromEmail)}
                    shared={Boolean(organizationId)}
                  />
                </div>
              )}
              {!connecting && (
                <>
                  <div className="col-span-full space-y-1.5">
                    <Label htmlFor="esp-reply-to">Reply-to email (optional)</Label>
                    <Input
                      id="esp-reply-to"
                      type="email"
                      value={form.replyTo}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          replyTo: event.target.value,
                        })
                      }
                      placeholder="support@yourdomain.com"
                    />
                    <p className="text-sm text-muted-foreground">
                      Replies go here instead of the from address.
                    </p>
                  </div>
                  <div className="col-span-full space-y-1.5">
                    <Label htmlFor="esp-max-send-rate">
                      Max send rate (emails per second)
                    </Label>
                    <Input
                      id="esp-max-send-rate"
                      type="number"
                      min="0"
                      step="any"
                      value={form.maxSendRate}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          maxSendRate: event.target.value,
                        })
                      }
                      placeholder={
                        providerDefaultRate
                          ? `Default: ${providerDefaultRate}`
                          : "No limit"
                      }
                    />
                    <p className="text-sm text-muted-foreground">
                      Sends through this ESP are spaced to stay under this rate. For
                      Amazon SES, use your account&apos;s maximum send rate.
                    </p>
                  </div>
                  <div className="col-span-full space-y-1.5">
                    <Label htmlFor="esp-daily-send-limit">
                      Daily send limit for warm-up (optional)
                    </Label>
                    <Input
                      id="esp-daily-send-limit"
                      type="number"
                      min="1"
                      step="1"
                      value={form.dailySendLimit}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          dailySendLimit: event.target.value,
                        })
                      }
                      placeholder="No limit"
                    />
                    <p className="text-sm text-muted-foreground">
                      Most broadcast and sequence emails sent per day (UTC). The rest
                      wait for the next day. Raise it as your new domain warms up.
                      Transactional email is never held back.
                    </p>
                  </div>
                  <div className="col-span-full space-y-3 rounded-md border p-3">
                    <div className="flex items-start gap-3">
                      <Switch
                        id="esp-warmup"
                        checked={form.warmupEnabled}
                        onCheckedChange={(warmupEnabled) =>
                          setForm({ ...form, warmupEnabled })
                        }
                      />
                      <div className="space-y-1">
                        <Label htmlFor="esp-warmup">Automatic warm-up</Label>
                        <p className="text-sm text-muted-foreground">
                          For a new domain or provider account: start at 50 broadcast
                          and sequence emails a day and grow each day, sending to your
                          most engaged contacts first. Everything else waits for the
                          next day.
                        </p>
                      </div>
                    </div>
                    {form.warmupEnabled && (
                      <div className="space-y-1.5">
                        <Label htmlFor="esp-warmup-target">
                          Grow to this many emails a day
                        </Label>
                        <Input
                          id="esp-warmup-target"
                          type="number"
                          min="100"
                          step="1"
                          value={form.warmupTarget}
                          onChange={(event) =>
                            setForm({ ...form, warmupTarget: event.target.value })
                          }
                        />
                        <WarmupPreview
                          target={Number(form.warmupTarget)}
                          current={
                            esp?.warmup &&
                            Number(form.warmupTarget) === esp.warmup.targetDailyVolume
                              ? esp.warmup
                              : null
                          }
                          restarts={!esp?.warmup}
                        />
                      </div>
                    )}
                  </div>
                </>
              )}
              {showSmtp && (
                <div className="col-span-full space-y-1.5">
                  <div className="flex items-center gap-3">
                    <Switch
                      id="esp-secure"
                      checked={form.secure}
                      onCheckedChange={(secure) =>
                        setForm({
                          ...form,
                          secure,
                          port: portForTls(form.port, secure),
                        })
                      }
                    />
                    <Label htmlFor="esp-secure">Use TLS (port 465)</Label>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Leave off for port 587; SendLit upgrades the connection with
                    STARTTLS.
                  </p>
                  {tlsPortMismatch(form.port, form.secure) && (
                    <p role="alert" className="text-sm text-[var(--warning)]">
                      {tlsPortMismatch(form.port, form.secure)}
                    </p>
                  )}
                </div>
              )}
            </div>
            {(connecting || managed) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setUseSmtp(true);
                  setError(null);
                }}
              >
                Use SMTP credentials instead
              </Button>
            )}
            {useSmtp && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setUseSmtp(false);
                  setError(null);
                }}
              >
                {leavingKey ? "Keep the API key" : "Use an API key instead"}
              </Button>
            )}
          </div>
          <DialogFooter className="mt-0 border-t px-6 py-4">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void (connecting ? connect() : submit())}
              disabled={
                saving ||
                !form.name.trim() ||
                !form.fromEmail.trim() ||
                (connecting
                  ? !keyForm.accessKeyId.trim() || !keyForm.secretAccessKey.trim()
                  : !form.host.trim())
              }
            >
              {connecting && <KeyRound className="size-4" />}
              {connecting
                ? saving
                  ? "Setting up…"
                  : "Connect and set up"
                : saving
                  ? "Saving…"
                  : esp
                    ? saveLabel
                    : createLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <EspKeyDialog
        esp={keyEsp}
        organizationId={organizationId}
        onOpenChange={(value) => {
          if (!value) setKeyEsp(null);
        }}
        onReplaced={({ esp: updated, setup: result }) => {
          setKeyEsp(null);
          setSetup({ esp: updated, result });
          void onChanged();
        }}
      />
      <EspSetupDialog
        setup={setup}
        organizationId={organizationId}
        onOpenChange={(value) => {
          if (!value) setSetup(null);
        }}
      />
    </>
  );
}

function WarmupPreview({
  target,
  current,
  restarts,
}: {
  target: number;
  current: NonNullable<EspConfig["warmup"]> | null;
  restarts: boolean;
}) {
  if (!Number.isInteger(target) || target < 100) return null;
  const days = warmupDays(target);
  const steps = [0, 1, 2, 3, 4, 5, 6]
    .filter((day) => day < days)
    .map((day) => warmupDailyLimit(day, target).toLocaleString());
  return (
    <p className="text-sm text-muted-foreground">
      {current
        ? current.complete
          ? `Warm-up finished: up to ${target.toLocaleString()} a day.`
          : `Day ${current.day} of ${current.totalDays}: up to ${current.todayLimit.toLocaleString()} today.`
        : `${restarts ? "Starts today" : "Keeps its progress"}; reaches ${target.toLocaleString()} a day on day ${days}.`}{" "}
      Daily limits: {steps.join(", ")}
      {days > steps.length ? ", …" : ""}.
    </p>
  );
}
