import type { SuppressionReason } from "../config/constants";
import type { Suppression } from "./suppression-queries";

/** Public shape shared by the REST routes and the MCP tools. */
export function toPublicSuppression(suppression: Suppression) {
  return {
    suppressionId: suppression.suppressionId,
    recipientEmail: suppression.recipientEmail,
    reason: suppression.reason as SuppressionReason,
    active: suppression.active,
    firstSuppressedAt: suppression.firstSuppressedAt.toISOString(),
    lastSuppressedAt: suppression.lastSuppressedAt.toISOString(),
    releasedAt: suppression.releasedAt?.toISOString() ?? null,
    releaseReason: suppression.releaseReason,
  };
}
