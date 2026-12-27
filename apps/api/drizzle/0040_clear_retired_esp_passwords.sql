-- Retirement is final, so a retired ESP never needs its SMTP password again.
-- New retirements clear it in transitionEspConfig.
UPDATE "esp_configs" SET "encrypted_secret" = NULL
WHERE "status" = 'retired' AND "encrypted_secret" IS NOT NULL;
