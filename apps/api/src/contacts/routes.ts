import type { Readable } from "node:stream";
import {
  contactFilterSchema,
  contract,
  parseContactFilterQueryParam,
} from "@sendlit/api-contract";
import { createExpressEndpoints, initServer } from "@ts-rest/express";
import { Router } from "express";
import { requireAuth } from "../auth/middleware";
import { requireTeam } from "../auth/require-team";
import { isPlanGateError } from "../billing/errors";
import { listContactEvents } from "../events/queries";
import { captureError } from "../observability";
import { omitInternal } from "../utils/public";
import { serializeDates } from "../utils/serialize";
import { countSelection, selectionCondition } from "./bulk-delete";
import { listConsentEvents } from "./consent";
import { requestConsentContext } from "./consent-context";
import { getContactDeletion, startContactDeletion } from "./deletion-queue";
import { ContactExportError, streamContactsCsv } from "./export";
import { importContacts } from "./import";
import {
  addTagToContact,
  countContacts,
  createContact,
  deleteContact,
  getContactByContactId,
  getDeliveriesByContact,
  listContacts,
  removeTagFromContact,
  updateContact,
} from "./queries";
import type { ContactFilterWithAggregator } from "./segment";
import { getSegment } from "./segments-queries";

const router = Router();
router.use("/contacts", requireAuth, requireTeam);

const s = initServer();

/**
 * Thin ts-rest adapter: every handler just extracts `params`/`query`/`body`
 * (already validated against `@sendlit/api-contract`), delegates to the
 * unchanged, framework-agnostic `./queries.ts` functions, and maps the result
 * to `{ status, body }`. No business logic lives here \u2014 if Express is ever
 * swapped for something else, only this file (and its siblings) would change.
 */
/** The saved segment's and inline filters of a list/export query, ANDed. */
async function resolveContactFilters(
  teamId: string,
  query: { segmentId?: string; filter?: string },
): Promise<
  | { filter?: ContactFilterWithAggregator[] }
  | { error: { status: 400 | 404; body: { error: string } } }
> {
  const filters: ContactFilterWithAggregator[] = [];
  if (query.segmentId) {
    const segment = await getSegment(query.segmentId);
    if (!segment || segment.teamId !== teamId) {
      return { error: { status: 404, body: { error: "Segment not found" } } };
    }
    const parsedSegmentFilter = contactFilterSchema.safeParse(segment.filter);
    if (!parsedSegmentFilter.success) {
      return { error: { status: 400, body: { error: "Invalid segment filter" } } };
    }
    filters.push(parsedSegmentFilter.data as ContactFilterWithAggregator);
  }
  if (query.filter) {
    const parsedFilter = parseContactFilterQueryParam(query.filter);
    if (!parsedFilter.success) {
      return { error: { status: 400, body: { error: "Invalid filter" } } };
    }
    filters.push(parsedFilter.data as ContactFilterWithAggregator);
  }
  return { filter: filters.length ? filters : undefined };
}

