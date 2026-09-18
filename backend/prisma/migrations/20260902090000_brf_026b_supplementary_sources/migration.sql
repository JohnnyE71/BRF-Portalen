-- BRF-026B: administrerbara togglar för kompletterande källor (HSB/Riksbyggen, mäklarsajter).
ALTER TABLE "document_discovery_settings"
  ADD COLUMN "hsb_riksbyggen_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "broker_site_enabled" BOOLEAN NOT NULL DEFAULT true;
