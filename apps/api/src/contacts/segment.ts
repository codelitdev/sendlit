import { and, eq, gt, gte, ilike, lt, not, or, type SQL, sql } from "drizzle-orm";
import { UserFilter, type userFilterAggregationOperators } from "../config/constants";
import { contactCustomFieldValues, contacts } from "../db/schema";

export interface ContactFilterCondition {
  name: (typeof UserFilter)[keyof typeof UserFilter] | "customField";
  condition: string;
  value?: string;
  key?: string;
  valueLabel?: string;
}

export interface ContactFilterWithAggregator {
  aggregator: (typeof userFilterAggregationOperators)[number];
  filters: ContactFilterCondition[];
}

/** Who a broadcast or sequence targets: subscribed contacts of the team that
 * match `filter` (everyone when empty) and don't match `excludeFilter`. */
export interface AudienceFilters {
  filter?: ContactFilterWithAggregator | null;
  excludeFilter?: ContactFilterWithAggregator | null;
}

/** The audience stored on a sequence row (jsonb columns are `unknown`). */
export function sequenceAudience(row: {
  filter: unknown;
  excludeFilter: unknown;
}): AudienceFilters {
  return {
    filter: row.filter as ContactFilterWithAggregator | null,
    excludeFilter: row.excludeFilter as ContactFilterWithAggregator | null,
  };
}

/**
 * Translates a segmentation filter (tag / email / subscription status / signup
 * date) into a Drizzle SQL condition over the `contacts` table. This is the
 * SendLit equivalent of CourseLit's `convertFiltersToDBConditions`, trimmed to
 * the filters that make sense without a course/community platform behind it.
 */
export function buildContactFilterCondition(
  filter: ContactFilterWithAggregator | null | undefined,
): SQL | undefined {
  if (!filter?.filters || filter.filters.length === 0) {
    return undefined;
  }

  const conditions: SQL[] = [];
  for (const condition of filter.filters) {
    const dbCondition = toCondition(condition);
    if (!dbCondition) {
      return sql`false`;
    }
    conditions.push(dbCondition);
  }

  if (conditions.length === 0) return undefined;

  return filter.aggregator === "and" ? and(...conditions) : or(...conditions);
}

/**
 * The inverse of `buildContactFilterCondition`, for "everyone except" audiences
 * (`sequences.excludeFilter`). A contact is excluded only when it definitely
 * matches; `coalesce` keeps SQL NULLs (e.g. a missing tag array) from
 * dropping contacts the filter never matched.
 */
export function buildContactExclusionCondition(
  filter: ContactFilterWithAggregator | null | undefined,
): SQL | undefined {
  const condition = buildContactFilterCondition(filter);
  return condition ? sql`not coalesce((${condition}), false)` : undefined;
}

function toCondition(filter: ContactFilterCondition): SQL | undefined {
  switch (filter.name) {
    case UserFilter.TAG: {
      if (!filter.value) return undefined;
      const has = sql`${contacts.tags} @> ARRAY[${filter.value}]::text[]`;
      if (filter.condition === "is") return has;
      if (filter.condition === "is_not") return not(has);
      return undefined;
    }
    case UserFilter.EMAIL: {
      if (!filter.value) return undefined;
      const value = filter.value.toLowerCase().trim();
      if (filter.condition === "is") {
        return eq(contacts.email, value);
      }
      if (filter.condition !== "contains" && filter.condition !== "not_contains") {
        return undefined;
      }
      const contains = ilike(contacts.email, `%${value}%`);
      return filter.condition === "not_contains" ? not(contains) : contains;
    }
    case UserFilter.SUBSCRIPTION:
      if (!filter.value) return undefined;
      if (
        filter.condition !== "is" ||
        (filter.value !== "subscribed" && filter.value !== "unsubscribed")
      ) {
        return undefined;
      }
      return eq(contacts.subscribed, filter.value === "subscribed");
    case UserFilter.SIGNED_UP: {
      if (!filter.value) return undefined;
      const date = new Date(Number(filter.value));
      if (!Number.isFinite(date.getTime())) {
        return undefined;
      }
      if (filter.condition === "before") {
        return lt(contacts.createdAt, date);
      }
      if (filter.condition === "on") {
        const nextDate = new Date(date.getTime() + 24 * 60 * 60 * 1000);
        return and(gte(contacts.createdAt, date), lt(contacts.createdAt, nextDate));
      }
      if (filter.condition === "after") {
        return gt(contacts.createdAt, date);
      }
      return undefined;
    }
    case "customField":
      return customFieldCondition(filter);
    default:
      return undefined;
  }
}

