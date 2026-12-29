export const responses = {
  action_not_allowed: "You are not allowed to perform this action",
  item_not_found: "Item not found",
  sequence_already_started: "This sequence has already been started",
  no_published_emails: "This sequence has no published emails",
  sequence_details_missing: "Sequence details are missing",
  sequence_not_active: "This sequence is not active",
  /** Broadcast start rejected when the current filter matches nobody. */
  broadcast_no_recipients:
    "This broadcast has no matching recipients. Add contacts or widen the audience filter before sending.",
  mail_already_sent: "This broadcast has already been sent",
  broadcast_archived: "This broadcast is archived. Unarchive it before resuming it",
  cannot_delete_last_email: "Cannot delete the last email in a sequence",
  mandatory_tags_missing:
    "Marketing email content must contain exactly one final managed footer",
};
