CREATE TABLE "team_purges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"recipient_hashes_cleared_at" timestamp with time zone,
	CONSTRAINT "team_purges_team_id_unique" UNIQUE("team_id")
);
--> statement-breakpoint
ALTER TABLE "team_purges" ADD CONSTRAINT "team_purges_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_purges" ADD CONSTRAINT "team_purges_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_purges_due_idx" ON "team_purges" USING btree ("next_attempt_at") WHERE "team_purges"."completed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "contact_custom_field_values_contact_id_idx" ON "contact_custom_field_values" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "email_deliveries_contact_id_idx" ON "email_deliveries" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "email_delivery_events_receipt_id_idx" ON "email_delivery_events" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "email_events_contact_id_idx" ON "email_events" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "email_suppression_actions_source_event_id_idx" ON "email_suppression_actions" USING btree ("source_event_id") WHERE "email_suppression_actions"."source_event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "email_suppressions_source_event_id_idx" ON "email_suppressions" USING btree ("source_event_id") WHERE "email_suppressions"."source_event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ongoing_sequences_contact_id_idx" ON "ongoing_sequences" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "outbound_messages_transactional_email_id_idx" ON "outbound_messages" USING btree ("transactional_email_id") WHERE "outbound_messages"."transactional_email_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "sequence_entries_contact_id_idx" ON "sequence_entries" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "transactional_emails_contact_id_idx" ON "transactional_emails" USING btree ("contact_id") WHERE "transactional_emails"."contact_id" IS NOT NULL;