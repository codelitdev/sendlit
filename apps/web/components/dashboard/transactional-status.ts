import type { TransactionalEmail } from "@/lib/api";

export const TRANSACTIONAL_STATUS_VARIANT: Record<
  TransactionalEmail["status"],
  "success" | "secondary" | "destructive"
> = {
  sent: "success",
  queued: "secondary",
  failed: "destructive",
  bounced: "destructive",
  suppressed: "destructive",
};
