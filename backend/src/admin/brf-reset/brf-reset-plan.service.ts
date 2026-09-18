import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BrfFieldPolicy,
  fieldsResetByResetData,
  fieldsRetainedByResetData,
} from './brf-baseline-identity';
import {
  modelsToDelete,
  protectedModels,
  ResetModelOwnership,
} from './brf-reset-ownership';

/**
 * BRF-104 - bygger den exakta reset-planen för EN verifierad brfId.
 *
 * Denna tjänst är den ENDA sanningen om vad en reset omfattar. Både den
 * read-only previewen och den skarpa körningen anropar samma
 * `buildPlan()` - previewen visar alltså per konstruktion exakt det urval
 * som sedan raderas, aldrig ett parallellt uttryck för "samma" mängd.
 * (CLAUDE.md/BRF-072A: en räknare och en lista som påstås beskriva samma
 * mängd måste dela urvalslogik.)
 *
 * Tjänsten SKRIVER ALDRIG. Den tar en `Prisma.TransactionClient` när den
 * körs inuti den skarpa transaktionen, och PrismaService när den körs som
 * preview - i båda fallen görs endast läsningar.
 */

export type ResetMode = 'RESET_DATA' | 'DELETE_BRF';

export interface ResetModelCount {
  model: string;
  table: string;
  ownership: string;
  count: number;
}

export interface ResetBlocker {
  code: string;
  message: string;
}

export interface ResetWarning {
  code: string;
  message: string;
}

export interface AffectedPhysicalFile {
  documentId: string;
  storagePath: string;
  /** Endast filer under denna BRF:s egen prefix får raderas. */
  withinBrfScope: boolean;
}

export interface ProtectedRowSummary {
  model: string;
  table: string;
  ownership: string;
  reason: string;
  /** Antal rader som faktiskt berörs av denna BRF men som skyddas. */
  linkedRowCount: number | null;
}

export interface BrfResetPlan {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  mode: ResetMode;

  modelCounts: ResetModelCount[];
  totalAffectedRows: number;

  /** SourceReference-id:n som bevisligen ägs exklusivt av denna BRF. */
  exclusiveSourceReferenceIds: string[];
  /** Source-id:n som bevisligen ägs exklusivt av denna BRF. */
  exclusiveSourceIds: string[];
  /** SourceReference som denna BRF rör men som skyddas (delas/refereras vidare). */
  protectedSourceReferenceCount: number;

  fieldsReset: BrfFieldPolicy[];
  fieldsRetained: BrfFieldPolicy[];

  physicalFiles: AffectedPhysicalFile[];
  protectedRows: ProtectedRowSummary[];

  blockers: ResetBlocker[];
  warnings: ResetWarning[];
  activeProcesses: ResetBlocker[];
}

/** Statusvärden som betyder "arbete pågår just nu" och därför blockerar. */
const ACTIVE_RUN_STATUSES = ['PENDING', 'RUNNING'] as const;

