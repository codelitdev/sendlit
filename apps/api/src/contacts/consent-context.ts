import type {
  ConsentActorType,
  ConsentChannel,
  ConsentInput,
} from "@sendlit/api-contract";

/** Who changed a contact's subscription, how it reached SendLit, and what
 * the person agreed to. Every path that changes `contacts.subscribed`
 * builds one and passes it down, so the change and its consent event are
 * written in the same transaction. */
export type ConsentContext = {
  channel: ConsentChannel;
  actorType: ConsentActorType;
  actorUserId?: string | null;
  apiKeyId?: string | null;
  externalActorId?: string | null;
  source?: string | null;
  wording?: string | null;
  consentedAt?: Date | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  formId?: string | null;
  doubleOptIn?: boolean | null;
  importId?: string | null;
  importConfirmed?: boolean | null;
  /** The caller passed consent details explicitly, so an unchanged
   * subscription is recorded again (a fresh opt-in at checkout). */
  reaffirmed?: boolean;
};

/** The authenticated caller, as REST (`req`) and MCP (`context`) know it. */
export type ConsentCredential = {
  authKind?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
};

/**
 * The consent context of an authenticated call: a dashboard session is a
 * team member in the dashboard; an OAuth token is a member using the API or
 * MCP; a team API key is an app. A client app may say the person did it
 * themself (`actor: "contact"`), e.g. ticking a box on its own checkout;
 * the key or member it came through is still recorded.
 */
export function consentContextFor(
  credential: ConsentCredential,
  transport: "rest" | "mcp",
  input?: ConsentInput | null,
): ConsentContext {
  const channel: ConsentChannel =
    transport === "mcp"
      ? "mcp"
      : credential.authKind === "session"
        ? "dashboard"
        : "api";
  const apiKeyId = credential.apiKeyId ?? null;
  const member = !apiKeyId && credential.userId ? credential.userId : null;
  const actorType: ConsentActorType =
    input?.actor === "contact"
      ? "contact"
      : member
        ? "member"
        : apiKeyId
          ? "api_key"
          : "system";
  return {
    channel,
    actorType,
    actorUserId: member,
    apiKeyId,
    externalActorId: input?.externalActorId ?? null,
    source: input?.source ?? null,
    wording: input?.wording ?? null,
    consentedAt: input?.consentedAt ? new Date(input.consentedAt) : null,
    ipAddress: input?.ipAddress ?? null,
    userAgent: input?.userAgent ?? null,
    reaffirmed: !!input,
  };
}

/** The consent context of a REST request (see `consentContextFor`). */
export function requestConsentContext(
  req: unknown,
  input?: ConsentInput | null,
): ConsentContext {
  const r = req as {
    authKind?: string;
    user?: { id?: string } | null;
    apiKeyId?: string;
  };
  return consentContextFor(
    { authKind: r.authKind, userId: r.user?.id, apiKeyId: r.apiKeyId },
    "rest",
    input,
  );
}

/** The consent context of an MCP tool call (see `consentContextFor`). */
export function mcpConsentContext(
  context: {
    authKind: string;
    user: { id: string } | null;
    apiKeyId?: string | null;
  },
  input?: ConsentInput | null,
): ConsentContext {
  return consentContextFor(
    {
      authKind: context.authKind,
      userId: context.user?.id,
      apiKeyId: context.apiKeyId,
    },
    "mcp",
    input,
  );
}

/** A suppression's consent context: SendLit itself, or the member who
 * suppressed the address by hand. */
export function suppressionConsentContext(
  reason: string,
  actorUserId?: string | null,
): ConsentContext {
  return {
    channel: "suppression",
    source: reason,
    actorType: actorUserId ? "member" : "system",
    actorUserId: actorUserId ?? null,
  };
}
