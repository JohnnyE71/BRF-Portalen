-- BRF-019I DEL 5/6: persistent, administrerbar discovery-behörighet -
-- ersätter den hårdkodade PRODUCTION_ALLOWED_MUNICIPALITIES-konstanten.
-- Helt additiv - rör inga befintliga tabeller/kolumner.
CREATE TABLE "discovery_scope_authorization" (
    "id" TEXT NOT NULL,
    "provider" "BrfPopulationSource" NOT NULL,
    "scope_value" TEXT NOT NULL,
    "normalized_scope_value" TEXT NOT NULL,
    "scope_type" "BrfPopulationScopeType" NOT NULL DEFAULT 'UNKNOWN',
    "municipality_code" TEXT,
    "municipality_name" TEXT,
    "production_enabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discovery_scope_authorization_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "discovery_scope_authorization_provider_normalized_scope_val_key" ON "discovery_scope_authorization"("provider", "normalized_scope_value");
