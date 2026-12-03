CREATE TABLE "whatsapp_directory_closure_cursors" (
    "business_phone_id" TEXT NOT NULL,
    "activated_at" TIMESTAMPTZ(3) NOT NULL,
    "scanned_until" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "whatsapp_directory_closure_cursors_pkey" PRIMARY KEY ("business_phone_id"),
    CONSTRAINT "whatsapp_directory_closure_cursors_order" CHECK ("scanned_until" >= "activated_at")
);

CREATE TABLE "whatsapp_directory_notice_preferences" (
    "glpi_user_id" BIGINT NOT NULL,
    "opted_out" BOOLEAN NOT NULL,
    CONSTRAINT "whatsapp_directory_notice_preferences_pkey" PRIMARY KEY ("glpi_user_id"),
    CONSTRAINT "whatsapp_directory_notice_preferences_user" CHECK ("glpi_user_id" > 0)
);

-- Carry forward any existing, most recent withdrawal before legacy grants age out.
INSERT INTO "whatsapp_directory_notice_preferences" ("glpi_user_id", "opted_out")
SELECT "glpi_user_id", TRUE
FROM (
    SELECT DISTINCT ON ("glpi_user_id") "glpi_user_id", "revoked_at"
    FROM "whatsapp_closure_preferences"
    ORDER BY "glpi_user_id", COALESCE("revoked_at", "granted_at") DESC,
             "revoked_at" DESC NULLS LAST
) AS latest
WHERE "revoked_at" IS NOT NULL;
