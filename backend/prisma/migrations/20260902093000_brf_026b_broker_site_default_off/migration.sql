-- BRF-026B: broker_site_enabled (mäklarsajter, t.ex. Hemnet) ska defaulta till AV,
-- inte PÅ - Hemnets användarvillkor har tidigare flaggats i projektets egen
-- datakällöversikt ("förbjuder uttryckligen automatiserad skrapning"). En
-- administratör måste medvetet slå på källan efter att ha läst varningen i UI:t.
ALTER TABLE "document_discovery_settings"
  ALTER COLUMN "broker_site_enabled" SET DEFAULT false;

-- Rätta redan skapade rader som fick det gamla, felaktiga default-värdet (true)
-- INNAN någon administratör medvetet ändrat det - en ren, dev-tidig korrigering,
-- ingen skarp data berörd.
UPDATE "document_discovery_settings"
SET "broker_site_enabled" = false
WHERE "broker_site_enabled" = true;
