import { captureError } from "../observability";
import logger from "../services/log";
import { processOngoingSequences } from "./process-ongoing-sequences";
import { processRules } from "./process-rules";

export function startAutomation() {
  processOngoingSequences().catch((err) => {
    logger.error({ error: err.message }, "processOngoingSequences crashed");
    captureError({
      error: err,
      source: "automation.process_ongoing_sequences.crash",
      severity: "critical",
    });
  });
  void processRules();
}
