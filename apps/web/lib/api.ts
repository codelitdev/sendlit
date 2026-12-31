import {
  type AccountDeletionOrganization,
  type AccountDeletionPreview,
  type BillingCatalogKey,
  type BillingPlan,
  type ConnectEspInput,
  type ConsentEvent,
  type ContactDeletion,
  type ContactEvent,
  type CustomFields,
  contactFilterSchema,
  contract,
  type DeleteTagResult,
  type DeliveryOutcome,
  type DomainAuthentication,
  type EspKeyCredentials,
  type EspSetupResult,
  type EspWarmup,
  type EventDefinitionDetail,
  type ImportContactRow,
  type ImportContactsResult,
  type PaidPlan,
  type PostalAddress,
  type PublishScope,
  type RenameTagResult,
  type Reputation,
  type RunEspSetupInput,
  type SequenceDeletionPreview,
  type SequenceDeliveriesPage,
  type SequenceDeliveryOutcomeFilter,
  type SequenceEmailVersion,
  type SequenceSchedule,
  type SignupForm,
  type SignupFormInput,
  type TagReferences,
  type TagSummary,
  type TrackEventBody,
  type TrackingDomain,
  type TriggerTypeValue,
  type WaitingContactsPage,
  type WebPublishing,
  type WebSettings,
} from "@sendlit/api-contract";
import type {
  Contact,
  ContactFilterWithAggregator,
  EmailTemplate,
  EventDefinition,
  EventPropertyFilter,
  EventPropertyType,
  MailType,
  PropertyChangeFilter,
  ReentryMode,
  Sequence,
  SequenceStats,
} from "@sendlit/email-blocks";
import type { Email } from "@sendlit/email-editor";
import { initClient } from "@ts-rest/core";
import { ApiError } from "./api-client";
import {
  clearTeamIdCookie,
  isStaleTeamSelectionError,
  needsTeamSelection,
} from "./tokens";

/**
 * Typed client generated from `@sendlit/api-contract` \u2014 the same contract
 * that validates requests/responses on the server and generates the OpenAPI
 * doc. Every exported function below is a thin wrapper preserving the exact
 * signatures/behaviour the dashboard pages already call (unwrap the body on
 * success, redirect on 401/needs-a-team, throw `ApiError` otherwise) so none
 * of them needed to change when this replaced the hand-written fetch client.
 */
const client = initClient(contract, {
  baseUrl: "/api/proxy",
  baseHeaders: {},
});

function toApiContactFilter(filter?: ContactFilterWithAggregator) {
  if (!filter) return undefined;

  const parsedFilter = contactFilterSchema.safeParse(filter);
  if (!parsedFilter.success) {
    throw new ApiError(400, "Invalid filter");
  }
  return parsedFilter.data;
}

async function unwrap<T>(
  promise: Promise<{ status: number; body: unknown }>,
): Promise<T> {
  const result = await promise;

  if (result.status >= 200 && result.status < 300) {
    return result.body as T;
  }

  if (result.status === 401 && typeof window !== "undefined") {
    window.location.href = "/login";
    // Never resolves \u2014 the browser is navigating away.
    return new Promise<T>(() => {});
  }

  const errorBody = result.body as { error?: string } | undefined;
  if (typeof window !== "undefined") {
    if (
      needsTeamSelection(result.status, errorBody?.error) &&
      !window.location.pathname.startsWith("/team-selection")
    ) {
      if (isStaleTeamSelectionError(errorBody?.error)) {
        clearTeamIdCookie();
      }
      window.location.href = "/team-selection";
      return new Promise<T>(() => {});
    }
  }

  throw new ApiError(
    result.status,
    errorBody?.error || `Request failed (${result.status})`,
    result.body,
  );
}

export interface Paginated<T> {
  items: T[];
  total: number;
}

