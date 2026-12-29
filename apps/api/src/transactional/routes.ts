import { contract } from "@sendlit/api-contract";
import { createExpressEndpoints, initServer } from "@ts-rest/express";
import { Router } from "express";
import { requireAuth } from "../auth/middleware";
import { requireTeam } from "../auth/require-team";
import { teamRateLimit } from "../auth/team-rate-limit";
import { isPlanGateError } from "../billing/errors";
import {
  MISSING_TEMPLATE_VARIABLES,
  MissingTemplateVariablesError,
} from "../mail/render";
import {
  countTransactionalEmails,
  createTransactionalEmail,
  getTransactionalEmailByTxeId,
  listTransactionalEmails,
  toPublicTransactionalEmail,
} from "./queries";

const router = Router();
router.use("/emails", requireAuth, requireTeam);

// Team-keyed (not IP-keyed): the typical caller is one server (e.g.
// CourseLit) sending on behalf of many teams from a single IP, so IP keying
// would let one tenant's volume exhaust another tenant's allowance. `send`
// gets the tighter limit (Resend-comparable, ~2 rps); reads are looser since
// they back the dashboard log page's polling. See
// `docs/transactional-emails.md#rate-limiting`.
const sendLimiter = teamRateLimit(120);
const readLimiter = teamRateLimit(300);

// Like the provisioning router, this router is mounted at the API root.
// Apply delivery limits only to transactional endpoints, not every request
// that passes through this router while Express searches for a route match.
router.use("/emails", (req, res, next) => {
  if (req.method === "POST") return sendLimiter(req, res, next);
  return readLimiter(req, res, next);
});

const s = initServer();

const impl = s.router(contract.transactional, {
  send: async ({ body, req }) => {
    try {
      const row = await createTransactionalEmail({
        teamId: (req as any).teamId,
        to: body.to,
        subject: body.subject,
        templateId: body.templateId,
        html: body.html,
        text: body.text,
        variables: body.variables,
        fromName: body.fromName,
        replyTo: body.replyTo,
        headers: body.headers,
        idempotencyKey: body.idempotencyKey,
        trackOpens: body.trackOpens,
        trackClicks: body.trackClicks,
        deliverySource: body.deliverySource,
      });
      return {
        status: 202,
        body: { txeId: row.txeId, status: row.status as any },
      };
    } catch (err: any) {
      if (isPlanGateError(err)) {
        return {
          status: err.status,
          body: { error: err.code, ...err.details },
        } as any;
      }
      if (err instanceof MissingTemplateVariablesError) {
        return {
          status: 422,
          body: {
            error: MISSING_TEMPLATE_VARIABLES,
            missingVariables: err.missingVariables,
          },
        };
      }
      switch (err.message) {
        case "invalid_content":
          return {
            status: 400,
            body: {
              error:
                "Provide exactly one of templateId or html; " +
                "variables requires templateId",
            },
          };
        case "invalid_headers":
          return {
            status: 400,
            body: {
              error:
                "Header names/values must not contain CR/LF; " +
                "From, To, Subject and Content-Type are set " +
                "by the send pipeline",
            },
          };
        case "invalid_from_name":
          return {
            status: 400,
            body: {
              error:
                "fromName must be 1-100 characters, without control or " +
                "invisible formatting characters, <, > or @",
            },
          };
        case "template_not_found":
          return {
            status: 400,
            body: { error: "Template not found" },
          };
        case "render_failed":
          return {
            status: 400,
            body: { error: "Template rendering failed" },
          };
        case "esp_not_configured":
          return {
            status: 422,
            body: { error: "Team ESP is not configured." },
          };
        case "esp_not_found":
          return { status: 422, body: { error: "ESP not found" } };
        case "organization_team_quota_exhausted":
        case "organization_quota_exhausted":
          return {
            status: 429,
            body: { error: err.message },
          };
        case "delivery_source_required":
        case "delivery_source_unavailable":
        case "organization_delivery_disabled":
        case "organization_sending_suspended":
        case "team_sending_suspended":
        case "team_esp_disabled":
        case "template_not_transactional":
        case "marketing_variables_not_allowed":
        // Stable error code per docs/bounces-and-complaints.md's "Error codes
        // are stable strings": API clients branch on this value.
        case "recipient_suppressed":
          return {
            status: 422,
            body: { error: err.message },
          };
        default:
          throw err;
      }
    }
  },
  get: async ({ params, req }) => {
    const row = await getTransactionalEmailByTxeId(params.txeId);
    if (!row || row.teamId !== (req as any).teamId) {
      return {
        status: 404,
        body: { error: "Transactional email not found" },
      };
    }
    return {
      status: 200,
      body: toPublicTransactionalEmail(row, { includeHtml: true }) as any,
    };
  },
  list: async ({ query, req }) => {
    const teamId = (req as any).teamId;
    const filters = {
      status: query.status,
      createdAfter: query.createdAfter,
      createdBefore: query.createdBefore,
    };
    const [items, total] = await Promise.all([
      listTransactionalEmails({
        teamId,
        ...filters,
        offset: query.offset,
        rowsPerPage: query.itemsPerPage,
      }),
      countTransactionalEmails(teamId, filters),
    ]);
    return {
      status: 200,
      body: {
        items: items.map(
          (row) =>
            toPublicTransactionalEmail(row, {
              includeHtml: false,
            }) as any,
        ),
        total,
      },
    };
  },
});

createExpressEndpoints(contract.transactional, impl, router);

export default router;
