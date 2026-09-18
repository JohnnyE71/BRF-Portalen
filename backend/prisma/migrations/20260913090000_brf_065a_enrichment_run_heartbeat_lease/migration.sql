-- BRF-065A: äkta heartbeat/lease-baserad orphan recovery (se schema.prisma-
-- kommentaren på BrfEnrichmentRun.ownerInstanceId/heartbeatAt för bakgrund).
ALTER TABLE "brf_enrichment_run" ADD COLUMN "owner_instance_id" TEXT;
ALTER TABLE "brf_enrichment_run" ADD COLUMN "owner_pid" INTEGER;
ALTER TABLE "brf_enrichment_run" ADD COLUMN "heartbeat_at" TIMESTAMP(3);
