-- BRF-064 DEL 9-11: valfri, förvald delmängd av brf_ids som får använda
-- bred Brave-sökning denna körning - null betyder ingen begränsning
-- (bevarar exakt tidigare beteende för alla existerande/tidigare körningar).
ALTER TABLE "brf_enrichment_run" ADD COLUMN "brave_eligible_brf_ids" JSONB;
