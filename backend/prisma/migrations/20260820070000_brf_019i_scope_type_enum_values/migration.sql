-- BRF-019I: utökar BrfPopulationScopeType icke-destruktivt. Körs som en EGEN
-- migration/transaktion, separat från discovery_scope_authorization-tabellen
-- som använder dessa nya värden som DEFAULT - PostgreSQL tillåter inte att en
-- nytillagd enum-etikett används i SAMMA transaktion den lades till i.
ALTER TYPE "BrfPopulationScopeType" ADD VALUE 'LOCALITY';
ALTER TYPE "BrfPopulationScopeType" ADD VALUE 'UNKNOWN';