const impl = s.router(contract.contacts, {
  create: async ({ body, req }) => {
    try {
      const { consent, ...input } = body;
      const contact = await createContact({
        teamId: (req as any).teamId,
        ...input,
        consent: requestConsentContext(req, consent),
      });
      return { status: 201, body: serializeDates(omitInternal(contact)) };
    } catch (error) {
      if (isPlanGateError(error)) {
        return {
          status: error.status,
          body: { error: error.code, ...error.details },
        } as any;
      }
      throw error;
    }
  },
  list: async ({ query, req }) => {
    const teamId = (req as any).teamId;

    const resolved = await resolveContactFilters(teamId, query);
    if ("error" in resolved) return resolved.error;
    const filter = resolved.filter;
    let excludeFilter: ContactFilterWithAggregator | undefined;
    if (query.excludeFilter) {
      const parsedExclude = parseContactFilterQueryParam(query.excludeFilter);
      if (!parsedExclude.success) {
        return { status: 400, body: { error: "Invalid excludeFilter" } };
      }
      excludeFilter = parsedExclude.data as ContactFilterWithAggregator;
    }

    const [items, total] = await Promise.all([
      listContacts({
        teamId,
        searchText: query.q,
        filter,
        excludeFilter,
        offset: query.offset,
        rowsPerPage: query.rowsPerPage,
      }),
      countContacts(teamId, { searchText: query.q, filter, excludeFilter }),
    ]);
    return {
      status: 200,
      body: {
        items: serializeDates(items.map((item) => omitInternal(item))),
        total,
      },
    };
  },
  // Before `get`: ts-rest registers routes in this order, and Express would
  // otherwise match `/contacts/export` as `/contacts/:contactId`.
  import: async ({ body, req }) => {
    try {
      const result = await importContacts({
        teamId: (req as any).teamId,
        userId: (req as any).user?.id,
        ...body,
        actor: requestConsentContext(req),
      });
      return { status: 200, body: result };
    } catch (error: any) {
      return { status: 400, body: { error: error.message } };
    }
  },
  export: async ({ query, req, res }) => {
    const teamId = (req as any).teamId;
    const resolved = await resolveContactFilters(teamId, query);
    if ("error" in resolved) return resolved.error;
    let csv: Readable;
    try {
      csv = await streamContactsCsv({ teamId, filter: resolved.filter });
    } catch (error) {
      if (!(error instanceof ContactExportError)) throw error;
      return { status: 400, body: { error: error.message, message: error.detail } };
    }
    // ts-rest pipes a stream but handles neither end failing.
    csv.on("error", (error) => {
      captureError({ error, source: "contacts.export", teamId });
      // The status is already sent, so cut the file short visibly.
      res.destroy();
    });
    res.on("close", () => csv.destroy());
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    return { status: 200, body: csv as unknown as string };
  },
  previewBulkDelete: async ({ body, req }) => {
    const resolved = await selectionCondition((req as any).teamId, body);
    if ("error" in resolved) {
      return resolved.error === "segment_not_found"
        ? { status: 404, body: { error: resolved.error } }
        : { status: 400, body: { error: resolved.error } };
    }
    return { status: 200, body: await countSelection(resolved.condition) };
  },
  bulkDelete: async ({ body, req }) => {
    const { expectedCount, ...selection } = body;
    return (await startContactDeletion({
      teamId: (req as any).teamId,
      selection,
      expectedCount,
      actorUserId: (req as any).user?.id ?? null,
    })) as any;
  },
  bulkDeleteStatus: async ({ params, req }) => {
    const deletion = await getContactDeletion((req as any).teamId, params.deletionId);
    if (!deletion) return { status: 404, body: { error: "deletion_not_found" } };
    return { status: 200, body: deletion };
  },
  get: async ({ params, req }) => {
    const contact = await getContactByContactId(params.contactId);
    if (!contact || contact.teamId !== (req as any).teamId) {
      return { status: 404, body: { error: "Contact not found" } };
    }
    return { status: 200, body: serializeDates(omitInternal(contact)) };
  },
  update: async ({ params, body, req }) => {
    let contact: Awaited<ReturnType<typeof updateContact>>;
    try {
      const { consent, ...patch } = body;
      contact = await updateContact(
        (req as any).teamId,
        params.contactId,
        patch,
        requestConsentContext(req, consent),
      );
    } catch (error) {
      if (isPlanGateError(error)) {
        return {
          status: error.status,
          body: { error: error.code, ...error.details },
        } as any;
      }
      throw error;
    }
    if (!contact) return { status: 404, body: { error: "Contact not found" } };
    return { status: 200, body: serializeDates(omitInternal(contact)) };
  },
  addTag: async ({ params, req }) => {
    const contact = await addTagToContact(
      (req as any).teamId,
      params.contactId,
      params.tag,
    );
    if (!contact) return { status: 404, body: { error: "Contact not found" } };
    return { status: 200, body: serializeDates(omitInternal(contact)) };
  },
  removeTag: async ({ params, req }) => {
    const contact = await removeTagFromContact(
      (req as any).teamId,
      params.contactId,
      params.tag,
    );
    if (!contact) return { status: 404, body: { error: "Contact not found" } };
    return { status: 200, body: serializeDates(omitInternal(contact)) };
  },
  deliveries: async ({ params, req }) => {
    const teamId = (req as any).teamId;
    const contact = await getContactByContactId(params.contactId);
    if (!contact || contact.teamId !== teamId) {
      return { status: 404, body: { error: "Contact not found" } };
    }
    const deliveries = await getDeliveriesByContact(teamId, contact.id);
    return { status: 200, body: serializeDates(deliveries) };
  },
  events: async ({ params, query, req }) => {
    const teamId = (req as any).teamId;
    const contact = await getContactByContactId(params.contactId);
    if (!contact || contact.teamId !== teamId) {
      return { status: 404, body: { error: "contact_not_found" } };
    }
    return { status: 200, body: await listContactEvents(contact.id, query) };
  },
  consent: async ({ params, req }) => {
    const teamId = (req as any).teamId;
    const contact = await getContactByContactId(params.contactId);
    if (!contact || contact.teamId !== teamId) {
      return { status: 404, body: { error: "contact_not_found" } };
    }
    return {
      status: 200,
      body: { items: await listConsentEvents(teamId, contact.id) },
    };
  },
  remove: async ({ params, req }) => {
    await deleteContact(
      (req as any).teamId,
      params.contactId,
      (req as any).user?.id ?? null,
    );
    return { status: 204, body: undefined };
  },
});

createExpressEndpoints(contract.contacts, impl, router);

export default router;
