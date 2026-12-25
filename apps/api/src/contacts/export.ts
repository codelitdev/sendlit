import { Readable } from "node:stream";
import type { CustomFields } from "@sendlit/api-contract";
import { and, asc, gt, sql } from "drizzle-orm";
import type { SuppressionReason } from "../config/constants";
import { db } from "../db/client";
import { contacts } from "../db/schema";
import { getActiveSuppressionReasons } from "../delivery-feedback/suppression-queries";
import { normalizeEmail } from "../utils/email";
import { latestOptIns } from "./consent";
import { type Contact, listContactsConditions } from "./queries";
import type { ContactFilterWithAggregator } from "./segment";

/** Small, because each page is built without a break. */
const PAGE_SIZE = 250;

/** Quotes a CSV cell (RFC 4180) and defuses spreadsheet formulas: a cell
 * starting with = + - @ or a tab/CR is prefixed with `'` (OWASP CSV
 * injection guidance). */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function exportStatus(contact: Contact, reason: SuppressionReason | undefined) {
  if (reason === "complaint") return "complained";
  if (reason && reason !== "manual") return "bounced";
  return contact.subscribed && !reason ? "subscribed" : "unsubscribed";
}

function customFieldCell(value: CustomFields[string] | undefined): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** The CSV has a column per custom field, for every contact. */
const MAX_CUSTOM_FIELD_COLUMNS = 500;
/** Only for `exportContactsCsv`, which returns the file as one string. */
const MAX_CSV_LENGTH = 10_000_000;

export class ContactExportError extends Error {
  constructor(
    code: "export_too_many_custom_fields" | "export_too_large",
    readonly detail: string,
  ) {
    super(code);
  }
}

type ExportInput = { teamId: string; filter?: ContactFilterWithAggregator[] };

async function customFieldColumns(input: ExportInput): Promise<string[]> {
  const rows = await db
    .selectDistinct({
      key: sql<string>`jsonb_object_keys(${contacts.customFields})`,
    })
    .from(contacts)
    .where(listContactsConditions(input))
    .limit(MAX_CUSTOM_FIELD_COLUMNS + 1);
  if (rows.length > MAX_CUSTOM_FIELD_COLUMNS) {
    throw new ContactExportError(
      "export_too_many_custom_fields",
      `These contacts have more than ${MAX_CUSTOM_FIELD_COLUMNS} different custom fields. Export a segment with fewer.`,
    );
  }
  return rows.map((row) => row.key).sort();
}

/** The CSV in parts: the header, then a part per page of contacts. */
async function* csvParts(
  { teamId, filter }: ExportInput,
  customFieldKeys: string[],
): AsyncGenerator<{ csv: string; count: number }> {
  const header = [
    "email",
    "name",
    "status",
    "tags",
    "created_at",
    "suppression_reason",
    "opted_in_at",
    "consent_channel",
    "consent_source",
    "consent_wording",
    ...customFieldKeys,
  ];
  yield { csv: `${header.map(csvCell).join(",")}\r\n`, count: 0 };

  let lastId: string | undefined;
  while (true) {
    const page = await db
      .select()
      .from(contacts)
      .where(
        and(
          listContactsConditions({ teamId, filter }),
          lastId ? gt(contacts.id, lastId) : undefined,
        ),
      )
      .orderBy(asc(contacts.id))
      .limit(PAGE_SIZE);
    if (page.length === 0) return;
    const reasons = await getActiveSuppressionReasons(
      teamId,
      page.map((contact) => contact.email),
    );
    const optIns = await latestOptIns(
      teamId,
      page.map((contact) => contact.id),
    );
    const lines = page.map((contact) => {
      const reason = reasons.get(normalizeEmail(contact.email));
      const optIn = optIns.get(contact.id);
      const customFields = contact.customFields as CustomFields;
      return [
        contact.email,
        contact.name,
        exportStatus(contact, reason),
        contact.tags.join(", "),
        contact.createdAt?.toISOString(),
        reason,
        (optIn?.consentedAt ?? optIn?.recordedAt)?.toISOString(),
        optIn?.channel,
        optIn?.source,
        optIn?.wording,
        ...customFieldKeys.map((key) => customFieldCell(customFields[key])),
      ]
        .map(csvCell)
        .join(",");
    });
    yield { csv: `${lines.join("\r\n")}\r\n`, count: page.length };
    lastId = page.at(-1)?.id;
    if (page.length < PAGE_SIZE) return;
  }
}

/**
 * Every contact of the team, or those matching `filter`, as a CSV stream:
 * email, name, status, tags, created_at, suppression_reason, the latest opt-in
 * (opted_in_at, consent_channel, consent_source, consent_wording), then one
 * column per custom field. The header names round-trip through the contact
 * importer (opted_in_at back into the consent history as a claimed time).
 * Throws `ContactExportError` before anything is streamed.
 */
export async function streamContactsCsv(input: ExportInput): Promise<Readable> {
  const customFieldKeys = await customFieldColumns(input);
  return Readable.from(
    (async function* () {
      for await (const { csv } of csvParts(input, customFieldKeys)) yield csv;
    })(),
  );
}

/** The same CSV as one string, for callers that can't stream it. */
export async function exportContactsCsv(
  input: ExportInput,
): Promise<{ csv: string; count: number }> {
  const parts: string[] = [];
  let length = 0;
  let total = 0;
  for await (const { csv, count } of csvParts(input, await customFieldColumns(input))) {
    parts.push(csv);
    length += csv.length;
    total += count;
    if (length > MAX_CSV_LENGTH) {
      throw new ContactExportError(
        "export_too_large",
        "Too many contacts to return at once. Export a segment, or download the CSV with GET /contacts/export.",
      );
    }
  }
  return { csv: parts.join(""), count: total };
}
