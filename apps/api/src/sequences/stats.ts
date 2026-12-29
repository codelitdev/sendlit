import { sequenceDeliveryRates } from "../automation/sending-health";
import {
  getEmailSentCount,
  getSequenceClickThroughRate,
  getSequenceOpenRate,
  getSubscribersCount,
  type HydratedSequence,
} from "./queries";

/** A broadcast's or sequence's delivery stats, as REST and MCP report them. */
export async function getSequenceStats({
  id,
  sequenceId,
}: Pick<HydratedSequence, "id" | "sequenceId">) {
  const [sent, openRate, clickThroughRate, subscribersCount, rates] = await Promise.all(
    [
      getEmailSentCount(sequenceId),
      getSequenceOpenRate(sequenceId),
      getSequenceClickThroughRate(sequenceId),
      getSubscribersCount(sequenceId),
      sequenceDeliveryRates(id),
    ],
  );
  return {
    sent,
    openRate,
    clickThroughRate,
    subscribersCount,
    bounceRate: rates.bounceRate,
    complaintRate: rates.complaintRate,
  };
}
