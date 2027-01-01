"use client";

import type { SequenceDeliveryOutcomeFilter } from "@sendlit/api-contract";

import {
  ContactFilterBuilder,
  type ContactFilterWithAggregator,
  type Email,
  EmailPreview,
  type Sequence,
  SequenceAnalytics,
  type SequenceStats,
  sequenceStatsMetrics,
} from "@sendlit/email-blocks";
import {
  Archive,
  ArchiveRestore,
  CalendarClock,
  Check,
  Pencil,
  Send,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useState } from "react";
import { ArchiveBroadcastDialog } from "@/components/dashboard/archive-broadcast-dialog";
import { AutoPauseBanner } from "@/components/dashboard/auto-pause-banner";
import { Banner } from "@/components/dashboard/banner";
import { useSetBreadcrumb } from "@/components/dashboard/breadcrumb-context";
import { BroadcastWebDialog } from "@/components/dashboard/broadcast-web-dialog";
import { DeleteSequenceDialog } from "@/components/dashboard/delete-sequence-dialog";
import { DeliveryRecipientsDialog } from "@/components/dashboard/delivery-recipients-dialog";
import { DeliverySourcePicker } from "@/components/dashboard/delivery-source-picker";
import {
  EmailMoreMenu,
  UnpublishedChangesStrip,
} from "@/components/dashboard/draft-controls";
import {
  MARKETING_EMAIL_EDITOR_BLOCKS,
  marketingPreviewContext,
} from "@/components/dashboard/email-editor-screen";
import { Loading } from "@/components/dashboard/loading";
import { ScrollablePage } from "@/components/dashboard/scrollable-page";
import { SendErrorMessage } from "@/components/dashboard/send-error-message";
import { SendTestDialog } from "@/components/dashboard/send-test-dialog";
import { ViewInBrowserSetting } from "@/components/dashboard/view-in-browser-setting";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/codelit/tooltip";
import {
  type DeliverySourceSelection,
  getSequence,
  getSequenceStats,
  listContacts,
  listSendingOptions,
  pauseSequence,
  type SendingOption,
  startSequence,
  unarchiveBroadcast,
  updateSequence,
  updateSequenceEmail,
} from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import {
  broadcastDeleteActions,
  broadcastScheduledFor,
  presentBroadcastStatus,
} from "@/lib/broadcast";
import {
  isDeletedDeliverySource,
  presentSendError,
  sendingOptionFor,
} from "@/lib/delivery-source";
import { useSegments } from "@/lib/use-segments";
import { useTags } from "@/lib/use-tags";

interface BroadcastMeta {
  title: string;
  filter?: ContactFilterWithAggregator | null;
  excludeFilter?: ContactFilterWithAggregator | null;
  deliverySource?: DeliverySourceSelection | null;
}

interface BroadcastEmailDraft {
  content: Email;
  delayInMillis: number;
}

const emptyFilter: ContactFilterWithAggregator = {
  aggregator: "or",
  filters: [],
};