@Injectable()
export class BrfResetPlanService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Bygger planen. `client` gör det möjligt att köra samma logik inuti den
   * skarpa transaktionen, så att planen är beräknad på exakt det tillstånd
   * som raderingen sedan utgår från (ingen TOCTOU-lucka).
   */
  async buildPlan(
    brfId: string,
    mode: ResetMode,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<BrfResetPlan | null> {
    const brf = await client.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
      },
    });
    if (!brf) return null;

    const exclusive = await this.resolveExclusiveProvenance(brfId, client);
    const modelCounts = await this.countModels(brfId, mode, client, exclusive);
    const physicalFiles = await this.resolvePhysicalFiles(brfId, client);
    const activeProcesses = await this.detectActiveProcesses(brfId, client);
    const protectedRows = await this.summarizeProtectedRows(brfId, client);

    const warnings: ResetWarning[] = [];
    const blockers: ResetBlocker[] = [...activeProcesses];

    const outOfScopeFiles = physicalFiles.filter((f) => !f.withinBrfScope);
    if (outOfScopeFiles.length > 0) {
      // Filer utanför BRF:ens egen storage-prefix raderas aldrig. Detta är
      // inte en blockare - reset kan fortsätta - men det måste synas.
      warnings.push({
        code: 'FILES_OUTSIDE_BRF_STORAGE_SCOPE',
        message:
          `${outOfScopeFiles.length} dokumentfil(er) ligger inte under denna BRF:s ` +
          'storage-prefix och kommer INTE att raderas. Databasraderna tas bort, filerna lämnas orörda.',
      });
    }

    if (exclusive.protectedSourceReferenceIds.length > 0) {
      warnings.push({
        code: 'SHARED_PROVENANCE_PROTECTED',
        message:
          `${exclusive.protectedSourceReferenceIds.length} SourceReference-rad(er) som denna BRF ` +
          'refererar behålls, eftersom de även refereras av rader utanför denna reset (t.ex. en BrfCandidate).',
      });
    }

    const totalAffectedRows = modelCounts.reduce((sum, m) => sum + m.count, 0);

    return {
      brfId: brf.id,
      name: brf.name,
      organisationNumber: brf.organisationNumber,
      municipality: brf.municipality,
      mode,
      modelCounts,
      totalAffectedRows,
      exclusiveSourceReferenceIds: exclusive.sourceReferenceIds,
      exclusiveSourceIds: exclusive.sourceIds,
      protectedSourceReferenceCount:
        exclusive.protectedSourceReferenceIds.length,
      fieldsReset: mode === 'RESET_DATA' ? fieldsResetByResetData() : [],
      fieldsRetained: mode === 'RESET_DATA' ? fieldsRetainedByResetData() : [],
      physicalFiles,
      protectedRows,
      blockers,
      warnings,
      activeProcesses,
    };
  }

  /**
   * Avgör vilka SourceReference/Source som ägs EXKLUSIVT av denna BRF.
   *
   * `Source` och `SourceReference` saknar brf_id helt - ägarskapet måste
   * därför bevisas per rad. Metoden gör det i två steg:
   *
   *  1. Samla varje SourceReference som någon av denna BRF:s egna rader
   *     refererar (via de tolv FK-vägar som finns i schemat).
   *  2. Uteslut varje sådan rad som ÄVEN refereras av något som INTE
   *     raderas: en annan BRF:s rader, eller en BrfCandidate (som per
   *     CLAUDE.md §20 aldrig raderas).
   *
   * Det som återstår kan raderas utan att någon annan förlorar sin
   * proveniens. Kontrollen görs alltid mot livedata vid körning - aldrig
   * mot ett antagande om hur datan brukar se ut.
   */
  private async resolveExclusiveProvenance(
    brfId: string,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<{
    sourceReferenceIds: string[];
    sourceIds: string[];
    protectedSourceReferenceIds: string[];
  }> {
    // Steg 1: alla source_reference-id:n som denna BRF:s rader refererar.
    const owned = await client.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT sr.id
      FROM source_reference sr
      WHERE sr.id IN (
        SELECT source_reference_id FROM board_member WHERE brf_id = ${brfId} AND source_reference_id IS NOT NULL
        UNION SELECT source_reference_id FROM brf_contact WHERE brf_id = ${brfId} AND source_reference_id IS NOT NULL
        UNION SELECT source_reference_id FROM brf_field_evidence WHERE brf_id = ${brfId} AND source_reference_id IS NOT NULL
        UNION SELECT source_reference_id FROM extracted_finding WHERE brf_id = ${brfId} AND source_reference_id IS NOT NULL
        UNION SELECT source_reference_id FROM external_source_finding WHERE brf_id = ${brfId} AND source_reference_id IS NOT NULL
        UNION SELECT source_reference_id FROM bolagsverket_organisation WHERE brf_id = ${brfId} AND source_reference_id IS NOT NULL
        UNION SELECT source_reference_id FROM brf WHERE id = ${brfId} AND source_reference_id IS NOT NULL
        UNION SELECT afe.source_reference_id FROM agreement_field_evidence afe
          JOIN agreement a ON a.id = afe.agreement_id WHERE a.brf_id = ${brfId} AND afe.source_reference_id IS NOT NULL
        UNION SELECT asfe.source_reference_id FROM agreement_service_field_evidence asfe
          JOIN agreement_service asv ON asv.id = asfe.agreement_service_id
          JOIN agreement a2 ON a2.id = asv.agreement_id WHERE a2.brf_id = ${brfId} AND asfe.source_reference_id IS NOT NULL
        UNION SELECT pr.source_reference_id FROM price_record pr
          LEFT JOIN agreement a3 ON a3.id = pr.agreement_id
          LEFT JOIN agreement_service asv2 ON asv2.id = pr.agreement_service_id
          LEFT JOIN agreement a4 ON a4.id = asv2.agreement_id
          WHERE (a3.brf_id = ${brfId} OR a4.brf_id = ${brfId}) AND pr.source_reference_id IS NOT NULL
        UNION SELECT pcb.source_reference_id FROM price_calculation_basis pcb
          JOIN price_record pr2 ON pr2.id = pcb.result_price_record_id
          LEFT JOIN agreement a5 ON a5.id = pr2.agreement_id
          LEFT JOIN agreement_service asv3 ON asv3.id = pr2.agreement_service_id
          LEFT JOIN agreement a6 ON a6.id = asv3.agreement_id
          WHERE (a5.brf_id = ${brfId} OR a6.brf_id = ${brfId}) AND pcb.source_reference_id IS NOT NULL
        UNION SELECT sr2.id FROM source_reference sr2
          JOIN source s ON s.id = sr2.source_id
          JOIN document d ON d.id = s.document_id WHERE d.brf_id = ${brfId}
      )`;

    const ownedIds = owned.map((r) => r.id);
    if (ownedIds.length === 0) {
      return {
        sourceReferenceIds: [],
        sourceIds: [],
        protectedSourceReferenceIds: [],
      };
    }

    // Steg 2: uteslut varje rad som även refereras utanför denna reset.
    const contested = await client.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT sr.id FROM source_reference sr
      WHERE sr.id IN (${Prisma.join(ownedIds)})
        AND (
          EXISTS (SELECT 1 FROM board_member x WHERE x.source_reference_id = sr.id AND x.brf_id <> ${brfId})
          OR EXISTS (SELECT 1 FROM brf_contact x WHERE x.source_reference_id = sr.id AND x.brf_id <> ${brfId})
          OR EXISTS (SELECT 1 FROM brf_field_evidence x WHERE x.source_reference_id = sr.id AND x.brf_id <> ${brfId})
          OR EXISTS (SELECT 1 FROM extracted_finding x WHERE x.source_reference_id = sr.id AND x.brf_id <> ${brfId})
          OR EXISTS (SELECT 1 FROM external_source_finding x WHERE x.source_reference_id = sr.id AND x.brf_id <> ${brfId})
          OR EXISTS (SELECT 1 FROM bolagsverket_organisation x WHERE x.source_reference_id = sr.id AND x.brf_id <> ${brfId})
          OR EXISTS (SELECT 1 FROM brf x WHERE x.source_reference_id = sr.id AND x.id <> ${brfId})
          OR EXISTS (SELECT 1 FROM brf_candidate x WHERE x.source_reference_id = sr.id OR x.verification_source_reference_id = sr.id)
          OR EXISTS (
            SELECT 1 FROM agreement_field_evidence x JOIN agreement a ON a.id = x.agreement_id
            WHERE x.source_reference_id = sr.id AND a.brf_id <> ${brfId})
          OR EXISTS (
            SELECT 1 FROM agreement_service_field_evidence x
            JOIN agreement_service asv ON asv.id = x.agreement_service_id
            JOIN agreement a ON a.id = asv.agreement_id
            WHERE x.source_reference_id = sr.id AND a.brf_id <> ${brfId})
        )`;

    const contestedIds = new Set(contested.map((r) => r.id));
    const exclusiveIds = ownedIds.filter((id) => !contestedIds.has(id));

    if (exclusiveIds.length === 0) {
      return {
        sourceReferenceIds: [],
        sourceIds: [],
        protectedSourceReferenceIds: [...contestedIds],
      };
    }

    // En Source raderas endast om ALLA dess SourceReference-rader ingår i
    // den exklusiva mängden OCH ett eventuellt document_id pekar på ett
    // dokument som tillhör denna BRF.
    const sources = await client.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM source s
      WHERE s.id IN (SELECT DISTINCT source_id FROM source_reference WHERE id IN (${Prisma.join(exclusiveIds)}))
        AND NOT EXISTS (
          SELECT 1 FROM source_reference sr2
          WHERE sr2.source_id = s.id AND sr2.id NOT IN (${Prisma.join(exclusiveIds)})
        )
        AND (s.document_id IS NULL OR EXISTS (
          SELECT 1 FROM document d WHERE d.id = s.document_id AND d.brf_id = ${brfId}
        ))`;

    return {
      sourceReferenceIds: exclusiveIds,
      sourceIds: sources.map((r) => r.id),
      protectedSourceReferenceIds: [...contestedIds],
    };
  }

  /** Räknar rader per modell, i raderingsordning. */
  private async countModels(
    brfId: string,
    mode: ResetMode,
    client: Prisma.TransactionClient | PrismaService,
    exclusive: { sourceReferenceIds: string[]; sourceIds: string[] },
  ): Promise<ResetModelCount[]> {
    const counts: ResetModelCount[] = [];

    for (const model of modelsToDelete(mode)) {
      let count: number;
      if (model.model === 'sourceReference') {
        count = exclusive.sourceReferenceIds.length;
      } else if (model.model === 'source') {
        count = exclusive.sourceIds.length;
      } else {
        count = await this.countModelRows(model, brfId, client);
      }
      counts.push({
        model: model.model,
        table: model.table,
        ownership: model.ownership,
        count,
      });
    }

    if (mode === 'DELETE_BRF') {
      counts.push({
        model: 'brf',
        table: 'brf',
        ownership: 'BRF_OWNED',
        count: 1,
      });
    }
    return counts;
  }

  /**
   * Räknar en enskild modells rader för denna BRF.
   *
   * Varje where-villkor utgår från exakt `brfId` - antingen direkt eller
   * via en relationsfilter som i sin tur landar på brf_id. Ingen räkning
   * använder namn, kommun eller organisationsnummer som urvalsgrund.
   */
  private async countModelRows(
    model: ResetModelOwnership,
    brfId: string,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<number> {
    const byBrfId = { brfId };
    switch (model.model) {
      case 'extractedFindingApply':
        return client.extractedFindingApply.count({ where: byBrfId });
      case 'extractedFindingReview':
        return client.extractedFindingReview.count({
          where: { finding: { brfId } },
        });
      case 'extractedFinding':
        return client.extractedFinding.count({ where: byBrfId });
      case 'documentText':
        return client.documentText.count({ where: { document: { brfId } } });
      case 'boardMember':
        return client.boardMember.count({ where: byBrfId });
      case 'brfContact':
        return client.brfContact.count({ where: byBrfId });
      case 'brfFieldEvidence':
        return client.brfFieldEvidence.count({ where: byBrfId });
      case 'externalSourceFinding':
        return client.externalSourceFinding.count({ where: byBrfId });
      case 'priceCalculationBasis':
        return client.priceCalculationBasis.count({
          where: {
            resultPriceRecord: {
              OR: [
                { agreement: { brfId } },
                { agreementService: { agreement: { brfId } } },
              ],
            },
          },
        });
      case 'priceRecord':
        return client.priceRecord.count({
          where: {
            OR: [
              { agreement: { brfId } },
              { agreementService: { agreement: { brfId } } },
            ],
          },
        });
      case 'agreementServiceFieldEvidence':
        return client.agreementServiceFieldEvidence.count({
          where: { agreementService: { agreement: { brfId } } },
        });
      case 'agreementFieldEvidence':
        return client.agreementFieldEvidence.count({
          where: { agreement: { brfId } },
        });
      case 'agreementService':
        return client.agreementService.count({
          where: { agreement: { brfId } },
        });
      case 'agreement':
        return client.agreement.count({ where: byBrfId });
      case 'bolagsverketOrganisation':
        return client.bolagsverketOrganisation.count({ where: byBrfId });
      case 'bolagsverketCheckResult':
        return client.bolagsverketCheckResult.count({ where: byBrfId });
      case 'documentImportAttempt':
        return client.documentImportAttempt.count({ where: byBrfId });
      case 'documentCandidateEvidence':
        return client.documentCandidateEvidence.count({
          where: { candidate: { brfId } },
        });
      case 'documentCandidate':
        return client.documentCandidate.count({ where: byBrfId });
      case 'externalSourceCandidateEvidence':
        return client.externalSourceCandidateEvidence.count({
          where: { candidate: { brfId } },
        });
      case 'externalSourceCandidate':
        return client.externalSourceCandidate.count({ where: byBrfId });
      case 'document':
        return client.document.count({ where: byBrfId });
      case 'brfDeepCheckRun':
        return client.brfDeepCheckRun.count({ where: byBrfId });
      case 'discoveryRun':
        return client.discoveryRun.count({ where: byBrfId });
      case 'externalSourceDiscoveryRun':
        return client.externalSourceDiscoveryRun.count({ where: byBrfId });
      case 'boardContactSearchRun':
        return client.boardContactSearchRun.count({ where: byBrfId });
      case 'brfWorkItem':
        return client.brfWorkItem.count({ where: byBrfId });
      case 'bulkDiscoveryRunItem':
        return client.bulkDiscoveryRunItem.count({ where: byBrfId });
      default:
        // Ett nytt namn i dependency-mappen utan motsvarande gren här ska
        // aldrig tyst räknas som noll - se regressionstestet som kör varje
        // modell i mappen genom denna metod.
        throw new Error(
          `BRF-104: saknar räkningslogik för modellen "${model.model}".`,
        );
    }
  }

  /**
   * Dokumentfiler som skulle beröras.
   *
   * `withinBrfScope` är sant endast om storage-nyckeln ligger under exakt
   * denna BRF:s egen prefix (`brfs/<brfId>/documents/`). Det är en
   * deterministisk kontroll mot nyckelns FORM - inte en gissning - och den
   * är det enda som gör en fysisk radering tillåten.
   */
  private async resolvePhysicalFiles(
    brfId: string,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<AffectedPhysicalFile[]> {
    const documents = await client.document.findMany({
      where: { brfId },
      select: { id: true, storagePath: true },
      orderBy: { id: 'asc' },
    });
    const prefix = `brfs/${brfId}/documents/`;
    return documents.map((d) => ({
      documentId: d.id,
      storagePath: d.storagePath,
      withinBrfScope:
        d.storagePath.startsWith(prefix) && !d.storagePath.includes('..'),
    }));
  }

  /**
   * Aktiva bakgrundsprocesser för denna BRF. Blockerar sharp reset - men
   * dödar aldrig något; användaren får själv avgöra vad som ska hända.
   */
  private async detectActiveProcesses(
    brfId: string,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<ResetBlocker[]> {
    const blockers: ResetBlocker[] = [];

    const ocrRunning = await client.document.count({
      where: { brfId, status: 'OCR_RUNNING' },
    });
    if (ocrRunning > 0) {
      blockers.push({
        code: 'RESET_BLOCKED_ACTIVE_PROCESS',
        message: `${ocrRunning} dokument har OCR igång (status OCR_RUNNING).`,
      });
    }

    const deepCheck = await client.brfDeepCheckRun.count({
      where: { brfId, status: { in: ['PENDING', 'RUNNING'] } },
    });
    if (deepCheck > 0) {
      blockers.push({
        code: 'RESET_BLOCKED_ACTIVE_PROCESS',
        message: `${deepCheck} Deep Check-körning(ar) pågår.`,
      });
    }

    const discovery = await client.discoveryRun.count({
      where: { brfId, status: 'RUNNING' },
    });
    if (discovery > 0) {
      blockers.push({
        code: 'RESET_BLOCKED_ACTIVE_PROCESS',
        message: `${discovery} discovery-körning(ar) pågår.`,
      });
    }

    const externalDiscovery = await client.externalSourceDiscoveryRun.count({
      where: { brfId, status: 'RUNNING' },
    });
    if (externalDiscovery > 0) {
      blockers.push({
        code: 'RESET_BLOCKED_ACTIVE_PROCESS',
        message: `${externalDiscovery} webbplatsdiscovery-körning(ar) pågår.`,
      });
    }

    const boardSearch = await client.boardContactSearchRun.count({
      where: { brfId, status: 'RUNNING' },
    });
    if (boardSearch > 0) {
      blockers.push({
        code: 'RESET_BLOCKED_ACTIVE_PROCESS',
        message: `${boardSearch} styrelse-/kontaktsökning(ar) pågår.`,
      });
    }

    const workItems = await client.brfWorkItem.count({
      where: { brfId, status: 'RUNNING' },
    });
    if (workItems > 0) {
      blockers.push({
        code: 'RESET_BLOCKED_ACTIVE_PROCESS',
        message: `${workItems} arbetskö-post(er) körs just nu.`,
      });
    }

    const bulkItems = await client.bulkDiscoveryRunItem.count({
      where: { brfId, status: { in: [...ACTIVE_RUN_STATUSES] } },
    });
    if (bulkItems > 0) {
      blockers.push({
        code: 'RESET_BLOCKED_ACTIVE_PROCESS',
        message: `${bulkItems} bulkkörnings-post(er) är påbörjade eller köade.`,
      });
    }

    return blockers;
  }

  /** Delad/länkad data som uttryckligen skyddas - redovisas i previewen. */
  private async summarizeProtectedRows(
    brfId: string,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<ProtectedRowSummary[]> {
    const linkedCandidates = await client.brfCandidate.count({
      where: { linkedBrfId: brfId },
    });

    return protectedModels().map((m) => ({
      model: m.model,
      table: m.table,
      ownership: m.ownership,
      reason: m.rationale,
      linkedRowCount: m.model === 'brfCandidate' ? linkedCandidates : null,
    }));
  }
}
