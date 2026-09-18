-- BRF-072A DEL 8/9: en BRF_WEBSITE-kandidat vars (normaliserade) URL redan
-- är exakt densamma som Brf.website - inget mänskligt beslut återstår.
-- Egen status (inte REJECTED/APPROVED) - se schema.prisma-kommentaren för
-- fullständig motivering.

-- AlterEnum
ALTER TYPE "ExternalSourceCandidateStatus" ADD VALUE 'SAME_AS_CURRENT';
