import { beforeEach, describe, expect, it, mock, vi } from "bun:test";

const mocks = {
  claimDueRule: vi.fn(),
  completeBroadcasts: vi.fn(),
  deleteRule: vi.fn(),
  enrollContacts: vi.fn(),
  getDueRules: vi.fn(),
  getInternalIds: vi.fn(),
  getPublicIds: vi.fn(),
  getSequence: vi.fn(),
  lockBroadcast: vi.fn(),
  markBroadcastSent: vi.fn(),
  captureError: vi.fn(),
  captureEvent: vi.fn(),
};

mock.module("./queries", () => ({
  claimDueRule: mocks.claimDueRule,
  completeBroadcastsWithoutRecipients: mocks.completeBroadcasts,
  deleteRule: mocks.deleteRule,
  enrollContactsInOngoingSequence: mocks.enrollContacts,
  getDueDateRules: mocks.getDueRules,
  getMatchingContactIds: mocks.getInternalIds,
  getMatchingPublicContactIds: mocks.getPublicIds,
  getSequenceRowById: mocks.getSequence,
  lockBroadcast: mocks.lockBroadcast,
  markBroadcastSent: mocks.markBroadcastSent,
}));
mock.module("../events/queries", () => ({ processUnmatchedEvents: vi.fn() }));
mock.module("../observability", () => ({
  captureError: mocks.captureError,
  captureEvent: mocks.captureEvent,
}));
mock.module("../services/log", () => ({
  default: { error: vi.fn(), info: vi.fn() },
}));

const { completeFinishedBroadcastsOnce, processDueRulesOnce, processRule } =
  await import("./process-rules");

const rule = {
  ruleId: "rule_1",
  teamId: "team-1",
  sequenceId: "sequence-internal",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.claimDueRule.mockResolvedValue(true);
  mocks.deleteRule.mockResolvedValue(undefined);
  mocks.enrollContacts.mockResolvedValue(undefined);
  mocks.getInternalIds.mockResolvedValue(["contact-internal"]);
  mocks.getPublicIds.mockResolvedValue(["cnt_public"]);
  mocks.lockBroadcast.mockResolvedValue(undefined);
  mocks.markBroadcastSent.mockResolvedValue(undefined);
  mocks.getSequence.mockResolvedValue({
    id: "sequence-internal",
    sequenceId: "seq_public",
    type: "broadcast",
    filter: { aggregator: "and", filters: [] },
  });
});

describe("scheduled broadcast rule processing", () => {
  it("removes an orphaned rule without attempting enrollment", async () => {
    mocks.getSequence.mockResolvedValue(null);

    await processRule(rule);

    expect(mocks.deleteRule).toHaveBeenCalledWith("rule_1");
    expect(mocks.enrollContacts).not.toHaveBeenCalled();
    expect(mocks.lockBroadcast).not.toHaveBeenCalled();
  });

  it("leaves a rule alone that was rescheduled or removed meanwhile", async () => {
    mocks.claimDueRule.mockResolvedValue(false);

    await processRule(rule);

    expect(mocks.enrollContacts).not.toHaveBeenCalled();
    expect(mocks.lockBroadcast).not.toHaveBeenCalled();
    expect(mocks.deleteRule).not.toHaveBeenCalled();
  });

  it("enrolls the internal audience, snapshots public ids, locks, then deletes", async () => {
    const order: string[] = [];
    mocks.enrollContacts.mockImplementation(async () => {
      order.push("enroll");
    });
    mocks.lockBroadcast.mockImplementation(async () => {
      order.push("lock");
    });
    mocks.deleteRule.mockImplementation(async () => {
      order.push("delete");
    });

    await processRule(rule);

    expect(mocks.enrollContacts).toHaveBeenCalledWith({
      teamId: "team-1",
      sequenceId: "sequence-internal",
      contactIds: ["contact-internal"],
    });
    expect(mocks.lockBroadcast).toHaveBeenCalledWith("sequence-internal", [
      "cnt_public",
    ]);
    expect(mocks.markBroadcastSent).not.toHaveBeenCalled();
    expect(order).toEqual(["enroll", "lock", "delete"]);
  });

  it("completes an empty-audience broadcast after lock and still consumes the rule", async () => {
    mocks.getInternalIds.mockResolvedValue([]);
    mocks.getPublicIds.mockResolvedValue([]);
    const order: string[] = [];
    mocks.lockBroadcast.mockImplementation(async () => {
      order.push("lock");
    });
    mocks.markBroadcastSent.mockImplementation(async () => {
      order.push("complete");
    });
    mocks.deleteRule.mockImplementation(async () => {
      order.push("delete");
    });

    await processRule(rule);

    expect(mocks.enrollContacts).toHaveBeenCalledWith(
      expect.objectContaining({ contactIds: [] }),
    );
    expect(mocks.lockBroadcast).toHaveBeenCalledWith("sequence-internal", []);
    expect(mocks.markBroadcastSent).toHaveBeenCalledWith("seq_public");
    expect(mocks.captureEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "broadcast_sent",
        source: "automation.process_rules",
        properties: expect.objectContaining({
          sequence_id: "seq_public",
          recipients_count: 0,
        }),
      }),
    );
    expect(mocks.deleteRule).toHaveBeenCalledWith("rule_1");
    expect(order).toEqual(["lock", "complete", "delete"]);
  });

  it("does not mark non-broadcast sequences completed on empty match", async () => {
    mocks.getInternalIds.mockResolvedValue([]);
    mocks.getPublicIds.mockResolvedValue([]);
    mocks.getSequence.mockResolvedValue({
      id: "sequence-internal",
      sequenceId: "seq_public",
      type: "sequence",
      filter: { aggregator: "and", filters: [] },
    });

    await processRule(rule);

    expect(mocks.markBroadcastSent).not.toHaveBeenCalled();
    expect(mocks.deleteRule).toHaveBeenCalledWith("rule_1");
  });

  it("isolates a failed rule and continues processing later rules", async () => {
    const secondRule = { ...rule, ruleId: "rule_2", sequenceId: "seq-2" };
    mocks.getDueRules.mockResolvedValue([rule, secondRule]);
    mocks.enrollContacts
      .mockRejectedValueOnce(new Error("temporary database failure"))
      .mockResolvedValueOnce(undefined);

    await processDueRulesOnce();

    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "automation.process_rules.rule",
        teamId: "team-1",
      }),
    );
    expect(mocks.enrollContacts).toHaveBeenCalledTimes(2);
    expect(mocks.deleteRule).toHaveBeenCalledTimes(1);
  });

  it("does not delete a rule when locking its audience snapshot fails", async () => {
    mocks.lockBroadcast.mockRejectedValue(new Error("lock failed"));

    await expect(processRule(rule)).rejects.toThrow("lock failed");

    expect(mocks.deleteRule).not.toHaveBeenCalled();
  });
});

describe("completeFinishedBroadcastsOnce", () => {
  it("reports each broadcast it completes", async () => {
    mocks.completeBroadcasts.mockResolvedValue([
      { sequenceId: "seq_public", teamId: "team-1" },
    ]);

    await completeFinishedBroadcastsOnce();

    expect(mocks.captureEvent).toHaveBeenCalledTimes(1);
    expect(mocks.captureEvent).toHaveBeenCalledWith({
      event: "broadcast_sent",
      source: "automation.complete_broadcasts",
      teamId: "team-1",
      properties: { sequence_id: "seq_public" },
    });
  });
});
