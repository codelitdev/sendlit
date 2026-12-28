"use client";

import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Banner } from "@/components/dashboard/banner";
import {
  EspKeyFields,
  type EspKeyForm,
  emptyEspKeyForm,
  parseEspKeyForm,
} from "@/components/dashboard/esp-key-fields";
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
  type ConnectedEsp,
  type EspConfig,
  replaceEspKey,
  replaceOrganizationEspKey,
} from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import { presentDeliverySourceError } from "@/lib/delivery-source";
import { sendingDomainOf } from "@/lib/sending-domain";

/** Replaces an ESP's API key, or moves an SMTP ESP to one. */
export function EspKeyDialog({
  esp,
  organizationId,
  onOpenChange,
  onReplaced,
}: {
  /** `null` closes the dialog. */
  esp: EspConfig | null;
  /** Set for an organization's shared ESP. */
  organizationId?: string;
  onOpenChange: (open: boolean) => void;
  onReplaced: (result: ConnectedEsp) => void;
}) {
  const [form, setForm] = useState<EspKeyForm>(emptyEspKeyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // The region rarely changes, so take it from the current SES host.
    const region = esp?.host.match(/^email-smtp\.([a-z0-9-]+)\.amazonaws\.com$/)?.[1];
    setForm({ ...emptyEspKeyForm, region: region ?? "" });
    setError(null);
  }, [esp]);

  async function save() {
    if (!esp) return;
    const parsed = parseEspKeyForm(form);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { credentials } = parsed;
      onReplaced(
        await (organizationId
          ? replaceOrganizationEspKey(organizationId, esp.espId, credentials)
          : replaceEspKey(esp.espId, credentials)),
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? presentDeliverySourceError(err.message)
          : "Failed to save the key",
      );
    } finally {
      setSaving(false);
    }
  }

  const connected = esp?.connectionType === "api_key";
  return (
    <Dialog open={esp !== null} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col p-0 sm:max-w-2xl">
        <DialogHeader className="gap-2 border-b px-6 pt-6 pb-5">
          <DialogTitle>
            {connected ? "Replace the key of" : "Connect with a key:"} {esp?.name}
          </DialogTitle>
          <DialogDescription>
            {connected
              ? "SendLit checks the new key before it replaces the old one. Delete the old key in AWS afterwards: replacing it here doesn't revoke it."
              : "SendLit replaces this ESP's SMTP credentials with your Amazon SES key, then sets up your domain and bounce notifications."}{" "}
            Sending through this ESP stops until you test and activate it again.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {error && <Banner>{error}</Banner>}
          <EspKeyFields
            value={form}
            onChange={setForm}
            domain={sendingDomainOf(esp?.fromEmail)}
            shared={Boolean(organizationId)}
          />
        </div>
        <DialogFooter className="mt-0 flex-wrap justify-between gap-3 border-t px-6 py-4">
          <p className="text-sm text-muted-foreground">Setup takes a few seconds.</p>
          <div className="flex gap-2.5">
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              Close
            </Button>
            <Button
              disabled={
                saving || !form.accessKeyId.trim() || !form.secretAccessKey.trim()
              }
              onClick={() => void save()}
            >
              <KeyRound className="size-4" />
              {saving ? "Setting up…" : connected ? "Replace key" : "Connect"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