/** Local-timezone value for a `datetime-local` input. */
function toLocalInputValue(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

/** A broadcast's title is its email's subject: the unpublished one while
 * there is a draft. */
function workingTitle(sequence: Sequence): string {
  return sequence.emails[0]?.draft?.subject ?? sequence.title;
}

export default function BroadcastEditorPage({
  params,
}: {
  params: Promise<{ sequenceId: string }>;
}) {
  const { sequenceId } = use(params);
  const [sequence, setSequence] = useState<Sequence | null>(null);
  const [meta, setMeta] = useState<BroadcastMeta | null>(null);
  const [email, setEmail] = useState<BroadcastEmailDraft | null>(null);
  const [stats, setStats] = useState<SequenceStats | null>(null);
  const [recipientsOutcome, setRecipientsOutcome] =
    useState<SequenceDeliveryOutcomeFilter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState("");
  const [working, setWorking] = useState(false);
  const [audienceCount, setAudienceCount] = useState<number>();
  const [sendingOptions, setSendingOptions] = useState<SendingOption[]>([]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const router = useRouter();
  const { segmentProps, clearSelection } = useSegments(setError);
  const exclusionSegments = useSegments(setError);
  const { tags } = useTags(setError);

  useSetBreadcrumb([
    { label: "Broadcasts", href: "/broadcasts" },
    { label: sequence?.title || "Untitled broadcast" },
  ]);

  useEffect(() => {
    listSendingOptions()
      .then(({ items }) => setSendingOptions(items))
      .catch((err) =>
        setError(
          err instanceof ApiError ? err.message : "Failed to load delivery sources",
        ),
      );
  }, []);

  async function load() {
    try {
      const s = await getSequence(sequenceId);
      setSequence(s);
      setMeta({
        title: workingTitle(s),
        filter: s.filter,
        excludeFilter: s.excludeFilter,
        deliverySource: s.deliverySource,
      });
      showEmail(s);
      if (s.status !== "draft") {
        setStats(await getSequenceStats(sequenceId));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load broadcast");
    }
  }

  /** Shows the email's working copy: its unpublished changes when there
   * are some. */
  function showEmail(s: Sequence) {
    const firstEmail = s.emails[0];
    if (firstEmail) {
      setEmail({
        content: firstEmail.draft?.content ?? firstEmail.content,
        delayInMillis: firstEmail.delayInMillis,
      });
    }
  }

  /** A publish, discard or restore changed the email and maybe the title,
   * which is its subject. */
  function onDraftsChanged(updated: Sequence) {
    setSequence(updated);
    showEmail(updated);
    setMeta((current) =>
      current ? { ...current, title: workingTitle(updated) } : current,
    );
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load is recreated every render; reload only when sequenceId changes
  useEffect(() => {
    load();
  }, [sequenceId]);

  // Live "how many contacts match this audience" count, matching what the
  // send will actually target (`listContacts` and the sender share the same
  // filter semantics).
  // Undefined until the broadcast loads so the effect re-fires even when the
  // loaded filter serializes the same as "no meta yet".
  const filterKey = meta
    ? JSON.stringify([meta.filter ?? null, meta.excludeFilter ?? null])
    : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run only when the serialized filter (filterKey) changes, not on every meta edit
  useEffect(() => {
    if (!meta) return;
    let stale = false;
    const { filter, excludeFilter } = meta;
    listContacts({
      filter: filter && filter.filters.length > 0 ? filter : undefined,
      excludeFilter:
        excludeFilter && excludeFilter.filters.length > 0 ? excludeFilter : undefined,
    })
      .then(({ total }) => {
        if (!stale) setAudienceCount(total);
      })
      .catch(() => {
        if (!stale) setAudienceCount(undefined);
      });
    return () => {
      stale = true;
    };
  }, [filterKey]);

  /** Persists the meta + email forms; `sendAtMillis` also stamps the
   * broadcast's absolute send time (emails[0].delayInMillis). */
  async function save(sendAtMillis?: number) {
    if (!sequence || !meta || !email) return;
    setSaving(true);
    setError(null);
    try {
      // The API only accepts an ESP change while draft/paused (an
      // active/completed broadcast has already pinned its ESP).
      const espEditable = sequence.status === "draft" || sequence.status === "paused";
      const updated = await updateSequence(sequenceId, {
        title: meta.title,
        filter: meta.filter || undefined,
        excludeFilter: meta.excludeFilter ?? null,
        ...(espEditable ? { deliverySource: meta.deliverySource ?? null } : {}),
      });
      const firstEmail = updated.emails[0];
      // Content is edited on its own full-screen editor route, so this
      // metadata save must not overwrite it. Subject and published are
      // derived server-side from the broadcast's title/type, so only
      // the send time needs to be pushed here.
      const withEmail =
        firstEmail && sendAtMillis !== undefined
          ? await updateSequenceEmail(sequenceId, firstEmail.emailId, {
              delayInMillis: sendAtMillis,
            })
          : updated;
      setSequence(withEmail);
      if (sendAtMillis !== undefined) {
        setEmail({ ...email, delayInMillis: sendAtMillis });
      }
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save");
      throw err;
    } finally {
      setSaving(false);
    }
  }

  async function startAt(sendAtMillis: number) {
    setWorking(true);
    setError(null);
    try {
      await save(sendAtMillis);
      const updated = await startSequence(sequenceId);
      setSequence(updated);
      setConfirmSendOpen(false);
      setScheduleOpen(false);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? presentSendError(err.message, err.body)
          : "Action failed",
      );
    } finally {
      setWorking(false);
    }
  }

  async function cancelSchedule() {
    setWorking(true);
    setError(null);
    try {
      const updated = await pauseSequence(sequenceId);
      setSequence(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Action failed");
    } finally {
      setWorking(false);
    }
  }

  async function unarchive() {
    setWorking(true);
    setError(null);
    try {
      setSequence(await unarchiveBroadcast(sequenceId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Action failed");
    } finally {
      setWorking(false);
    }
  }

  function openSchedule() {
    setScheduleAt(toLocalInputValue(new Date(Date.now() + 60 * 60_000)));
    setScheduleOpen(true);
  }

  function confirmSchedule() {
    const at = new Date(scheduleAt).getTime();
    if (!scheduleAt || Number.isNaN(at)) {
      setError("Pick a valid date and time");
      return;
    }
    if (at <= Date.now()) {
      setError("The scheduled time must be in the future");
      return;
    }
    startAt(at);
  }

  if (error && !sequence)
    return (
      <Banner>
        <SendErrorMessage error={error} />
      </Banner>
    );
  if (!sequence || !meta || !email) {
    return <Loading />;
  }

  const status = presentBroadcastStatus(sequence);
  const removal = broadcastDeleteActions(sequence);
  const scheduledFor = broadcastScheduledFor(sequence);
  const scheduledForLabel = scheduledFor?.toLocaleString();
  // A broadcast paused mid-send is resumed, not edited or re-sent.
  const autoPaused =
    sequence.status === "paused" && Boolean(sequence.report?.autoPause);
  const editable =
    (sequence.status === "draft" || sequence.status === "paused") && !autoPaused;
  // Except its content when the pause was because the email couldn't be built:
  // fixing it is how the broadcast gets going again. Its audience and schedule
  // stay locked.
  // A scheduled broadcast's content can change too: edits are saved as
  // unpublished changes until they're published.
  const contentEditable =
    editable ||
    scheduledFor !== null ||
    (autoPaused && sequence.report?.autoPause?.reason === "render_error");

  return (
    <ScrollablePage>
      <div>
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">
              {sequence.title || "Untitled broadcast"}
            </h1>
            <Badge variant={status.variant}>{status.label}</Badge>
            {sequence.archivedAt && <Badge variant="outline">archived</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {sequence.archivedAt ? (
              <Button variant="outline" onClick={unarchive} disabled={working}>
                <ArchiveRestore className="size-4" />
                Unarchive
              </Button>
            ) : removal.archive.allowed ? (
              <Button
                variant="outline"
                onClick={() => setArchiveOpen(true)}
                disabled={working}
              >
                <Archive className="size-4" />
                Archive
              </Button>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                {/* A disabled button gets no pointer events; the span shows why. */}
                <span tabIndex={removal.delete.allowed ? -1 : 0}>
                  <Button
                    variant="outline"
                    onClick={() => setDeleteOpen(true)}
                    disabled={!removal.delete.allowed || working}
                    aria-label="Delete broadcast"
                  >
                    <Trash2 className="size-4" />
                    Delete
                  </Button>
                </span>
              </TooltipTrigger>
              {removal.delete.reason && (
                <TooltipContent>{removal.delete.reason}</TooltipContent>
              )}
            </Tooltip>
            <BroadcastWebDialog sequenceId={sequenceId} />
            {editable && (
              <>
                <Button variant="outline" onClick={() => save()} disabled={saving}>
                  {saved ? <Check className="size-4" /> : null}
                  {saved ? "Saved" : saving ? "Saving…" : "Save"}
                </Button>
                {sequence.emails[0] && (
                  <SendTestDialog
                    sendingVia={sendingOptionFor(sendingOptions, meta?.deliverySource)}
                    subject={meta.title}
                    sequenceId={sequenceId}
                    emailId={sequence.emails[0].emailId}
                    lastTestSentAt={sequence.emails[0].lastTestSentAt}
                    beforeSend={() => save()}
                    onSent={(lastTestSentAt) =>
                      setSequence((current) =>
                        current
                          ? {
                              ...current,
                              emails: current.emails.map((e, i) =>
                                i === 0 ? { ...e, lastTestSentAt } : e,
                              ),
                            }
                          : current,
                      )
                    }
                    disabled={working}
                  />
                )}
                <Button variant="outline" onClick={openSchedule} disabled={working}>
                  <CalendarClock className="size-4" />
                  Schedule
                </Button>
                <Button onClick={() => setConfirmSendOpen(true)} disabled={working}>
                  <Send className="size-4" />
                  Send now
                </Button>
              </>
            )}
          </div>
        </div>

        <DeliveryRecipientsDialog
          sequenceId={sequenceId}
          outcome={recipientsOutcome}
          onOpenChange={(open) => !open && setRecipientsOutcome(null)}
        />
        <DeleteSequenceDialog
          sequence={deleteOpen ? sequence : null}
          type="broadcast"
          onOpenChange={setDeleteOpen}
          onDeleted={() => router.push("/broadcasts")}
          onArchiveInstead={() => {
            setDeleteOpen(false);
            setArchiveOpen(true);
          }}
        />
        <ArchiveBroadcastDialog
          broadcast={archiveOpen ? sequence : null}
          onOpenChange={setArchiveOpen}
          onArchived={load}
        />

        {error && (
          <Banner className="mb-4">
            <SendErrorMessage error={error} />
          </Banner>
        )}

        {sequence.archivedAt && (
          <Banner variant="info" className="mb-4">
            This broadcast is archived. It&apos;s hidden from the broadcasts list and
            your web archive; its report is kept. Unarchive it to bring it back.
          </Banner>
        )}

        {scheduledForLabel && (
          <Banner
            variant="success"
            className="mb-4 flex items-center justify-between gap-3"
          >
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="size-4" />
              Scheduled for {scheduledForLabel}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={cancelSchedule}
              disabled={working}
            >
              <X className="size-4" />
              Cancel
            </Button>
          </Banner>
        )}

        {autoPaused && (
          <AutoPauseBanner
            report={sequence.report}
            resuming={working}
            onResume={async () => {
              setWorking(true);
              setError(null);
              try {
                setSequence(await startSequence(sequenceId));
              } catch (err) {
                setError(
                  err instanceof ApiError
                    ? presentSendError(err.message, err.body)
                    : "Action failed",
                );
              } finally {
                setWorking(false);
              }
            }}
          />
        )}

        {sequence.pacing && (
          <Banner variant="info" className="mb-4">
            Sending gradually because this is a new account: up to{" "}
            {sequence.pacing.hourlyLimit.toLocaleString()} emails an hour (
            {sequence.pacing.dailyLimit.toLocaleString()} a day).{" "}
            {sequence.pacing.remaining.toLocaleString()} to go, expected to finish
            around {new Date(sequence.pacing.estimatedCompletionAt).toLocaleString()}.
          </Banner>
        )}

        {sequence.emails[0]?.contentScanVerdict === "review" && (
          <Banner variant="warning" className="mb-4">
            This email is being reviewed by SendLit before it can be sent. You can send
            it once it&apos;s approved.
          </Banner>
        )}

        {stats && (
          <SequenceAnalytics
            className="mb-6"
            metrics={sequenceStatsMetrics(stats, undefined, {
              onViewBounced: () => setRecipientsOutcome("bounced"),
              onViewComplained: () => setRecipientsOutcome("complained"),
            })}
            onRefresh={async () => setStats(await getSequenceStats(sequenceId))}
          />
        )}

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Details &amp; audience</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="broadcast-title">Title</Label>
                <Input
                  id="broadcast-title"
                  value={meta.title}
                  onChange={(e) =>
                    setMeta({
                      ...meta,
                      title: e.target.value,
                    })
                  }
                  placeholder="e.g. October newsletter"
                />
                {workingTitle(sequence) !== sequence.title && (
                  <p className="text-xs text-muted-foreground">
                    Published title: {sequence.title || "—"}. The new title is part of
                    the unpublished changes.
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>Delivery source</Label>
                <DeliverySourcePicker
                  options={sendingOptions}
                  value={meta.deliverySource}
                  onChange={(deliverySource) =>
                    setMeta({
                      ...meta,
                      deliverySource,
                    })
                  }
                  disabled={!editable}
                  deleted={isDeletedDeliverySource({
                    report: sequence?.report,
                    status: sequence?.status ?? "",
                    deliverySource: meta.deliverySource,
                  })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Audience</Label>
                <ContactFilterBuilder
                  value={meta.filter ?? emptyFilter}
                  onChange={(filter) => {
                    setMeta({ ...meta, filter });
                    clearSelection();
                  }}
                  disabled={!editable}
                  {...segmentProps}
                  tagOptions={tags}
                  count={audienceCount}
                  countLabel="recipients"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Exclude</Label>
                <p className="text-sm text-muted-foreground">
                  Contacts matching these filters won&apos;t get this broadcast, even if
                  they match the audience.
                </p>
                <ContactFilterBuilder
                  value={meta.excludeFilter ?? emptyFilter}
                  onChange={(excludeFilter) => {
                    setMeta({ ...meta, excludeFilter });
                    exclusionSegments.clearSelection();
                  }}
                  disabled={!editable}
                  {...exclusionSegments.segmentProps}
                  tagOptions={tags}
                  defaultSegmentLabel="No one"
                  searchPlaceholder="Exclude by email"
                  searchAriaLabel="Exclude by email"
                />
              </div>
              <ViewInBrowserSetting sequence={sequence} onSaved={setSequence} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Content</CardTitle>
              {contentEditable && (
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" asChild>
                    <Link href={`/editor/broadcasts/${sequenceId}`}>
                      <Pencil className="size-4" />
                      Edit content
                    </Link>
                  </Button>
                  {sequence.emails[0] && (
                    <EmailMoreMenu
                      sequence={sequence}
                      emailId={sequence.emails[0].emailId}
                      onChange={onDraftsChanged}
                    />
                  )}
                </div>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              <UnpublishedChangesStrip
                sequence={sequence}
                onChange={onDraftsChanged}
                message={
                  scheduledForLabel
                    ? `It sends the published version on ${scheduledForLabel} unless you publish.`
                    : undefined
                }
              />
              <EmailPreview
                content={email.content}
                minHeight="420px"
                blocks={MARKETING_EMAIL_EDITOR_BLOCKS}
                renderContext={marketingPreviewContext({
                  viewInBrowser: sequence.viewInBrowser,
                })}
              />
            </CardContent>
          </Card>
        </div>

        <Dialog open={confirmSendOpen} onOpenChange={setConfirmSendOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Send broadcast</DialogTitle>
              <DialogDescription>
                Your changes will be saved and the email will go out to every contact
                matching the audience filter. This can&apos;t be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setConfirmSendOpen(false)}
                disabled={working}
              >
                Cancel
              </Button>
              <Button onClick={() => startAt(Date.now())} disabled={working}>
                <Send className="size-4" />
                {working ? "Sending…" : "Send now"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Schedule broadcast</DialogTitle>
              <DialogDescription>
                Your changes will be saved and the email will go out to every contact
                matching the audience filter at the chosen time. You can cancel any time
                before it sends.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="broadcast-schedule-at">Send at</Label>
              <Input
                id="broadcast-schedule-at"
                type="datetime-local"
                value={scheduleAt}
                min={toLocalInputValue(new Date())}
                onChange={(e) => setScheduleAt(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setScheduleOpen(false)}
                disabled={working}
              >
                Cancel
              </Button>
              <Button onClick={confirmSchedule} disabled={working}>
                <CalendarClock className="size-4" />
                {working ? "Scheduling…" : "Schedule"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </ScrollablePage>
  );
}
