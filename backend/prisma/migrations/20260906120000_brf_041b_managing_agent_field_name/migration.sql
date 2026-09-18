-- BRF-041B DEL 13: nytt BrfFieldName-varde for det dedikerade
-- managingAgentId-apply-flodet (MANAGEMENT_COMPANY_MENTION -> Brf.managingAgentId).
-- Skiljs medvetet fran BRF-040s generella apply-target-registry.ts, se
-- schema.prisma-kommentaren ovanfor enum-vardet.
ALTER TYPE "BrfFieldName" ADD VALUE 'MANAGING_AGENT';
