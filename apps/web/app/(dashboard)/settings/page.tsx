"use client";

import {
  Archive,
  CheckCircle2,
  Copy,
  Mail,
  Pencil,
  Plus,
  Send,
  ShieldCheck,
  Star,
  Trash2,
  XCircle,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AiAssistantSettings } from "@/components/dashboard/ai-assistant-settings";
import { Banner } from "@/components/dashboard/banner";
import { useSetBreadcrumb } from "@/components/dashboard/breadcrumb-context";
import { DeleteConfirmationDialog } from "@/components/dashboard/delete-confirmation-dialog";
import { DomainAuthenticationDialog } from "@/components/dashboard/domain-authentication-dialog";
import { EspConfigurationDialog } from "@/components/dashboard/esp-configuration-dialog";
import { EspFeedbackDialog } from "@/components/dashboard/esp-feedback-dialog";
import { EspWizard } from "@/components/dashboard/esp-wizard";
import { FeedbackRequirementNotice } from "@/components/dashboard/feedback-requirement-notice";
import { Loading } from "@/components/dashboard/loading";
import { PageHeader } from "@/components/dashboard/page-header";
import { PostalAddressFields } from "@/components/dashboard/postal-address-fields";
import { ScrollablePage } from "@/components/dashboard/scrollable-page";
import { SendErrorMessage } from "@/components/dashboard/send-error-message";
import { TrackingDomainSettings } from "@/components/dashboard/tracking-domain-settings";
import { WebArchiveSettings } from "@/components/dashboard/web-archive-settings";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/codelit/button";
import { IconButton } from "@/components/ui/codelit/icon-button";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/codelit/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type ApiKey,
  activateEsp,
  createTeamKey,
  deleteEsp,
  deleteTeamKey,
  type EspConfig,
  type FeedbackRequirement,
  feedbackCapableProviders,
  type GeneralSettings,
  getFeedbackRequirement,
  getGeneralSettings,
  getTeamDeliverySettings,
  listEsps,
  listTeamKeys,
  retireEsp,
  setTeamEspAsDefault,
  testEsp,
  updateEsp,
  updateGeneralSettings,
} from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import { presentDeliverySourceError } from "@/lib/delivery-source";
import { espProviderLabel } from "@/lib/esp-providers";
import {
  EMPTY_POSTAL_ADDRESS_FORM,
  isPostalAddressFormEmpty,
  type PostalAddressForm,
  postalAddressFromForm,
  postalAddressToForm,
} from "@/lib/postal-address";
import { getTeamIdFromCookie } from "@/lib/tokens";

const SETTINGS_TABS = ["general", "esp", "api-keys", "ai", "web"] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number];

function isSettingsTab(value: string | null): value is SettingsTab {
  return SETTINGS_TABS.includes(value as SettingsTab);
}

