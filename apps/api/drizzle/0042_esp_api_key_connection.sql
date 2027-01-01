-- Safe to run twice: QA ran these statements from a pre-merge build of this change.
ALTER TABLE "esp_configs" ADD COLUMN IF NOT EXISTS "connection_type" text DEFAULT 'smtp' NOT NULL;--> statement-breakpoint
ALTER TABLE "esp_feedback_connections" ADD COLUMN IF NOT EXISTS "ses_configuration_set" text;--> statement-breakpoint
ALTER TABLE "esp_configs" DROP CONSTRAINT IF EXISTS "esp_configs_connection_type_check";--> statement-breakpoint
ALTER TABLE "esp_configs" ADD CONSTRAINT "esp_configs_connection_type_check" CHECK ("esp_configs"."connection_type" IN ('smtp', 'api_key'));
