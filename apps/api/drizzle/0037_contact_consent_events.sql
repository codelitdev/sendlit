CREATE TABLE "contact_consent_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"consent_event_id" text NOT NULL,
	"team_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"action" text NOT NULL,
	"channel" text NOT NULL,
	"source" text,
	"wording" text,
	"consented_at" timestamp with time zone,
	"actor_type" text NOT NULL,
	"actor_user_id" text,
	"api_key_id" text,
	"external_actor_id" text,
	"ip_address" text,
	"user_agent" text,
	"form_id" text,
	"double_opt_in" boolean,
	"import_id" text,
	"import_confirmed" boolean,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_consent_events_consent_event_id_unique" UNIQUE("consent_event_id"),
	CONSTRAINT "contact_consent_events_consent_event_id_check" CHECK ("contact_consent_events"."consent_event_id" ~ '^cev_'),
	CONSTRAINT "contact_consent_events_action_check" CHECK ("contact_consent_events"."action" IN ('opt_in', 'opt_out', 'suppressed')),
	CONSTRAINT "contact_consent_events_actor_type_check" CHECK ("contact_consent_events"."actor_type" IN ('contact', 'member', 'api_key', 'system'))
);
--> statement-breakpoint
ALTER TABLE "signup_confirmations" ADD COLUMN "consent" jsonb;--> statement-breakpoint
ALTER TABLE "contact_consent_events" ADD CONSTRAINT "contact_consent_events_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_consent_events" ADD CONSTRAINT "contact_consent_events_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_consent_events" ADD CONSTRAINT "contact_consent_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_consent_events_contact_id_recorded_at_idx" ON "contact_consent_events" USING btree ("contact_id","recorded_at");--> statement-breakpoint
CREATE INDEX "contact_consent_events_team_id_idx" ON "contact_consent_events" USING btree ("team_id");--> statement-breakpoint
-- Contacts that predate consent records get one `pre_tracking` event with
-- their state right now, so no history is invented for them.
INSERT INTO "contact_consent_events" ("id", "consent_event_id", "team_id", "contact_id", "action", "channel", "actor_type", "recorded_at")
SELECT gen_random_uuid(), 'cev_' || replace(gen_random_uuid()::text, '-', ''), "team_id", "id", CASE WHEN "subscribed" THEN 'opt_in' ELSE 'opt_out' END, 'pre_tracking', 'system', now()
FROM "contacts";
