-- BRF-019I2 DEL 2: officiellt svenskt kommunregister - helt additiv,
-- rör inga befintliga tabeller/kolumner.
CREATE TABLE "municipality" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalized_name" TEXT NOT NULL,
    "county_code" TEXT,
    "county_name" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'SCB',
    "fetched_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "municipality_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "municipality_code_key" ON "municipality"("code");
CREATE UNIQUE INDEX "municipality_normalized_name_key" ON "municipality"("normalized_name");
CREATE INDEX "municipality_county_code_idx" ON "municipality"("county_code");
CREATE INDEX "municipality_active_idx" ON "municipality"("active");