export default function SettingsPage() {
  useSetBreadcrumb([{ label: "Settings" }]);
  const router = useRouter();
  const searchParams = useSearchParams();
  const selectedTab = isSettingsTab(searchParams.get("tab"))
    ? searchParams.get("tab")!
    : "general";
  const currentTeamId = getTeamIdFromCookie();
  const [generalSettings, setGeneralSettings] = useState<GeneralSettings | undefined>(
    undefined,
  );
  const [addressForm, setAddressForm] = useState<PostalAddressForm>(
    EMPTY_POSTAL_ADDRESS_FORM,
  );
  const [esps, setEsps] = useState<EspConfig[] | null>(null);
  const [defaultTeamEspId, setDefaultTeamEspId] = useState<string | null>(null);
  const [feedbackRequirement, setFeedbackRequirement] =
    useState<FeedbackRequirement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [generalSaved, setGeneralSaved] = useState(false);
  const [espFormOpen, setEspFormOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  /** The draft the wizard finishes, or null to add a new ESP. */
  const [wizardEsp, setWizardEsp] = useState<EspConfig | null>(null);
  const [editingEsp, setEditingEsp] = useState<EspConfig | null>(null);
  const [espPendingDelete, setEspPendingDelete] = useState<EspConfig | null>(null);
  const [espPendingRetire, setEspPendingRetire] = useState<EspConfig | null>(null);
  const [feedbackEsp, setFeedbackEsp] = useState<EspConfig | null>(null);
  const [domainAuthEsp, setDomainAuthEsp] = useState<EspConfig | null>(null);
  const [testingEspId, setTestingEspId] = useState<string | null>(null);
  const [activatingEspId, setActivatingEspId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    espId: string;
    success: boolean;
    error?: string;
  } | null>(null);
  const [apiKeys, setApiKeys] = useState<ApiKey[] | undefined>(undefined);
  const [newApiKeyName, setNewApiKeyName] = useState("");
  const [createdApiKey, setCreatedApiKey] = useState<string | null>(null);
  const [creatingApiKey, setCreatingApiKey] = useState(false);
  const [apiKeyPendingDelete, setApiKeyPendingDelete] = useState<ApiKey | null>(null);

  async function load() {
    // Informational only: the page works without it.
    getFeedbackRequirement()
      .then(setFeedbackRequirement)
      .catch(() => setFeedbackRequirement(null));
    try {
      const [general, { items }, deliverySettings] = await Promise.all([
        getGeneralSettings(),
        listEsps(),
        getTeamDeliverySettings(),
      ]);
      setGeneralSettings(general);
      setAddressForm(postalAddressToForm(general.postalAddress));
      setEsps(items);
      setDefaultTeamEspId(deliverySettings.defaultTeamEspId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load settings");
      setGeneralSettings({ postalAddress: null });
      setEsps([]);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: initial load on mount only; load is recreated every render
  useEffect(() => {
    load();
  }, []);

  async function loadApiKeys(teamId = currentTeamId) {
    if (!teamId) {
      setApiKeys([]);
      return;
    }
    try {
      const { items } = await listTeamKeys(teamId);
      setApiKeys(items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load API keys");
      setApiKeys([]);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadApiKeys reads currentTeamId via its default param; reload only when the team changes
  useEffect(() => {
    void loadApiKeys();
  }, [currentTeamId]);

  function selectTab(tab: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "general") {
      params.delete("tab");
    } else {
      params.set("tab", tab);
    }
    const query = params.toString();
    router.replace(`/settings${query ? `?${query}` : ""}`, {
      scroll: false,
    });
  }

  async function saveGeneral() {
    const postalAddress = postalAddressFromForm(addressForm);
    const clearing = !postalAddress && isPostalAddressFormEmpty(addressForm);
    if (!postalAddress && !(clearing && generalSettings?.postalAddress)) {
      setError("Enter a street address and choose a country.");
      return;
    }
    setSavingGeneral(true);
    setError(null);
    try {
      const updated = await updateGeneralSettings({ postalAddress });
      setGeneralSettings(updated);
      setAddressForm(postalAddressToForm(updated.postalAddress));
      setGeneralSaved(true);
      setTimeout(() => setGeneralSaved(false), 2000);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to save general settings",
      );
    } finally {
      setSavingGeneral(false);
    }
  }

  async function handleSetDefault(espId: string) {
    setError(null);
    try {
      await setTeamEspAsDefault(espId);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to set default ESP");
    }
  }

  // A blocked delete throws, so the confirmation dialog stays open and says
  // why (#12) instead of closing with the reason far up the page.
  async function handleDelete(esp: EspConfig) {
    setError(null);
    await deleteEsp(esp.espId);
    await load();
  }

  async function handleRetire(esp: EspConfig) {
    setError(null);
    try {
      await retireEsp(esp.espId);
      await load();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? presentDeliverySourceError(err.message)
          : "Failed to retire ESP",
      );
    }
  }

  async function handleTest(espId: string) {
    setTestingEspId(espId);
    setTestResult(null);
    setError(null);
    try {
      const result = await testEsp(espId);
      setTestResult({ espId, ...result });
      await load();
    } catch (err) {
      setTestResult({
        espId,
        success: false,
        error: err instanceof ApiError ? err.message : "Test send failed",
      });
    } finally {
      setTestingEspId(null);
    }
  }

  async function handleActivate(esp: EspConfig) {
    setActivatingEspId(esp.espId);
    setError(null);
    try {
      await activateEsp(esp.espId);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to activate ESP");
    } finally {
      setActivatingEspId(null);
    }
  }

  async function handleCreateApiKey() {
    if (!currentTeamId || !newApiKeyName.trim()) return;
    setCreatingApiKey(true);
    setError(null);
    try {
      const created = await createTeamKey(currentTeamId, newApiKeyName.trim());
      setCreatedApiKey(created.key);
      setNewApiKeyName("");
      await loadApiKeys(currentTeamId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to create API key");
    } finally {
      setCreatingApiKey(false);
    }
  }

  async function handleDeleteApiKey(key: ApiKey) {
    if (!currentTeamId) return;
    setError(null);
    try {
      await deleteTeamKey(currentTeamId, key.keyId);
      await loadApiKeys(currentTeamId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to delete API key");
    }
  }

  if (generalSettings === undefined || esps === null) {
    return <Loading />;
  }

  return (
    <ScrollablePage>
      <div className="w-full">
        <PageHeader
          title="Settings"
          description="Manage workspace defaults, compliance details, and email delivery configuration."
        />

        {error && <Banner className="mb-4">{error}</Banner>}

        <DeleteConfirmationDialog
          open={espPendingDelete !== null}
          onOpenChange={(open) => {
            if (!open) setEspPendingDelete(null);
          }}
          title="Remove email service provider?"
          description={`This will permanently remove "${espPendingDelete?.name ?? "this email service provider"}". Sending through it will no longer be available.`}
          confirmLabel="Remove ESP"
          errorMessage={(failure) =>
            failure instanceof ApiError
              ? presentDeliverySourceError(failure.message)
              : "Failed to remove ESP. Please try again."
          }
          onConfirm={async () => {
            if (!espPendingDelete) return;
            await handleDelete(espPendingDelete);
          }}
        />
        <AlertDialog
          open={espPendingRetire !== null}
          onOpenChange={(open) => {
            if (!open) setEspPendingRetire(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Retire {espPendingRetire?.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                It stops sending now and can't be reactivated. Its delivery history and
                reports stay intact. Campaigns pinned to it need another delivery
                source.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep ESP</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (espPendingRetire) void handleRetire(espPendingRetire);
                }}
              >
                Retire ESP
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <DeleteConfirmationDialog
          open={apiKeyPendingDelete !== null}
          onOpenChange={(open) => {
            if (!open) setApiKeyPendingDelete(null);
          }}
          title="Revoke API key?"
          description={`This will permanently revoke ${apiKeyPendingDelete?.name || "this API key"}. Any integration using it will stop working.`}
          confirmLabel="Revoke key"
          onConfirm={async () => {
            if (!apiKeyPendingDelete) return;
            await handleDeleteApiKey(apiKeyPendingDelete);
          }}
        />

        <Tabs value={selectedTab} defaultValue="general" onValueChange={selectTab}>
          <TabsList>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="esp">Email service providers (ESP)</TabsTrigger>
            <TabsTrigger value="api-keys">API keys</TabsTrigger>
            <TabsTrigger value="ai">AI assistants</TabsTrigger>
            <TabsTrigger value="web">Web archive</TabsTrigger>
          </TabsList>

          <TabsContent value="general">
            <div>
              {generalSettings && !generalSettings.postalAddress && (
                <Banner className="mb-4">
                  Add and save a mailing address to enable broadcasts and sequences.
                  Transactional email and ESP test sends do not require one.
                </Banner>
              )}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Workspace defaults</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium">
                      Mailing address (required for broadcasts and sequences)
                    </p>
                    <p className="text-sm text-muted-foreground">
                      Your physical mailing address is included in the managed marketing
                      footer for broadcasts and sequences.
                    </p>
                  </div>
                  <PostalAddressFields value={addressForm} onChange={setAddressForm} />
                </CardContent>
                <CardFooter>
                  <Button onClick={saveGeneral} disabled={savingGeneral}>
                    {generalSaved ? "Saved" : savingGeneral ? "Saving…" : "Save"}
                  </Button>
                </CardFooter>
              </Card>
              <TrackingDomainSettings />
            </div>
          </TabsContent>

          <TabsContent value="ai">
            <AiAssistantSettings />
          </TabsContent>

          <TabsContent value="web">
            <WebArchiveSettings />
          </TabsContent>

          <TabsContent value="api-keys">
            <div className="mb-5 max-w-xl space-y-1">
              <h2 className="font-medium">Team API keys</h2>
              <p className="text-sm text-muted-foreground">
                Use API keys for server-side integrations. Keep them out of browser code
                and revoke them when an integration no longer needs access.
              </p>
            </div>

            {createdApiKey && (
              <Banner variant="success" className="mb-4">
                <div className="space-y-2">
                  <p className="font-medium">
                    Copy this API key now. It will not be shown again.
                  </p>
                  <div className="flex items-center gap-2 rounded-md bg-background p-2 font-mono text-xs">
                    <span className="min-w-0 flex-1 truncate">{createdApiKey}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => navigator.clipboard.writeText(createdApiKey)}
                    >
                      <Copy className="size-3" />
                      Copy
                    </Button>
                  </div>
                </div>
              </Banner>
            )}

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Create an API key</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Label htmlFor="api-key-name">Key name</Label>
                    <Input
                      id="api-key-name"
                      value={newApiKeyName}
                      onChange={(event) => setNewApiKeyName(event.target.value)}
                      placeholder="e.g. Production website"
                    />
                  </div>
                  <Button
                    className="mt-auto"
                    onClick={handleCreateApiKey}
                    disabled={!currentTeamId || !newApiKeyName.trim() || creatingApiKey}
                  >
                    <Plus className="size-4" />
                    {creatingApiKey ? "Creating…" : "Create key"}
                  </Button>
                </div>
              </CardContent>
            </Card>

            <div className="mt-5">
              {apiKeys === undefined ? (
                <Loading />
              ) : apiKeys.length === 0 ? (
                <Card>
                  <CardContent className="p-6 text-sm text-muted-foreground">
                    No API keys yet. Create one when a server-side integration needs
                    access to this team.
                  </CardContent>
                </Card>
              ) : (
                <Card>
                  <CardContent className="p-0">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Name</TableHead>
                          <TableHead>Prefix</TableHead>
                          <TableHead>Last used</TableHead>
                          <TableHead />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {apiKeys.map((key) => (
                          <TableRow key={key.keyId}>
                            <TableCell className="font-medium">{key.name}</TableCell>
                            <TableCell>
                              <span className="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                                {key.keyPrefix}
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigator.clipboard.writeText(key.keyPrefix)
                                  }
                                  className="rounded p-0.5 text-foreground hover:bg-muted"
                                  aria-label={`Copy ${key.name} key prefix`}
                                >
                                  <Copy className="size-3" />
                                </button>
                              </span>
                            </TableCell>
                            <TableCell className="text-muted-foreground">
                              {key.lastUsedAt
                                ? new Date(key.lastUsedAt).toLocaleDateString()
                                : "Never"}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-destructive"
                                onClick={() => setApiKeyPendingDelete(key)}
                              >
                                <Trash2 className="size-4" />
                                Revoke
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              )}
            </div>
          </TabsContent>

          <TabsContent value="esp">
            {generalSettings && !generalSettings.postalAddress && (
              <Banner className="mb-4">
                A mailing address is required for campaigns; ESP test sends do not
                require one.
              </Banner>
            )}
            <FeedbackRequirementNotice
              requirement={feedbackRequirement}
              className="mb-4"
            />
            <div className="mb-4 flex items-start justify-between gap-4">
              <p className="max-w-lg text-sm text-muted-foreground">
                Configure one or more sending identities. One is the team&apos;s
                default; sequences, broadcasts, and transactional sends can pin a
                different one explicitly.
              </p>
              <Button
                onClick={() => {
                  setWizardEsp(null);
                  setWizardOpen(true);
                }}
              >
                <Plus className="size-4" />
                New ESP
              </Button>
            </div>

            {testResult && (
              <Banner
                variant={testResult.success ? "success" : "error"}
                className="mb-4"
              >
                <span className="inline-flex items-center gap-1.5">
                  {testResult.success ? (
                    <CheckCircle2 className="size-4" />
                  ) : (
                    <XCircle className="size-4" />
                  )}
                  {testResult.success ? (
                    `Test email sent via "${esps.find((e) => e.espId === testResult.espId)?.name ?? "ESP"}".`
                  ) : testResult.error ? (
                    <SendErrorMessage error={testResult.error} />
                  ) : (
                    "Test send failed."
                  )}
                </span>
              </Banner>
            )}

            {esps.length === 0 ? (
              <Card>
                <CardContent className="p-6 text-sm text-muted-foreground">
                  No ESP configured yet. Add one so sequences, broadcasts, and
                  transactional sends have somewhere to go.
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Provider</TableHead>
                        <TableHead>Sender</TableHead>
                        <TableHead>Health</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {esps.map((esp) => (
                        <TableRow key={esp.espId}>
                          <TableCell className="font-medium">
                            <span className="inline-flex items-center gap-2">
                              {esp.name}
                              {defaultTeamEspId === esp.espId && (
                                <Badge variant="secondary">Default</Badge>
                              )}
                            </span>
                          </TableCell>
                          <TableCell>{espProviderLabel(esp.provider)}</TableCell>
                          <TableCell className="text-muted-foreground">
                            <div>{esp.fromEmail ?? "Not set"}</div>
                            {esp.warmup && !esp.warmup.complete ? (
                              <div className="text-xs">
                                Warm-up day {esp.warmup.day} of {esp.warmup.totalDays}:{" "}
                                {(esp.sentToday ?? 0).toLocaleString()} /{" "}
                                {Math.min(
                                  esp.warmup.todayLimit,
                                  esp.dailySendLimit ?? Number.POSITIVE_INFINITY,
                                ).toLocaleString()}{" "}
                                today
                              </div>
                            ) : esp.dailySendLimit ? (
                              <div className="text-xs">
                                Today: {(esp.sentToday ?? 0).toLocaleString()} /{" "}
                                {esp.dailySendLimit.toLocaleString()} marketing emails
                              </div>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-2">
                              <Badge
                                variant={
                                  esp.status === "active" ? "success" : "secondary"
                                }
                              >
                                {esp.status}
                              </Badge>
                              {esp.lastTestStatus ? (
                                <Badge
                                  variant={
                                    esp.lastTestStatus === "success"
                                      ? "success"
                                      : "destructive"
                                  }
                                >
                                  {esp.lastTestStatus}
                                </Badge>
                              ) : (
                                <span className="text-muted-foreground">
                                  Not tested
                                </span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center justify-end gap-1">
                              {/* The wizard tests, activates and sets up the
                                  domain and bounces, so it stands in for those. */}
                              {esp.status === "draft" &&
                              esp.connectionType === "api_key" ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  aria-label={`Continue setup of ${esp.name}`}
                                  onClick={() => {
                                    setWizardEsp(esp);
                                    setWizardOpen(true);
                                  }}
                                >
                                  Continue setup
                                </Button>
                              ) : (
                                <>
                                  {esp.status === "draft" && (
                                    <IconButton
                                      title={
                                        esp.lastTestStatus === "success"
                                          ? "Activate ESP"
                                          : "Send a successful test before activating"
                                      }
                                      aria-label={`Activate ${esp.name}`}
                                      disabled={
                                        activatingEspId === esp.espId ||
                                        esp.lastTestStatus !== "success" ||
                                        !esp.fromEmail
                                      }
                                      onClick={() => void handleActivate(esp)}
                                    >
                                      <CheckCircle2 className="size-4" />
                                    </IconButton>
                                  )}
                                  {esp.status === "active" &&
                                    defaultTeamEspId !== esp.espId && (
                                      <IconButton
                                        title="Set as default"
                                        aria-label={`Set ${esp.name} as default`}
                                        onClick={() => handleSetDefault(esp.espId)}
                                      >
                                        <Star className="size-4" />
                                      </IconButton>
                                    )}
                                  <IconButton
                                    title="Send test email"
                                    aria-label={`Send test email via ${esp.name}`}
                                    disabled={testingEspId === esp.espId}
                                    onClick={() => handleTest(esp.espId)}
                                  >
                                    <Send className="size-4" />
                                  </IconButton>
                                  {esp.fromEmail && (
                                    <IconButton
                                      title="Domain authentication (SPF, DKIM, DMARC)"
                                      aria-label={`Domain authentication for ${esp.name}`}
                                      onClick={() => setDomainAuthEsp(esp)}
                                    >
                                      <ShieldCheck className="size-4" />
                                    </IconButton>
                                  )}
                                  {feedbackCapableProviders.includes(esp.provider) && (
                                    <IconButton
                                      title="Delivery feedback (bounces & complaints)"
                                      aria-label={`Delivery feedback for ${esp.name}`}
                                      onClick={() => setFeedbackEsp(esp)}
                                    >
                                      <Mail className="size-4" />
                                    </IconButton>
                                  )}
                                </>
                              )}
                              <IconButton
                                title="Edit"
                                aria-label={`Edit ${esp.name}`}
                                onClick={() => {
                                  setEditingEsp(esp);
                                  setEspFormOpen(true);
                                }}
                              >
                                <Pencil className="size-4" />
                              </IconButton>
                              {esp.status !== "retired" &&
                                (esp.status !== "draft" || esp.activatedAt) && (
                                  <IconButton
                                    title="Retire (stop sending, keep history)"
                                    aria-label={`Retire ${esp.name}`}
                                    className="text-destructive hover:text-destructive"
                                    onClick={() => setEspPendingRetire(esp)}
                                  >
                                    <Archive className="size-4" />
                                  </IconButton>
                                )}
                              <IconButton
                                title="Remove"
                                aria-label={`Remove ${esp.name}`}
                                className="text-destructive hover:text-destructive"
                                onClick={() => setEspPendingDelete(esp)}
                              >
                                <Trash2 className="size-4" />
                              </IconButton>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}

            <EspConfigurationDialog
              open={espFormOpen}
              onOpenChange={setEspFormOpen}
              esp={editingEsp}
              onSubmit={async (input) => {
                if (editingEsp) await updateEsp(editingEsp.espId, input);
                await load();
              }}
              onChanged={load}
            />
            <EspWizard
              open={wizardOpen}
              esp={wizardEsp}
              onOpenChange={setWizardOpen}
              feedbackRequirement={feedbackRequirement}
              onChanged={load}
            />
            <DomainAuthenticationDialog
              esp={domainAuthEsp}
              onOpenChange={(open) => {
                if (!open) setDomainAuthEsp(null);
              }}
            />
            <EspFeedbackDialog
              esp={feedbackEsp}
              onOpenChange={(open) => {
                if (!open) setFeedbackEsp(null);
              }}
            />
          </TabsContent>
        </Tabs>
      </div>
    </ScrollablePage>
  );
}
