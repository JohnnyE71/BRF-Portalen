-- BRF-102 (tillägg): administratörens val per mäklarkälla.
-- Katalogen (vilka källor som finns, vad de kan) ligger i kod, inte här.
CREATE TABLE "broker_source_setting" (
    "id" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "municipality_discovery_enabled" BOOLEAN NOT NULL DEFAULT false,
    "identity_check_enabled" BOOLEAN NOT NULL DEFAULT false,
    "telecom_enabled" BOOLEAN NOT NULL DEFAULT false,
    "document_discovery_enabled" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by_id" TEXT,

    CONSTRAINT "broker_source_setting_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "broker_source_setting_source_id_key" ON "broker_source_setting"("source_id");

ALTER TABLE "broker_source_setting" ADD CONSTRAINT "broker_source_setting_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