/** Whether a date is valid and in the years 1 to 9999. Postgres rejects the
 * way JavaScript writes any other year. */
export function isStorableDate(date: Date): boolean {
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999;
}

function customFieldExists({
  key,
  valueCondition,
}: {
  key: string;
  valueCondition?: SQL;
}): SQL {
  return sql`exists (
        select 1
        from ${contactCustomFieldValues}
        where ${contactCustomFieldValues.teamId} = ${contacts.teamId}
          and ${contactCustomFieldValues.contactId} = ${contacts.id}
          and ${contactCustomFieldValues.key} = ${key}
          ${valueCondition ? sql`and ${valueCondition}` : sql``}
    )`;
}

function customFieldCondition(filter: ContactFilterCondition): SQL | undefined {
  if (!filter.key) return undefined;

  if (filter.condition === "exists") {
    return customFieldExists({ key: filter.key });
  }
  if (filter.condition === "not_exists") {
    return not(customFieldExists({ key: filter.key }));
  }
  if (typeof filter.value !== "string") return undefined;

  if (filter.condition === "is" || filter.condition === "has") {
    return customFieldExists({
      key: filter.key,
      valueCondition: customFieldValueEquals(filter.value),
    });
  }
  if (filter.condition === "is_not" || filter.condition === "not_has") {
    return not(
      customFieldExists({
        key: filter.key,
        valueCondition: customFieldValueEquals(filter.value),
      }),
    );
  }
  if (filter.condition === "contains") {
    return customFieldExists({
      key: filter.key,
      valueCondition: ilike(contactCustomFieldValues.valueText, `%${filter.value}%`),
    });
  }
  if (filter.condition === "not_contains") {
    return not(
      customFieldExists({
        key: filter.key,
        valueCondition: ilike(contactCustomFieldValues.valueText, `%${filter.value}%`),
      }),
    );
  }

  const date = new Date(filter.value);
  if (!isStorableDate(date)) return undefined;

  if (filter.condition === "before") {
    return customFieldExists({
      key: filter.key,
      valueCondition: lt(contactCustomFieldValues.valueDate, date),
    });
  }
  if (filter.condition === "after") {
    return customFieldExists({
      key: filter.key,
      valueCondition: gt(contactCustomFieldValues.valueDate, date),
    });
  }
  if (filter.condition === "on") {
    const dateWithoutTime = new Date(date);
    dateWithoutTime.setUTCHours(0, 0, 0, 0);
    const nextDate = new Date(dateWithoutTime.getTime() + 24 * 60 * 60 * 1000);
    return customFieldExists({
      key: filter.key,
      valueCondition: and(
        gte(contactCustomFieldValues.valueDate, dateWithoutTime),
        lt(contactCustomFieldValues.valueDate, nextDate),
      ),
    });
  }

  return undefined;
}

/** CSV imports and the dashboard store numbers and booleans as text, the API
 * may store them typed, so a value matches in either form. */
function customFieldValueEquals(value: string): SQL {
  const text = eq(contactCustomFieldValues.valueText, value);
  if (value === "true" || value === "false") {
    return or(eq(contactCustomFieldValues.valueBoolean, value === "true"), text)!;
  }

  const numberValue = Number(value);
  if (value.trim() !== "" && Number.isFinite(numberValue)) {
    return or(eq(contactCustomFieldValues.valueNumber, numberValue), text)!;
  }

  return text;
}