export interface Media {
  mediaId: string;
  url: string;
  thumbnailUrl?: string | null;
  mediaLitId: string;
  fileName?: string | null;
  mimeType?: string | null;
  size?: number | null;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  caption?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface MediaReference {
  resourceType: "TEMPLATE" | "SEQUENCE_EMAIL" | "BROADCAST_WEB_PAGE";
  resourcePublicId: string;
  parentResourcePublicId?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

// ---- Teams ----------------------------------------------------------------

export interface Team {
  teamId: string;
  organizationId?: string;
  organizationName?: string;
  name: string;
  ownerAccountId?: string;
  externalId?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface ApiKey {
  keyId: string;
  keyPrefix: string;
  name: string;
  expiresAt?: string | null;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  createdAt?: string | null;
}

export interface CreatedApiKey extends ApiKey {
  key: string;
}

export function listTeams() {
  return client.teams.list().then((result) => {
    if (result.status >= 200 && result.status < 300) {
      return result.body as { items: Team[] };
    }

    const errorBody = result.body as
      | { error?: string; teams?: Pick<Team, "teamId" | "name">[] }
      | undefined;
    if (result.status === 409 && errorBody?.teams) {
      return { items: errorBody.teams };
    }

    return unwrap<{ items: Team[] }>(Promise.resolve(result));
  });
}

export function createTeam(name: string) {
  return unwrap<Team>(client.teams.create({ body: { name } }));
}

export function renameTeam(teamId: string, name: string) {
  return unwrap<Team>(client.teams.rename({ params: { teamId }, body: { name } }));
}

export function deleteTeam(teamId: string) {
  return unwrap<void>(client.teams.remove({ params: { teamId } }));
}

export function listTeamKeys(teamId: string) {
  return unwrap<{ items: ApiKey[] }>(client.teams.listKeys({ params: { teamId } }));
}

export function createTeamKey(teamId: string, name: string) {
  return unwrap<CreatedApiKey>(
    client.teams.createKey({ params: { teamId }, body: { name } }),
  );
}

export function deleteTeamKey(teamId: string, key: string) {
  return unwrap<void>(client.teams.removeKey({ params: { teamId, keyId: key } }));
}

// ---- Contacts ----------------------------------------------------------

export function listContacts(
  params: {
    q?: string;
    segmentId?: string;
    filter?: ContactFilterWithAggregator;
    /** Contacts matching this filter are left out. */
    excludeFilter?: ContactFilterWithAggregator;
    /** Page number, 1-indexed. */
    offset?: number;
    rowsPerPage?: number;
  } = {},
) {
  const filter = toApiContactFilter(params.filter);
  const excludeFilter = toApiContactFilter(params.excludeFilter);
  return unwrap<Paginated<Contact>>(
    client.contacts.list({
      query: {
        q: params.q,
        segmentId: params.segmentId,
        filter: filter ? JSON.stringify(filter) : undefined,
        excludeFilter: excludeFilter ? JSON.stringify(excludeFilter) : undefined,
        offset: params.offset,
        rowsPerPage: params.rowsPerPage,
      },
    }),
  );
}

export function createContact(input: {
  email: string;
  name?: string;
  tags?: string[];
  customFields?: CustomFields;
}) {
  return unwrap<Contact>(client.contacts.create({ body: input }));
}

export function getContact(contactId: string) {
  return unwrap<Contact>(client.contacts.get({ params: { contactId } }));
}

export function updateContact(
  contactId: string,
  patch: Partial<Pick<Contact, "name" | "subscribed" | "tags" | "customFields">>,
) {
  return unwrap<Contact>(
    client.contacts.update({ params: { contactId }, body: patch as any }),
  );
}

export function addContactTag(contactId: string, tag: string) {
  return unwrap<Contact>(client.contacts.addTag({ params: { contactId, tag } }));
}

export function removeContactTag(contactId: string, tag: string) {
  return unwrap<Contact>(client.contacts.removeTag({ params: { contactId, tag } }));
}

export function deleteContact(contactId: string) {
  return unwrap<void>(client.contacts.remove({ params: { contactId } }));
}

/** Which contacts a bulk delete targets: explicit ids, or everything
 * matching a filter (every page, not only the one shown). */
export type ContactSelection =
  | { contactIds: string[] }
  | { match: { filter?: ContactFilterWithAggregator } };

function toApiSelection(selection: ContactSelection) {
  if ("contactIds" in selection) return { contactIds: selection.contactIds };
  return { match: { filter: toApiContactFilter(selection.match.filter) } };
}

export function previewContactDeletion(selection: ContactSelection) {
  return unwrap<{ count: number; unsubscribed: number }>(
    client.contacts.previewBulkDelete({ body: toApiSelection(selection) as any }),
  );
}

export function deleteContacts(selection: ContactSelection, expectedCount: number) {
  return unwrap<ContactDeletion>(
    client.contacts.bulkDelete({
      body: { ...toApiSelection(selection), expectedCount } as any,
    }),
  );
}

export function getContactDeletion(deletionId: string) {
  return unwrap<ContactDeletion>(
    client.contacts.bulkDeleteStatus({ params: { deletionId } }),
  );
}

export interface ContactDelivery {
  sequenceId: string;
  sequenceTitle: string;
  sequenceType: MailType;
  emailId: string;
  createdAt: string;
  messageId: string | null;
  /** null for sends from before the outbound message log. */
  outcome: DeliveryOutcome | null;
}

export function getContactDeliveries(contactId: string) {
  return unwrap<ContactDelivery[]>(
    client.contacts.deliveries({ params: { contactId } }),
  );
}

export async function getContactConsent(contactId: string) {
  const { items } = await unwrap<{ items: ConsentEvent[] }>(
    client.contacts.consent({ params: { contactId } }),
  );
  return items;
}

// ---- Custom events ---------------------------------------------------------

export function getContactEvents(
  contactId: string,
  query: { page?: number; limit?: number } = {},
) {
  return unwrap<{ items: ContactEvent[]; total: number }>(
    client.contacts.events({ params: { contactId }, query }),
  );
}

export async function listEventDefinitions() {
  const { items } = await unwrap<{ items: EventDefinition[] }>(
    client.events.definitions(),
  );
  return items;
}

export function getEventDefinition(name: string) {
  return unwrap<EventDefinitionDetail>(
    client.events.definition({ params: { name: encodeURIComponent(name) } }),
  );
}

export function createEventDefinition(input: {
  name: string;
  description?: string;
  properties?: { key: string; type: EventPropertyType }[];
}) {
  return unwrap<EventDefinitionDetail>(client.events.createDefinition({ body: input }));
}

export function updateEventDefinition(
  name: string,
  input: {
    description?: string | null;
    properties?: { key: string; type: EventPropertyType }[];
  },
) {
  return unwrap<EventDefinitionDetail>(
    client.events.updateDefinition({
      params: { name: encodeURIComponent(name) },
      body: input,
    }),
  );
}

export function deleteEventDefinition(name: string) {
  return unwrap<void>(
    client.events.deleteDefinition({
      params: { name: encodeURIComponent(name) },
    }),
  );
}

/** Sends a real event (`POST /events`) from the dashboard, e.g. to test a
 * trigger. */
export function trackEvent(body: TrackEventBody) {
  return unwrap<{
    eventId: string;
    contactId: string;
    duplicate: boolean;
    contactCreated: boolean;
  }>(client.events.track({ body }));
}

// ---- Segments --------------------------------------------------------------

export interface Segment {
  segmentId: string;
  name: string;
  filter: ContactFilterWithAggregator;
  createdAt: string | null;
  updatedAt: string | null;
}

export function listSegments() {
  return unwrap<Segment[]>(client.segments.list());
}

export function createSegment(input: {
  name: string;
  filter: ContactFilterWithAggregator;
}) {
  const filter = toApiContactFilter(input.filter);
  if (!filter) throw new ApiError(400, "Invalid filter");
  return unwrap<Segment>(
    client.segments.create({ body: { name: input.name, filter } }),
  );
}

export function deleteSegment(segmentId: string) {
  return unwrap<void>(client.segments.remove({ params: { segmentId } }));
}

// ---- Tags ----------------------------------------------------------------

export async function listTags() {
  return (await unwrap<{ items: TagSummary[] }>(client.tags.list())).items;
}

export function getTagReferences(tag: string) {
  return unwrap<TagReferences>(client.tags.references({ params: { tag } }));
}

export function renameTag(tag: string, name: string) {
  return unwrap<RenameTagResult>(
    client.tags.rename({ params: { tag }, body: { name } }),
  );
}

export function deleteTag(tag: string) {
  return unwrap<DeleteTagResult>(client.tags.remove({ params: { tag } }));
}

// ---- Media --------------------------------------------------------------

export function listMedia(
  params: { query?: string; page?: number; pageSize?: number } = {},
) {
  return unwrap<Paginated<Media>>(
    client.media.list({
      query: {
        query: params.query,
        page: params.page,
        pageSize: params.pageSize,
      },
    }),
  );
}

export function getMedia(mediaId: string) {
  return unwrap<Media>(client.media.get({ params: { mediaId } }));
}

export function updateMediaMetadata(
  mediaId: string,
  patch: { alt?: string | null; caption?: string | null },
) {
  return unwrap<Media>(client.media.update({ params: { mediaId }, body: patch }));
}

export function deleteMedia(mediaId: string) {
  return unwrap<void>(client.media.remove({ params: { mediaId } }));
}

export function listMediaReferences(mediaId: string) {
  return unwrap<{ items: MediaReference[] }>(
    client.media.references({ params: { mediaId } }),
  );
}

// ---- Templates -----------------------------------------------------------

export interface SystemTemplate {
  templateId: string;
  title: string;
  description: string;
  purpose: import("@sendlit/api-contract").TemplatePurpose;
  content: Email;
  requiredVariables: string[];
  variableDefinitions?: Array<{
    path: string;
    description: string;
    example: unknown;
  }>;
}

/** Built-in starting templates (Announcement, New user welcome, Upsell
 * products, Newsletter, Blank) offered alongside a team's own templates. */
export function listSystemTemplates(
  purpose?: import("@sendlit/api-contract").TemplatePurpose,
) {
  return unwrap<{ items: SystemTemplate[] }>(
    client.templates.listSystem({ query: { purpose } }),
  ).then((res) => res.items);
}

export function listTemplates(
  purpose?: import("@sendlit/api-contract").TemplatePurpose,
) {
  return unwrap<EmailTemplate[]>(client.templates.list({ query: { purpose } }));
}

export function createTemplate(input: {
  title: string;
  purpose: import("@sendlit/api-contract").TemplatePurpose;
  content: Email;
}) {
  return unwrap<EmailTemplate>(client.templates.create({ body: input as any }));
}

export function duplicateTemplate(
  templateId: string,
  input: {
    title?: string;
  } = {},
) {
  return unwrap<EmailTemplate>(
    client.templates.duplicate({
      params: { templateId },
      body: input,
    }),
  );
}

export function getTemplate(templateId: string) {
  return unwrap<EmailTemplate>(client.templates.get({ params: { templateId } }));
}

export function updateTemplate(
  templateId: string,
  patch: { title?: string; content?: Email },
) {
  return unwrap<EmailTemplate>(
    client.templates.update({ params: { templateId }, body: patch as any }),
  );
}

export function deleteTemplate(templateId: string) {
  return unwrap<void>(client.templates.remove({ params: { templateId } }));
}

// ---- Sequences / broadcasts ----------------------------------------------

export function listSequences(
  type: MailType,
  params: {
    offset?: number;
    itemsPerPage?: number;
    /** Archived broadcasts are left out unless this is `only` or `include`. */
    archived?: "exclude" | "only" | "include";
  } = {},
) {
  return unwrap<Paginated<Sequence>>(
    client.sequences.list({ query: { type, ...params } }),
  );
}

export type DeliverySourceSelection =
  | { type: "organization" }
  | { type: "team"; espId?: string };

export type SendingOption =
  | {
      type: "organization";
      name: string;
      fromName: string | null;
      fromEmail: string | null;
      replyTo: string | null;
      isDefault: boolean;
      available: boolean;
      countsAgainstQuota: true;
    }
  | {
      type: "team";
      espId: string;
      name: string;
      fromName: string | null;
      fromEmail: string | null;
      isDefault: boolean;
      available: boolean;
      countsAgainstQuota: false;
    };

export function createSequence(input: {
  type: MailType;
  templateId: string;
  deliverySource?: DeliverySourceSelection;
}) {
  return unwrap<Sequence>(client.sequences.create({ body: input }));
}

export function getSequence(sequenceId: string) {
  return unwrap<Sequence>(client.sequences.get({ params: { sequenceId } }));
}

export type { ImportContactRow, ImportContactsResult };

/** Imports up to 1000 rows; see the contract's `contacts.import`. */
export function importContacts(body: {
  contacts: ImportContactRow[];
  tags?: string[];
  pending?: "skip" | "unsubscribed";
  source?: string;
  consentConfirmed?: boolean;
}) {
  return unwrap<ImportContactsResult>(client.contacts.import({ body }));
}

/** The team's contacts, or those matching `filter`, as CSV text. */
export function exportContacts(filter?: ContactFilterWithAggregator) {
  const apiFilter = toApiContactFilter(filter);
  return unwrap<string>(
    client.contacts.export({
      query: { filter: apiFilter ? JSON.stringify(apiFilter) : undefined },
    }),
  );
}

export function updateSequence(
  sequenceId: string,
  patch: {
    title?: string;
    triggerType?: string;
    triggerData?: string;
    /** `null` clears it. */
    triggerFilter?: EventPropertyFilter | PropertyChangeFilter | null;
    reentry?: ReentryMode;
    reentryPeriodDays?: number | null;
    filter?: ContactFilterWithAggregator;
    /** `null` clears the exclusion. */
    excludeFilter?: ContactFilterWithAggregator | null;
    emailsOrder?: string[];
    /** `undefined` leaves the current selection unchanged; `null` clears
     * it so the team's default delivery source resolves at start. Only settable while
     * the sequence/broadcast is still `draft` or `paused`. */
    deliverySource?: DeliverySourceSelection | null;
    viewInBrowser?: boolean;
  },
) {
  const { filter, excludeFilter, triggerType, ...rest } = patch;
  return unwrap<Sequence>(
    client.sequences.update({
      params: { sequenceId },
      body: {
        ...rest,
        triggerType: triggerType as TriggerTypeValue | undefined,
        filter: toApiContactFilter(filter),
        ...(excludeFilter !== undefined && {
          excludeFilter:
            excludeFilter && excludeFilter.filters.length > 0
              ? toApiContactFilter(excludeFilter)
              : null,
        }),
      },
    }),
  );
}

export function deleteSequence(sequenceId: string) {
  return unwrap<void>(client.sequences.remove({ params: { sequenceId } }));
}

export function addSequenceEmail(sequenceId: string, templateId: string) {
  return unwrap<Sequence>(
    client.sequences.addEmail({
      params: { sequenceId },
      body: { templateId },
    }),
  );
}

export function updateSequenceEmail(
  sequenceId: string,
  emailId: string,
  patch: {
    subject?: string;
    content?: Email;
    delayInMillis?: number;
    actionType?: string | null;
    actionData?: Record<string, unknown> | null;
    published?: boolean;
  },
) {
  return unwrap<Sequence>(
    client.sequences.updateEmail({
      params: { sequenceId, emailId },
      body: patch as any,
    }),
  );
}

/** Publishes unpublished email changes (all, or `emailIds`). `scope` is for
 * running sequences: whether contacts already in it get them too. */
export function publishSequenceChanges(
  sequenceId: string,
  body: { emailIds?: string[]; scope?: PublishScope } = {},
) {
  return unwrap<Sequence>(
    client.sequences.publishChanges({ params: { sequenceId }, body }),
  );
}

/** Throws away unpublished email changes (all, or `emailIds`). */
export function discardSequenceChanges(sequenceId: string, emailIds?: string[]) {
  return unwrap<Sequence>(
    client.sequences.discardChanges({ params: { sequenceId }, body: { emailIds } }),
  );
}

/** The versions an email was published with, live one first. */
export async function listSequenceEmailVersions(sequenceId: string, emailId: string) {
  const { items } = await unwrap<{ items: SequenceEmailVersion[] }>(
    client.sequences.emailVersions({ params: { sequenceId, emailId } }),
  );
  return items;
}

/** Loads an earlier published version into the email's draft. */
export function restoreSequenceEmailVersion(
  sequenceId: string,
  emailId: string,
  versionId: string,
) {
  return unwrap<Sequence>(
    client.sequences.restoreEmailVersion({
      params: { sequenceId, emailId, versionId },
    }),
  );
}

export type { ContactEvent, EventDefinitionDetail, PublishScope, SequenceEmailVersion };

export interface SequenceEmailTestResult {
  /** Event-triggered sequences: where `{{ event.* }}` came from. */
  eventSample?: "last_event" | "none";
  sent: string[];
  skipped: { email: string; reason: "suppressed" }[];
  lastTestSentAt: string | null;
}

/** Sends a `[Test]` copy of one email; `to` defaults to the signed-in user. */
export function sendSequenceEmailTest(
  sequenceId: string,
  emailId: string,
  to?: string[],
) {
  return unwrap<SequenceEmailTestResult>(
    client.sequences.sendEmailTest({
      params: { sequenceId, emailId },
      body: { to: to?.length ? to : undefined },
    }),
  );
}

export function deleteSequenceEmail(sequenceId: string, emailId: string) {
  return unwrap<Sequence>(
    client.sequences.removeEmail({ params: { sequenceId, emailId } }),
  );
}

export function startSequence(sequenceId: string) {
  return unwrap<Sequence>(client.sequences.start({ params: { sequenceId } }));
}

export function pauseSequence(sequenceId: string) {
  return unwrap<Sequence>(client.sequences.pause({ params: { sequenceId } }));
}

/** Hides a sent broadcast from the list and the web archive, keeping its report. */
export function archiveBroadcast(sequenceId: string) {
  return unwrap<Sequence>(client.sequences.archive({ params: { sequenceId } }));
}

export function unarchiveBroadcast(sequenceId: string) {
  return unwrap<Sequence>(client.sequences.unarchive({ params: { sequenceId } }));
}

/** Enrolled contacts and sent emails a delete would remove, and any blocker. */
export function getSequenceDeletionPreview(sequenceId: string) {
  return unwrap<SequenceDeletionPreview>(
    client.sequences.deletionPreview({ params: { sequenceId } }),
  );
}

export function getSequenceStats(sequenceId: string) {
  return unwrap<SequenceStats>(client.sequences.stats({ params: { sequenceId } }));
}

/** Contacts waiting for each email of a sequence, and when the next is due. */
export function getSequenceSchedule(sequenceId: string) {
  return unwrap<SequenceSchedule>(
    client.sequences.schedule({ params: { sequenceId } }),
  );
}

/** The contacts whose next email in a sequence is `emailId`, soonest first. */
export function listWaitingContacts(
  sequenceId: string,
  emailId: string,
  { after, limit = 20, q }: { after?: string; limit?: number; q?: string } = {},
) {
  return unwrap<WaitingContactsPage>(
    client.sequences.waitingContacts({
      params: { sequenceId, emailId },
      query: { after, limit, q: q || undefined },
    }),
  );
}

/** The sends of a broadcast or sequence, e.g. the recipients who bounced. */
export function listSequenceDeliveries(
  sequenceId: string,
  {
    outcome,
    page = 1,
    itemsPerPage = 20,
  }: {
    outcome?: SequenceDeliveryOutcomeFilter;
    page?: number;
    itemsPerPage?: number;
  } = {},
) {
  return unwrap<SequenceDeliveriesPage>(
    client.sequences.deliveries({
      params: { sequenceId },
      query: { outcome, offset: page, itemsPerPage },
    }),
  );
}

export interface Overview {
  activeSequences: number;
  ongoingContacts: number;
  scheduledBroadcasts: number;
  mail: { sent: number; queued: number; failed: number; bounced: number };
  quota: {
    dailyUsed: number;
    dailyLimit: number;
    monthlyUsed: number;
    monthlyLimit: number;
  };
}
export function getOverview(rangeDays = 7) {
  return unwrap<Overview>(client.overview.get({ query: { rangeDays } }));
}

// ---- ESP (email sending provider) ----------------------------------------

export type EspProvider =
  | "smtp"
  | "sendgrid"
  | "mailgun"
  | "postmark"
  | "ses"
  | "resend";

export interface EspConfig {
  espId: string;
  name: string;
  provider: EspProvider;
  /** `api_key`: SendLit runs the SMTP connection from the provider's key. */
  connectionType: "smtp" | "api_key";
  host: string;
  port: number;
  secure: boolean;
  username: string | null;
  hasPassword: boolean;
  /** Organization ESPs: a provider API credential is stored (SES only). */
  hasManagementCredentials?: boolean;
  fromName: string | null;
  fromEmail: string | null;
  replyTo?: string | null;
  maxSendRate?: number | null;
  dailySendLimit?: number | null;
  /** Marketing sends today (UTC), when `dailySendLimit` or a warm-up is set. */
  sentToday?: number | null;
  /** Automatic warm-up, while one is set up. */
  warmup?: EspWarmup | null;
  lastTestedAt: string | null;
  lastTestStatus: "success" | "failed" | null;
  lastTestError: string | null;
  status: "draft" | "active" | "suspended" | "draining" | "retired";
  secretVersion: number;
  activatedAt: string | null;
  drainUntil: string | null;
  retiredAt: string | null;
  updatedAt: string;
}

export interface EspConnectionInput {
  provider: EspProvider;
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  /** Omit to keep the existing secret unchanged; send "" to clear it. */
  password?: string;
  fromName?: string;
  fromEmail?: string;
  /** "" clears it. */
  replyTo?: string;
  /** Messages per second; `null` uses the provider default. */
  maxSendRate?: number | null;
  /** Daily marketing send cap; `null` removes it. */
  dailySendLimit?: number | null;
  /** Automatic warm-up target per day; `null` turns warm-up off. */
  warmupTargetDailyVolume?: number | null;
}

export type { EspWarmup };

// ---- ESP collection (multiple user-managed ESPs per team) -----------------

export function listEsps() {
  return unwrap<{ items: EspConfig[] }>(client.settings.esps.list());
}

/** All sources available to the active team. Shared organization ESPs are
 * deliberately redacted and expose only safe sender metadata. */
export function listSendingOptions() {
  return unwrap<{ items: SendingOption[] }>(client.delivery.sendingOptions());
}

export function createEsp(input: EspConnectionInput & { name: string }) {
  return unwrap<EspConfig>(client.settings.esps.create({ body: input }));
}

export function getEsp(espId: string) {
  return unwrap<EspConfig>(client.settings.esps.get({ params: { espId } }));
}

export function updateEsp(
  espId: string,
  patch: Partial<EspConnectionInput> & {
    name?: string;
  },
) {
  return unwrap<EspConfig>(
    client.settings.esps.update({ params: { espId }, body: patch }),
  );
}

export type { ConnectEspInput, EspKeyCredentials, EspSetupResult };

export type ConnectedEsp = { esp: EspConfig; setup: EspSetupResult };

/** Creates an ESP from a provider API key and sets it up at the provider. */
export function connectEsp(input: ConnectEspInput) {
  return unwrap<ConnectedEsp>(client.settings.esps.connect({ body: input }));
}

/** Replaces an ESP's API key, or moves an SMTP ESP to one. */
export function replaceEspKey(espId: string, credentials: EspKeyCredentials) {
  return unwrap<ConnectedEsp>(
    client.settings.esps.replaceKey({ params: { espId }, body: { credentials } }),
  );
}

/** Whether SendLit could add the domain's DNS records itself. */
export async function hasRoute53Dns(domain: string): Promise<boolean> {
  const { host } = await unwrap<{ host: "route53" | null }>(
    client.settings.esps.dnsHost({ query: { domain } }),
  );
  return host === "route53";
}

export function runEspSetup(espId: string, input: RunEspSetupInput = {}) {
  return unwrap<EspSetupResult>(
    client.settings.esps.setup({ params: { espId }, body: input }),
  );
}

export function getTeamDeliverySettings() {
  return unwrap<{
    defaultSource: "organization" | "team" | null;
    defaultTeamEspId: string | null;
  }>(client.delivery.getSettings());
}

export function setTeamEspAsDefault(espId: string) {
  return unwrap(
    client.delivery.updateSettings({
      body: { deliverySource: { type: "team", espId } },
    }),
  );
}

/** Throws `ApiError(409, ...)` when the ESP is referenced by an
 * active/paused sequence or a queued transactional email. */
export function deleteEsp(espId: string) {
  return unwrap<void>(client.settings.esps.remove({ params: { espId } }));
}

export function testEsp(espId: string, to?: string) {
  return unwrap<{ success: boolean; error?: string }>(
    client.settings.esps.test({ params: { espId }, body: { to } }),
  );
}

export type { DomainAuthentication };

export function checkEspDomainAuthentication(espId: string, dkimSelector?: string) {
  return unwrap<DomainAuthentication>(
    client.settings.esps.domainAuthentication({
      params: { espId },
      query: dkimSelector ? { dkimSelector } : {},
    }),
  );
}

export function activateEsp(espId: string) {
  return unwrap<EspConfig>(client.settings.esps.activate({ params: { espId } }));
}

/** Retires a team ESP now: it stops sending and keeps its delivery history. */
export function retireEsp(espId: string) {
  return unwrap<EspConfig>(
    client.settings.esps.retire({ params: { espId }, body: { transition: "cancel" } }),
  );
}

// ---- Bounce/complaint delivery feedback ------------------------------------

/** Providers with a reviewed webhook adapter — see
 * `docs/bounces-and-complaints.md`. Only these can configure feedback. */
export const feedbackCapableProviders: EspProvider[] = [
  "resend",
  "postmark",
  "sendgrid",
  "mailgun",
  "ses",
];

export type FeedbackConnectionStatus =
  | "pending"
  | "healthy"
  | "stale"
  | "error"
  | "retiring"
  | "disabled";

export interface FeedbackConnection {
  connectionId: string;
  espId: string;
  provider: string;
  webhookUrl: string;
  hasCredential: boolean;
  /** SES only: the SNS topic this connection accepts messages from. */
  expectedTopicArn?: string | null;
  /** SES only: when SendLit confirmed the SNS subscription. */
  subscriptionConfirmedAt?: string | null;
  status: FeedbackConnectionStatus;
  lastReceivedAt?: string | null;
  lastVerifiedAt?: string | null;
  lastErrorCode?: string | null;
}

/** `credential` for every provider except SES, which takes the SNS
 * `expectedTopicArn` instead. */
export interface FeedbackConnectionInput {
  credential?: string;
  expectedTopicArn?: string;
}

/** SendLit Cloud's rule that each ESP needs a healthy feedback connection
 * once the organization has sent `requiredAfterSends` emails. */
export interface FeedbackRequirement {
  required: boolean;
  requiredAfterSends: number;
  sentSoFar: number;
}

export function getFeedbackRequirement() {
  return unwrap<FeedbackRequirement>(client.feedback.requirement());
}

export function getEspFeedback(espId: string) {
  return unwrap<FeedbackConnection | null>(client.feedback.get({ params: { espId } }));
}

export function upsertEspFeedback(espId: string, input: FeedbackConnectionInput) {
  return unwrap<FeedbackConnection>(
    client.feedback.upsert({ params: { espId }, body: input }),
  );
}

export function rotateEspFeedback(espId: string, input: FeedbackConnectionInput) {
  return unwrap<FeedbackConnection>(
    client.feedback.rotate({ params: { espId }, body: input }),
  );
}

export function testEspFeedback(espId: string) {
  return unwrap<{ success: boolean; error?: string }>(
    client.feedback.test({ params: { espId } }),
  );
}

export function deleteEspFeedback(espId: string) {
  return unwrap<void>(client.feedback.remove({ params: { espId } }));
}

// ---- Organizations --------------------------------------------------------

/** Organization administration is intentionally separate from the selected
 * team. These calls still go through the session-cookie BFF, so organization
 * keys and ESP credentials never enter browser storage. */
async function organizationRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const csrf =
    typeof document !== "undefined"
      ? document.cookie.match(/(?:^|;\s*)sendlit_csrf=([^;]+)/)?.[1]
      : undefined;
  const response = await fetch(`/api/proxy${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(csrf ? { "X-Sendlit-CSRF": decodeURIComponent(csrf) } : {}),
      ...init.headers,
    },
  });
  if (response.ok) {
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  if (response.status === 401 && typeof window !== "undefined") {
    // Step-up auth for billing, not a dead session. Keep the dashboard
    // signed in and let the billing dialog show the error.
    if (body?.error === "recent_authentication_required") {
      throw new ApiError(401, "recent_authentication_required");
    }
    window.location.href = "/login";
    return new Promise<T>(() => {});
  }
  throw new ApiError(
    response.status,
    body?.error || `Request failed (${response.status})`,
  );
}

type BillingAction =
  | "organization_checkout"
  | "checkout"
  | "portal"
  | "plan_change"
  | "cancellation"
  | "organization_close"
  | "pending_hide";

/** Sensitive billing writes use a short-lived, single-use token bound to the
 * current human session, action, and target organization. */
async function billingActionRequest<T>(
  action: BillingAction,
  target: string,
  path: string,
  init: RequestInit,
): Promise<T> {
  const authorization = await organizationRequest<{
    token: string;
    expiresAt: string;
  }>("/billing/action-token", {
    method: "POST",
    body: JSON.stringify({ action, target }),
  });
  return organizationRequest<T>(path, {
    ...init,
    headers: {
      ...init.headers,
      "X-Sendlit-Billing-Action-Token": authorization.token,
    },
  });
}

export interface Organization {
  organizationId: string;
  name: string;
  status: "pending_payment" | "active" | "suspended" | "abandoned" | "closed";
  /** The signed-in user's role; present when listing organizations. */
  role?: "owner" | "admin" | "member";
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationTeam {
  teamId: string;
  name: string;
  status: "active" | "sending_suspended" | "archived";
  externalId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  viewerIsMember?: boolean;
}

export interface OrganizationMember {
  userId: string;
  email: string;
  name: string;
  image: string | null;
  role: "owner" | "admin" | "member";
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationUsageWindow {
  limit: number | null;
  accepted: number;
  reserved: number;
  remaining: number | null;
  resetsAt: string;
}

export interface OrganizationUsage {
  day: OrganizationUsageWindow;
  month: OrganizationUsageWindow;
}

export type OrganizationMailActivityRangeDays = 1 | 3 | 7 | 30;

export interface OrganizationMailCounts {
  sent: number;
  queued: number;
  failed: number;
  bounced: number;
  complained: number;
}

export interface TeamHealth {
  status: "normal" | "warned" | "marketing_paused" | "all_paused";
  reason: string | null;
  scope: "team" | "shared_mailbox" | null;
  last7Days: { sent: number; bounced: number; complained: number };
}

export interface OrganizationMailActivityTeam {
  teamId: string;
  name: string;
  status: OrganizationTeam["status"];
  externalId: string | null;
  mail: OrganizationMailCounts;
  health: TeamHealth;
  /** Shared-mailbox quota; null when the team has no active grant. */
  quota: OrganizationUsage | null;
}

export interface OrganizationMailActivity {
  rangeDays: OrganizationMailActivityRangeDays;
  totals: OrganizationMailCounts;
  teams: OrganizationMailActivityTeam[];
}

export interface OrganizationEnterTeamResult {
  teamId: string;
  role: "admin" | "member";
  created: boolean;
}

export interface OrganizationAuditEvent {
  action: string;
  actorType: "user" | "organization_key" | "team_key" | "system";
  teamId: string | null;
  espId: string | null;
  grantId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface OrganizationApiKey {
  keyId: string;
  name: string;
  keyPrefix: string;
  scopes: OrganizationApiKeyScope[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  managedByConfiguration: boolean;
}

export interface CreatedOrganizationApiKey extends OrganizationApiKey {
  key: string;
}

export type OrganizationApiKeyScope =
  | "organization:read"
  | "delivery:read"
  | "delivery:manage"
  | "teams:provision"
  | "teams:read"
  | "teams:manage"
  | "teams:purge"
  | "teams:keys"
  | "esps:read"
  | "esps:manage"
  | "grants:manage"
  | "usage:read";

export interface OrganizationEspGrant {
  grantId: string;
  teamId: string;
  espId: string;
  status: "active" | "draining" | "suspended" | "revoked";
  drainUntil: string | null;
  fromName: string | null;
  replyTo: string | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  fromEmail?: string | null;
  sendingDomain?: {
    domain: string;
    status: TeamSendingDomain["status"];
    inUse: boolean;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamSendingDomainRecord {
  type: "CNAME" | "TXT" | "MX";
  name: string;
  value: string;
  purpose: "dkim" | "dmarc" | "spf" | "return_path";
  present?: boolean;
}

export interface TeamSendingDomain {
  domain: string;
  fromEmail: string | null;
  status: "pending" | "verified" | "failing";
  dkim: "pending" | "verified" | "failed";
  dmarc: "pass" | "missing";
  inUse: boolean;
  records: TeamSendingDomainRecord[];
  verifiedAt: string | null;
  failingSince: string | null;
  graceEndsAt: string | null;
  lastCheckedAt: string | null;
}

export interface OrganizationDeliveryPolicy {
  defaultEspId: string | null;
  autoGrantDefaultEsp: boolean;
  defaultDailyLimit: number | null;
  defaultMonthlyLimit: number | null;
  aggregateDailyLimit: number | null;
  aggregateMonthlyLimit: number | null;
  teamEspEnabledByDefault: boolean;
  teamCanChangeDefault: boolean;
  requireTeamSendingDomain: "off" | "marketing" | "all";
  sharedDomainMonthlyLimit: number | null;
  updatedAt: string;
}

export function listOrganizations() {
  return organizationRequest<{
    items: Organization[];
    ownsFreeOrganization: boolean;
  }>("/organizations");
}

export function abandonPendingOrganization(organizationId: string) {
  return billingActionRequest<void>(
    "pending_hide",
    organizationId,
    `/organizations/${organizationId}/abandon`,
    { method: "POST" },
  );
}

/** Deletes (closes) an organization. Owner only; fails with
 * `active_subscription_exists` while a paid subscription is running. */
export function deleteOrganization(organizationId: string) {
  return billingActionRequest<void>(
    "organization_close",
    organizationId,
    `/organizations/${organizationId}`,
    { method: "DELETE" },
  );
}

// ---- Account --------------------------------------------------------------

export type { AccountDeletionOrganization, AccountDeletionPreview };

/** What deleting the account does to each organization, and what blocks it. */
export function getAccountDeletion() {
  return organizationRequest<AccountDeletionPreview>("/account/deletion");
}

/** Emails the code `deleteAccount` needs. */
export function sendAccountDeletionCode() {
  return organizationRequest<void>("/account/deletion/code", { method: "POST" });
}

/** Deletes the signed-in account (ADR 0009). Fails with `email_mismatch`,
 * `invalid_code` or `account_deletion_blocked`. */
export function deleteAccount(email: string, code: string) {
  return organizationRequest<void>("/account/deletion", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
}

export function createOrganization(name: string) {
  return organizationRequest<Organization>("/organizations", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export function createPaidOrganizationBillingCheckout(input: {
  organizationName: string;
  teamName: string;
  plan: PaidPlan;
  interval: "month" | "year";
  catalogRevision: number;
}) {
  return billingActionRequest<{
    organizationId: string;
    checkoutUrl: string;
    expiresAt: string;
  }>("organization_checkout", "new", "/billing/organization-checkouts", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface SendingDomain {
  domainId: string;
  domain: string;
  status: "pending" | "verified" | "revoked" | "failed";
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  challengeToken: string | null;
  challengeRecordName: string | null;
  challengeRecordValue: string | null;
}

export function listOrganizationSendingDomains(organizationId: string) {
  return organizationRequest<{ items: SendingDomain[] }>(
    `/organizations/${organizationId}/sending-domains`,
  );
}

export function createOrganizationSendingDomain(
  organizationId: string,
  domain: string,
) {
  return organizationRequest<SendingDomain>(
    `/organizations/${organizationId}/sending-domains`,
    { method: "POST", body: JSON.stringify({ domain }) },
  );
}

export function verifyOrganizationSendingDomain(
  organizationId: string,
  domainId: string,
) {
  return organizationRequest<SendingDomain>(
    `/organizations/${organizationId}/sending-domains/${domainId}/verify`,
    { method: "POST" },
  );
}

export function revokeOrganizationSendingDomain(
  organizationId: string,
  domainId: string,
) {
  return organizationRequest<void>(
    `/organizations/${organizationId}/sending-domains/${domainId}`,
    { method: "DELETE" },
  );
}

export function updateOrganization(organizationId: string, name: string) {
  return organizationRequest<Organization>(`/organizations/${organizationId}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export function listOrganizationMembers(organizationId: string) {
  return organizationRequest<{ items: OrganizationMember[] }>(
    `/organizations/${organizationId}/members`,
  );
}

export function addOrganizationMember(
  organizationId: string,
  input: { email: string; role: OrganizationMember["role"] },
) {
  return organizationRequest<OrganizationMember>(
    `/organizations/${organizationId}/members`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function updateOrganizationMember(
  organizationId: string,
  userId: string,
  role: OrganizationMember["role"],
) {
  return organizationRequest<OrganizationMember>(
    `/organizations/${organizationId}/members/${userId}`,
    { method: "PATCH", body: JSON.stringify({ role }) },
  );
}

export function removeOrganizationMember(organizationId: string, userId: string) {
  return organizationRequest<void>(
    `/organizations/${organizationId}/members/${userId}`,
    { method: "DELETE" },
  );
}

export function listOrganizationTeams(organizationId: string) {
  return organizationRequest<{ items: OrganizationTeam[] }>(
    `/organizations/${organizationId}/teams`,
  );
}

export function getOrganizationDeliveryPolicy(organizationId: string) {
  return organizationRequest<OrganizationDeliveryPolicy>(
    `/organizations/${organizationId}/delivery-policy`,
  );
}

export function updateOrganizationDeliveryPolicy(
  organizationId: string,
  input: Partial<
    Pick<
      OrganizationDeliveryPolicy,
      | "defaultEspId"
      | "autoGrantDefaultEsp"
      | "defaultDailyLimit"
      | "defaultMonthlyLimit"
      | "aggregateDailyLimit"
      | "aggregateMonthlyLimit"
      | "teamEspEnabledByDefault"
      | "teamCanChangeDefault"
      | "requireTeamSendingDomain"
      | "sharedDomainMonthlyLimit"
    >
  >,
) {
  return organizationRequest<OrganizationDeliveryPolicy>(
    `/organizations/${organizationId}/delivery-policy`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

export function getOrganizationUsage(organizationId: string) {
  return organizationRequest<OrganizationUsage>(
    `/organizations/${organizationId}/usage`,
  );
}

export function getOrganizationMailActivity(
  organizationId: string,
  rangeDays: OrganizationMailActivityRangeDays = 7,
) {
  return organizationRequest<OrganizationMailActivity>(
    `/organizations/${organizationId}/mail-activity?rangeDays=${rangeDays}`,
  );
}

export function enterOrganizationTeam(organizationId: string, teamId: string) {
  return organizationRequest<OrganizationEnterTeamResult>(
    `/organizations/${organizationId}/teams/${teamId}/enter`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

export function listOrganizationAuditEvents(organizationId: string) {
  return organizationRequest<{ items: OrganizationAuditEvent[] }>(
    `/organizations/${organizationId}/audit-events`,
  );
}

export function createOrganizationTeam(organizationId: string, name: string) {
  return organizationRequest<OrganizationTeam>(
    `/organizations/${organizationId}/teams`,
    { method: "POST", body: JSON.stringify({ name }) },
  );
}

export function renameOrganizationTeam(
  organizationId: string,
  teamId: string,
  name: string,
) {
  return organizationRequest<OrganizationTeam>(
    `/organizations/${organizationId}/teams/${teamId}`,
    { method: "PATCH", body: JSON.stringify({ name }) },
  );
}

export function archiveOrganizationTeam(organizationId: string, teamId: string) {
  return organizationRequest<void>(`/organizations/${organizationId}/teams/${teamId}`, {
    method: "DELETE",
  });
}

export function listOrganizationEsps(organizationId: string) {
  return organizationRequest<{ items: EspConfig[] }>(
    `/organizations/${organizationId}/esps`,
  );
}

export function createOrganizationEsp(
  organizationId: string,
  input: EspConnectionInput & { name: string },
) {
  return organizationRequest<EspConfig>(`/organizations/${organizationId}/esps`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function connectOrganizationEsp(organizationId: string, input: ConnectEspInput) {
  return organizationRequest<ConnectedEsp>(
    `/organizations/${organizationId}/esps/connect`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function replaceOrganizationEspKey(
  organizationId: string,
  espId: string,
  credentials: EspKeyCredentials,
) {
  return organizationRequest<ConnectedEsp>(
    `/organizations/${organizationId}/esps/${espId}/key`,
    { method: "PUT", body: JSON.stringify({ credentials }) },
  );
}

export function runOrganizationEspSetup(
  organizationId: string,
  espId: string,
  input: RunEspSetupInput = {},
) {
  return organizationRequest<EspSetupResult>(
    `/organizations/${organizationId}/esps/${espId}/setup`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function updateOrganizationEsp(
  organizationId: string,
  espId: string,
  input: Partial<EspConnectionInput> & { name?: string },
) {
  return organizationRequest<EspConfig>(
    `/organizations/${organizationId}/esps/${espId}`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export function testOrganizationEsp(
  organizationId: string,
  espId: string,
  to?: string,
) {
  return organizationRequest<{ success: boolean; error?: string }>(
    `/organizations/${organizationId}/esps/${espId}/test`,
    { method: "POST", body: JSON.stringify({ to }) },
  );
}

export function activateOrganizationEsp(organizationId: string, espId: string) {
  return organizationRequest<EspConfig>(
    `/organizations/${organizationId}/esps/${espId}/activate`,
    { method: "POST" },
  );
}

export function suspendOrganizationEsp(organizationId: string, espId: string) {
  return organizationRequest<EspConfig>(
    `/organizations/${organizationId}/esps/${espId}/suspend`,
    { method: "POST" },
  );
}

export function resumeOrganizationEsp(organizationId: string, espId: string) {
  return organizationRequest<EspConfig>(
    `/organizations/${organizationId}/esps/${espId}/resume`,
    { method: "POST" },
  );
}

export function retireOrganizationEsp(
  organizationId: string,
  espId: string,
  input: { transition: "drain"; drainUntil?: string } | { transition: "cancel" },
) {
  return organizationRequest<EspConfig>(
    `/organizations/${organizationId}/esps/${espId}/retire`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function deleteOrganizationEsp(organizationId: string, espId: string) {
  return organizationRequest<void>(`/organizations/${organizationId}/esps/${espId}`, {
    method: "DELETE",
  });
}

export function getOrganizationEspFeedback(organizationId: string, espId: string) {
  return organizationRequest<FeedbackConnection | null>(
    `/organizations/${organizationId}/esps/${espId}/feedback`,
  );
}

export function upsertOrganizationEspFeedback(
  organizationId: string,
  espId: string,
  input: FeedbackConnectionInput,
) {
  return organizationRequest<FeedbackConnection>(
    `/organizations/${organizationId}/esps/${espId}/feedback`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

export function testOrganizationEspFeedback(organizationId: string, espId: string) {
  return organizationRequest<{ success: boolean; error?: string }>(
    `/organizations/${organizationId}/esps/${espId}/feedback/test`,
    { method: "POST" },
  );
}

export function deleteOrganizationEspFeedback(organizationId: string, espId: string) {
  return organizationRequest<void>(
    `/organizations/${organizationId}/esps/${espId}/feedback`,
    { method: "DELETE" },
  );
}

export function listOrganizationKeys(organizationId: string) {
  return organizationRequest<{ items: OrganizationApiKey[] }>(
    `/organizations/${organizationId}/keys`,
  );
}

export function createOrganizationKey(
  organizationId: string,
  input: {
    name: string;
    scopes: OrganizationApiKeyScope[];
    expiresAt?: string | null;
  },
) {
  return organizationRequest<CreatedOrganizationApiKey>(
    `/organizations/${organizationId}/keys`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function updateOrganizationKey(
  organizationId: string,
  keyId: string,
  input: { name?: string; scopes?: OrganizationApiKeyScope[] },
) {
  return organizationRequest<OrganizationApiKey>(
    `/organizations/${organizationId}/keys/${keyId}`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export function revokeOrganizationKey(organizationId: string, keyId: string) {
  return organizationRequest<void>(`/organizations/${organizationId}/keys/${keyId}`, {
    method: "DELETE",
  });
}

export function getTeamSendingDomain(organizationId: string, teamId: string) {
  return organizationRequest<TeamSendingDomain | null>(
    `/organizations/${organizationId}/teams/${teamId}/sending-domain`,
  );
}

export function setTeamSendingDomain(
  organizationId: string,
  teamId: string,
  fromEmail: string,
) {
  return organizationRequest<TeamSendingDomain>(
    `/organizations/${organizationId}/teams/${teamId}/sending-domain`,
    { method: "PUT", body: JSON.stringify({ fromEmail }) },
  );
}

export function removeTeamSendingDomain(organizationId: string, teamId: string) {
  return organizationRequest<void>(
    `/organizations/${organizationId}/teams/${teamId}/sending-domain`,
    { method: "DELETE" },
  );
}

export function setOrganizationEspManagementCredentials(
  organizationId: string,
  espId: string,
  input: { accessKeyId: string; secretAccessKey: string; region?: string },
) {
  return organizationRequest<EspConfig>(
    `/organizations/${organizationId}/esps/${espId}/management-credentials`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

export function removeOrganizationEspManagementCredentials(
  organizationId: string,
  espId: string,
) {
  return organizationRequest<EspConfig>(
    `/organizations/${organizationId}/esps/${espId}/management-credentials`,
    { method: "DELETE" },
  );
}

export function getOrganizationEspGrant(organizationId: string, teamId: string) {
  return organizationRequest<OrganizationEspGrant | null>(
    `/organizations/${organizationId}/teams/${teamId}/esp-grant`,
  );
}

export function upsertOrganizationEspGrant(
  organizationId: string,
  teamId: string,
  input: {
    espId: string;
    fromName?: string | null;
    replyTo?: string | null;
    dailyLimit?: number | null;
    monthlyLimit?: number | null;
    makeDefault?: boolean;
  },
) {
  return organizationRequest<OrganizationEspGrant>(
    `/organizations/${organizationId}/teams/${teamId}/esp-grant`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

export function transitionOrganizationEspGrant(
  organizationId: string,
  teamId: string,
  input:
    | { action: "suspend" }
    | { action: "resume" }
    | { action: "drain"; drainUntil?: string }
    | { action: "cancel" },
) {
  return organizationRequest<OrganizationEspGrant>(
    `/organizations/${organizationId}/teams/${teamId}/esp-grant/transition`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

// ---- Billing --------------------------------------------------------------

export interface BillingOffer {
  catalogKey: BillingCatalogKey;
  plan: PaidPlan;
  interval: "month" | "year";
  currency: string;
  amountMinor: number;
  trialDays: number;
}

/** What a paid plan includes, as reported by the API. */
export interface BillingPlanFeatures {
  plan: PaidPlan;
  teamsLimit: number | null;
  monthlySendsLimit: number | null;
  marketingBranding: boolean;
  sharedOrganizationMailbox: boolean;
  provisioning: boolean;
  organizationApiKeys: boolean;
}

export interface BillingCatalog {
  catalogRevision: number | null;
  currency: string | null;
  offers: BillingOffer[];
  plans?: BillingPlanFeatures[];
  checkoutAvailable: boolean;
}

export type OrganizationPaymentStatus =
  | "free"
  | "checkout_pending"
  | "trialing"
  | "active"
  | "past_due"
  | "cancel_at_period_end"
  | "cancelled"
  | "expired";

export interface OrganizationPlanUsage {
  plan: BillingPlan;
  paymentStatus: OrganizationPaymentStatus;
  teams: number;
  subscribedContacts: number;
  monthlySends: number;
  monthlySendsReserved: number;
  bucketStartsAt: string;
  bucketEndsAt: string;
  teamsLimit: number | null;
  subscribedContactsLimit: number | null;
  monthlySendsLimit: number | null;
}

export interface OrganizationEntitlements {
  teamsLimit: number | null;
  subscribedContactsLimit: number | null;
  monthlySendsLimit: number | null;
  sharedOrganizationMailbox: boolean;
  provisioning: boolean;
  organizationApiKeys: boolean;
  marketingBranding: boolean;
}

export interface OrganizationBilling {
  plan: BillingPlan;
  billingInterval: "month" | "year" | null;
  paymentStatus: OrganizationPaymentStatus;
  trialEndsAt: string | null;
  currentPeriodEndsAt: string | null;
  /** When paid access ends if the subscription is not renewed. With
   * `cancelAtPeriodEnd`, this is the "access until" date. */
  paidThroughAt: string | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: string | null;
  canManageBilling: boolean;
  entitlements: OrganizationEntitlements;
  usage: OrganizationPlanUsage;
  pendingPlanChange: {
    changeId: string;
    targetPlan: PaidPlan;
    targetInterval: "month" | "year";
    effectiveAt: "immediately" | "next_billing_date";
  } | null;
  /** The latest plan change, when its payment failed in the last week. */
  failedPlanChange: {
    changeId: string;
    targetPlan: PaidPlan;
    targetInterval: "month" | "year";
    failedAt: string;
  } | null;
}

export function getBillingCatalog() {
  return organizationRequest<BillingCatalog>("/billing/catalog");
}

export function getOrganizationBilling(organizationId: string) {
  return organizationRequest<OrganizationBilling>(
    `/organizations/${organizationId}/billing`,
  );
}

export function createOrganizationBillingCheckout(
  organizationId: string,
  input: {
    plan: PaidPlan;
    interval: "month" | "year";
    catalogRevision: number;
  },
) {
  return billingActionRequest<{ checkoutUrl: string; expiresAt: string }>(
    "checkout",
    organizationId,
    `/organizations/${organizationId}/billing/checkout`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function createOrganizationBillingPortal(organizationId: string) {
  return billingActionRequest<{ portalUrl: string }>(
    "portal",
    organizationId,
    `/organizations/${organizationId}/billing/portal`,
    { method: "POST" },
  );
}

export interface OrganizationCancellationResult {
  accepted: true;
  subscriptionId: string;
}

/** Schedules cancellation at the end of the paid period. Idempotent. */
export function cancelOrganizationSubscription(organizationId: string) {
  return billingActionRequest<OrganizationCancellationResult>(
    "cancellation",
    organizationId,
    `/organizations/${organizationId}/billing/cancel`,
    { method: "POST" },
  );
}

/** Clears a scheduled cancellation before the paid period ends. Idempotent. */
export function resumeOrganizationSubscription(organizationId: string) {
  return billingActionRequest<OrganizationCancellationResult>(
    "cancellation",
    organizationId,
    `/organizations/${organizationId}/billing/resume`,
    { method: "POST" },
  );
}

export interface OrganizationPlanChange {
  changeId: string;
  status: "pending" | "succeeded" | "failed" | "conflicted";
  targetPlan: PaidPlan;
  targetInterval: "month" | "year";
  effectiveAt: "immediately" | "next_billing_date";
  paymentUrl: string | null;
  completedAt: string | null;
  failureReason: "payment_failed" | "cancelled" | "rejected" | null;
}

export interface BillingDiscount {
  code: string;
  type: "percentage" | "flat";
  /** Basis points for `percentage` (1000 = 10%), minor units for `flat`. */
  amount: number;
  cyclesRemaining: number | null;
}

export interface OrganizationPlanChangeQuote {
  targetPlan: PaidPlan;
  targetInterval: "month" | "year";
  effectiveAt: "immediately" | "next_billing_date";
  currency: string;
  amountDueNowMinor: number;
  taxDueNowMinor: number | null;
  recurringAmountMinor: number | null;
  nextBillingAt: string | null;
  currentDiscounts: BillingDiscount[];
  newDiscounts: BillingDiscount[];
  discountsRemoved: boolean;
}

/** Prices a plan change with the payment provider. Changes nothing. */
export function previewOrganizationBillingPlanChange(
  organizationId: string,
  input: {
    plan: PaidPlan;
    interval: "month" | "year";
    catalogRevision: number;
    discountCodes?: string[];
  },
) {
  return organizationRequest<OrganizationPlanChangeQuote>(
    `/organizations/${organizationId}/billing/plan-change/preview`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

/** Cancels a pending plan change (scheduled ones, or one whose payment failed). */
export function cancelOrganizationBillingPlanChange(organizationId: string) {
  return billingActionRequest<OrganizationPlanChange>(
    "plan_change",
    organizationId,
    `/organizations/${organizationId}/billing/plan-change/cancel`,
    { method: "POST" },
  );
}

export function createOrganizationBillingPlanChange(
  organizationId: string,
  input: {
    plan: PaidPlan;
    interval: "month" | "year";
    catalogRevision: number;
    idempotencyKey?: string;
    discountCodes?: string[];
    /** The previewed amount due now; refused if the price changed since. */
    expectedAmountDueMinor?: number;
  },
) {
  return billingActionRequest<OrganizationPlanChange>(
    "plan_change",
    organizationId,
    `/organizations/${organizationId}/billing/plan-change`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function getOrganizationBillingPlanChange(
  organizationId: string,
  changeId: string,
) {
  return organizationRequest<OrganizationPlanChange>(
    `/organizations/${organizationId}/billing/plan-changes/${changeId}`,
  );
}

export type DeliveryEventType =
  | "accepted"
  | "delivered"
  | "delayed"
  | "soft_bounce"
  | "hard_bounce"
  | "failed"
  | "complaint"
  | "suppressed"
  | "rejected"
  | "unknown";

export interface DeliveryEvent {
  eventId: string;
  provider: string;
  espId: string | null;
  deliverySourceType: "organization" | "team" | null;
  messageId: string | null;
  recipientEmail: string | null;
  eventType: DeliveryEventType;
  bounceClass?: "permanent" | "transient" | "undetermined" | null;
  reason?: string | null;
  occurredAt: string;
  receivedAt: string;
}

export function listDeliveryEvents(
  params: {
    espId?: string;
    eventType?: DeliveryEventType;
    offset?: number;
    itemsPerPage?: number;
  } = {},
) {
  return unwrap<Paginated<DeliveryEvent>>(
    client.deliveryEvents.list({ query: params }),
  );
}

export type SuppressionReason =
  | "hard_bounce"
  | "complaint"
  | "repeated_soft_bounce"
  | "provider_suppression"
  | "manual";

export interface Suppression {
  suppressionId: string;
  recipientEmail: string | null;
  reason: SuppressionReason;
  active: boolean;
  firstSuppressedAt: string;
  lastSuppressedAt: string;
  releasedAt?: string | null;
  releaseReason?: string | null;
}

export const SUPPRESSION_REASON_LABEL: Record<SuppressionReason, string> = {
  hard_bounce: "Hard bounce",
  complaint: "Spam complaint",
  repeated_soft_bounce: "Repeated soft bounce",
  provider_suppression: "Provider suppression",
  manual: "Manual",
};

const ownerReleasableSuppressionReasons: SuppressionReason[] = [
  "hard_bounce",
  "repeated_soft_bounce",
  "manual",
];

export function isSuppressionOwnerReleasable(reason: SuppressionReason): boolean {
  return ownerReleasableSuppressionReasons.includes(reason);
}

export function listSuppressions(
  params: {
    active?: boolean;
    reason?: SuppressionReason;
    offset?: number;
    itemsPerPage?: number;
  } = {},
) {
  return unwrap<Paginated<Suppression>>(client.suppressions.list({ query: params }));
}

/** Blocks an address for this team (reason `manual`). */
export function addSuppression(email: string, note?: string) {
  return unwrap<Suppression>(
    client.suppressions.create({ body: { email, ...(note ? { note } : {}) } }),
  );
}

export function releaseSuppression(suppressionId: string, explanation?: string) {
  return unwrap<Suppression>(
    client.suppressions.release({
      params: { suppressionId },
      body: { explanation },
    }),
  );
}

// ---- General settings -----------------------------------------------------

export interface GeneralSettings {
  postalAddress: PostalAddress | null;
  updatedAt?: string | null;
}

export function getGeneralSettings() {
  return unwrap<GeneralSettings>(client.settings.general.get());
}

export function updateGeneralSettings(input: { postalAddress: PostalAddress | null }) {
  return unwrap<GeneralSettings>(client.settings.general.update({ body: input }));
}

export type { TrackingDomain };

export function getTrackingDomain() {
  return unwrap<TrackingDomain>(client.settings.trackingDomain.get());
}

export function setTrackingDomain(domain: string | null) {
  return unwrap<TrackingDomain>(
    client.settings.trackingDomain.update({ body: { domain } }),
  );
}

export function verifyTrackingDomain() {
  return unwrap<TrackingDomain>(client.settings.trackingDomain.verify());
}

// ---- Transactional emails --------------------------------------------------

export interface TransactionalEmail {
  txeId: string;
  to: string;
  from: string | null;
  replyTo: string | null;
  subject: string;
  templateId: string | null;
  variables: Record<string, any>;
  status: "queued" | "sent" | "failed" | "bounced";
  error: string | null;
  trackOpens: boolean;
  trackClicks: boolean;
  openCount: number;
  clickCount: number;
  sentAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface TransactionalEmailDetail extends TransactionalEmail {
  html: string | null;
}

export function listTransactionalEmails(
  params: {
    status?: TransactionalEmail["status"];
    createdAfter?: number;
    createdBefore?: number;
    offset?: number;
    itemsPerPage?: number;
  } = {},
) {
  return unwrap<Paginated<TransactionalEmail>>(
    client.transactional.list({
      query: {
        status: params.status,
        createdAfter: params.createdAfter,
        createdBefore: params.createdBefore,
        offset: params.offset,
        itemsPerPage: params.itemsPerPage,
      },
    }),
  );
}

export function getTransactionalEmail(txeId: string) {
  return unwrap<TransactionalEmailDetail>(
    client.transactional.get({ params: { txeId } }),
  );
}

export type { SignupForm, SignupFormInput };

export function listSignupForms() {
  return unwrap<{ items: SignupForm[] }>(client.forms.list());
}

export function createSignupForm(body: SignupFormInput) {
  return unwrap<SignupForm>(client.forms.create({ body }));
}

export function updateSignupForm(formId: string, body: Partial<SignupFormInput>) {
  return unwrap<SignupForm>(client.forms.update({ params: { formId }, body }));
}

export function deleteSignupForm(formId: string) {
  return unwrap<void>(client.forms.remove({ params: { formId } }));
}

export type { WebPublishing, WebSettings };

export function getBroadcastWebPublishing(sequenceId: string) {
  return unwrap<WebPublishing>(client.sequences.getWeb({ params: { sequenceId } }));
}

export function updateBroadcastWebPublishing(
  sequenceId: string,
  body: Partial<{
    published: boolean;
    slug: string;
    seoTitle: string | null;
    seoDescription: string | null;
    ogImage: string | null;
    noindex: boolean;
    canonicalUrl: string | null;
  }>,
) {
  return unwrap<WebPublishing>(
    client.sequences.updateWeb({ params: { sequenceId }, body }),
  );
}

export function getWebSettings() {
  return unwrap<WebSettings>(client.settings.web.get());
}

export function updateWebSettings(
  body: Partial<{
    enabled: boolean;
    handle: string;
    title: string | null;
    description: string | null;
    signupFormId: string | null;
  }>,
) {
  return unwrap<WebSettings>(client.settings.web.update({ body }));
}

export type { Reputation };

export function getReputation() {
  return unwrap<Reputation>(client.reputation.get());
}

export function connectGooglePostmaster() {
  return unwrap<{ authorizationUrl: string }>(client.reputation.connectGoogle());
}

export function disconnectGooglePostmaster() {
  return unwrap<void>(client.reputation.disconnectGoogle());
}

export function connectSnds(dataUrl: string) {
  return unwrap<Reputation>(client.reputation.connectSnds({ body: { dataUrl } }));
}

export function disconnectSnds() {
  return unwrap<void>(client.reputation.disconnectSnds());
}

export function syncReputation() {
  return unwrap<Reputation>(client.reputation.sync());
}
