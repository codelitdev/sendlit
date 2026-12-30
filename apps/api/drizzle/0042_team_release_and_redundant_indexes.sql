ALTER TABLE "esp_config_team_grants" DROP CONSTRAINT "esp_config_team_grants_id_team_esp_unique";--> statement-breakpoint
DROP INDEX "media_references_resource_idx";--> statement-breakpoint
ALTER TABLE "team_sending_controls" ADD COLUMN "released_at" timestamp with time zone;