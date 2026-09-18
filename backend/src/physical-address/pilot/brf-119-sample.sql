-- BRF-119 STEG 9: reproducerbart, stratifierat 100-BRF-urval för den andra
-- kontrollerade populationsomgången (efter BRF-117D:s 15-BRF-pilot).
-- Deterministiskt: ORDER BY id ASC (cuid, stabil sorteringsordning) - körs
-- denna fråga igen mot en OFÖRÄNDRAD databas ges EXAKT samma 100 rader.
-- Utesluter BRF-117D:s redan kontrollerade 15 BRF:er (samma tabell,
-- `brf_physical_address`) och kräver ett organisationsnummer (förutsättning
-- för att en Bolagsverket-snapshot och därmed en meningsfull adresskälla
-- ens KAN finnas).
(
  SELECT id, name, municipality FROM brf
  WHERE municipality = 'Göteborg' AND organisation_number IS NOT NULL
    AND id NOT IN (SELECT brf_id FROM brf_physical_address)
  ORDER BY id ASC LIMIT 70
)
UNION ALL
(
  SELECT id, name, municipality FROM brf
  WHERE municipality = 'Mölndal' AND organisation_number IS NOT NULL
    AND id NOT IN (SELECT brf_id FROM brf_physical_address)
  ORDER BY id ASC LIMIT 20
)
UNION ALL
(
  SELECT id, name, municipality FROM brf
  WHERE municipality = 'Partille' AND organisation_number IS NOT NULL
    AND id NOT IN (SELECT brf_id FROM brf_physical_address)
  ORDER BY id ASC LIMIT 10
);
