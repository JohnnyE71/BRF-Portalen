-- BRF-120B: engångs databackfill - migrerar den (fram till denna migration)
-- ENDA lagringsplatsen för en VERIFIED identitets primäradress
-- (`brf_physical_address.street/postal_code/city/latitude/longitude/
-- lantmateriet_object_id`, se schemakommentaren "ÖVERGÅNGSFÄLT") in i den
-- nya `brf_property_address`-tabellen (1..N adresser per fastighet), markerad
-- som isPrimary=true - exakt den adress som redan var Lantmäteriet-verifierad
-- ingångsadress (STEG 7-regel, punkt 1: "den tidigare VERIFIED matchade
-- ingångsadressen").
--
-- Körs EFTER 20260909120000 (tabellen finns) och FÖRE en framtida
-- ..._drop_legacy_address_columns-migration (som tar bort de gamla
-- kolumnerna) - se den senare migrationens egen kommentar för det andra
-- steget. INGEN befintlig VERIFIED-rad ändrar status som en följd av detta -
-- endast en ADDITIV skrivning till den nya tabellen.
--
-- `WHERE NOT EXISTS` gör satsen säker att köra om (t.ex. om migrationen av
-- misstag körs igen) utan att skapa dubbletter.
INSERT INTO "brf_property_address" (
  "id", "property_id", "lantmateriet_object_id", "street", "postal_code",
  "city", "latitude", "longitude", "is_primary", "created_at", "updated_at"
)
SELECT
  gen_random_uuid()::text,
  p.id,
  pa."lantmateriet_object_id",
  pa."street",
  pa."postal_code",
  pa."city",
  pa."latitude",
  pa."longitude",
  true,
  now(),
  now()
FROM "brf_physical_address" pa
JOIN "brf_property" p ON p."physical_address_id" = pa.id
WHERE pa."status" = 'VERIFIED'
  AND pa."lantmateriet_object_id" IS NOT NULL
  AND pa."street" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "brf_property_address" existing
    WHERE existing."property_id" = p.id
      AND existing."lantmateriet_object_id" = pa."lantmateriet_object_id"
  );
