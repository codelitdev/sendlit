ALTER TABLE "esp_configs" ADD COLUMN "connection_type" text DEFAULT 'smtp' NOT NULL;--> statement-breakpoint
ALTER TABLE "esp_feedback_connections" ADD COLUMN "ses_configuration_set" text;--> statement-breakpoint
ALTER TABLE "esp_configs" ADD CONSTRAINT "esp_configs_connection_type_check" CHECK ("esp_configs"."connection_type" IN ('smtp', 'api_key'));