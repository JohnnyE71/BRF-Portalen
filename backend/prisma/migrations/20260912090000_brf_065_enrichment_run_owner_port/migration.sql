-- BRF-065: scope-nyckel för orphan recovery (se schema.prisma-kommentar på
-- BrfEnrichmentRun.ownerPort för den fulla bakgrunden/motiveringen).
ALTER TABLE "brf_enrichment_run" ADD COLUMN "owner_port" INTEGER;
