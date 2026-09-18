import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { STORAGE_PROVIDER } from '../../storage/storage-provider.interface';
import type { StorageProvider } from '../../storage/storage-provider.interface';
import {
  buildBrfResetUpdateData,
  unknownClassificationFields,
} from './brf-baseline-identity';
import { unknownOwnershipModels } from './brf-reset-ownership';
import { BrfResetPlanService } from './brf-reset-plan.service';
import type { BrfResetPlan, ResetMode } from './brf-reset-plan.service';

/**
 * BRF-104 - den skarpa Single-BRF Reset.
 *
 * Säkerhetsmodellen, i den ordning kontrollerna körs:
 *
 *  1. Ägarskapsgrind  - ingen modell eller Brf-fält får vara UNKNOWN.
 *  2. Identitetsgrind - BRF:en måste finnas.
 *  3. Confirmation    - jämförs mot BRF:ens FAKTISKA organisationsnummer,
 *                       läst ur databasen i samma anrop. Frontend kan inte
 *                       kringgås: utan korrekt text sker noll skrivningar.
 *  4. Processgrind    - aktiv OCR/Deep Check/discovery/import blockerar.
 *  5. Plan            - byggs om INUTI transaktionen, så att raderingen
 *                       utgår från exakt det tillstånd den mätte.
 *  6. Radering        - i FK-ordning, allt i EN transaktion.
 *  7. Filer           - EFTER commit (se kommentar vid deletePhysicalFiles).
 *
 * All radering utgår från exakt `brfId`. Ingen where-klausul i denna fil
 * använder namn, kommun eller ett LIKE-mönster som urvalsgrund, och det
 * finns ingen TRUNCATE och ingen ostrukturerad rå DELETE.
 */

export type ResetOutcome =
  | 'COMPLETED'
  | 'NOT_FOUND'
  | 'CONFIRMATION_MISMATCH'
  | 'RESET_BLOCKED_ACTIVE_PROCESS'
  | 'OWNERSHIP_UNRESOLVED';

export interface ResetResult {
  outcome: ResetOutcome;
  brfId: string;
  organisationNumber: string | null;
  mode: ResetMode;
  /** Faktiskt raderade rader per modell. Tom vid allt utom COMPLETED. */
  deletedCounts: Record<string, number>;
  totalDeletedRows: number;
  fieldsReset: string[];
  physicalFilesDeleted: number;
  physicalFilesSkipped: number;
  durationMs: number;
  message: string | null;
}

/** Confirmation-text som DELETE_BRF kräver, utöver enbart org.nr. */
export function expectedDeleteConfirmation(organisationNumber: string): string {
  return `RADERA ${organisationNumber}`;
}

/**
 * Jämför användarens text mot det förväntade värdet.
 *
 * Normaliserar bort omgivande blanksteg och bindestreck i
 * organisationsnumret, så att både "769621-1437" och "7696211437" godtas -
 * men aldrig ett annat nummer, och aldrig en tom sträng.
 */
export function confirmationMatches(
  provided: string | undefined,
  expected: string,
): boolean {
  if (!provided || !expected) return false;
  const normalize = (v: string) =>
    v.trim().replace(/\s+/g, ' ').replace(/-/g, '').toUpperCase();
  return normalize(provided) === normalize(expected);
}

@Injectable()
export class BrfResetService {
  private readonly logger = new Logger(BrfResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly planService: BrfResetPlanService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  async execute(
    brfId: string,
    mode: ResetMode,
    confirmation: string | undefined,
  ): Promise<ResetResult> {
    const startedAt = Date.now();

    const empty = (
      outcome: ResetOutcome,
      organisationNumber: string | null,
      message: string,
    ): ResetResult => ({
      outcome,
      brfId,
      organisationNumber,
      mode,
      deletedCounts: {},
      totalDeletedRows: 0,
      fieldsReset: [],
      physicalFilesDeleted: 0,
      physicalFilesSkipped: 0,
      durationMs: Date.now() - startedAt,
      message,
    });

    // 1. Ägarskapsgrind - sprintens stoppregel, kontrollerad i kod.
    const unknownModels = unknownOwnershipModels();
    const unknownFields = unknownClassificationFields();
    if (unknownModels.length > 0 || unknownFields.length > 0) {
      return empty(
        'OWNERSHIP_UNRESOLVED',
        null,
        `Ägarskap är inte fastställt för ${unknownModels.length} modell(er) och ` +
          `${unknownFields.length} Brf-fält. Ingen reset utförs.`,
      );
    }

    // 2. Identitet.
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { id: true, organisationNumber: true, name: true },
    });
    if (!brf) {
      return empty('NOT_FOUND', null, 'Föreningen finns inte.');
    }

    // 3. Confirmation - mot databasens faktiska värde, inte mot något
    //    klienten skickat med. Sker FÖRE varje skrivning.
    const orgNumber = brf.organisationNumber;
    if (!orgNumber) {
      return empty(
        'CONFIRMATION_MISMATCH',
        null,
        'Föreningen saknar organisationsnummer och kan därför inte bekräftas.',
      );
    }
    const expected =
      mode === 'DELETE_BRF' ? expectedDeleteConfirmation(orgNumber) : orgNumber;
    if (!confirmationMatches(confirmation, expected)) {
      return empty(
        'CONFIRMATION_MISMATCH',
        orgNumber,
        'Bekräftelsetexten matchar inte föreningens organisationsnummer. Inga ändringar gjordes.',
      );
    }

    // 4. Processgrind.
    const preflight = await this.planService.buildPlan(brfId, mode);
    if (!preflight) {
      return empty('NOT_FOUND', orgNumber, 'Föreningen finns inte.');
    }
    if (preflight.activeProcesses.length > 0) {
      return empty(
        'RESET_BLOCKED_ACTIVE_PROCESS',
        orgNumber,
        preflight.activeProcesses.map((b) => b.message).join(' '),
      );
    }

    // 5-6. Allt i EN transaktion. Kastas något rullas ALLT tillbaka.
    const { deletedCounts, fieldsReset, filesToDelete } =
      await this.prisma.$transaction(async (tx) => {
        const plan = await this.planService.buildPlan(brfId, mode, tx);
        if (!plan) {
          throw new Error('Föreningen försvann under pågående transaktion.');
        }
        const counts = await this.deleteInDependencyOrder(tx, brfId, plan);

        let resetFields: string[] = [];
        if (mode === 'RESET_DATA') {
          const updateData = buildBrfResetUpdateData();
          await tx.brf.update({ where: { id: brfId }, data: updateData });
          resetFields = Object.keys(updateData);
        } else {
          // BrfCandidate.linkedBrfId nollas här av databasens egen
          // SET NULL-regel - kandidatraden överlever, som avsett.
          await tx.brf.delete({ where: { id: brfId } });
          counts.brf = 1;
        }

        return {
          deletedCounts: counts,
          fieldsReset: resetFields,
          filesToDelete: plan.physicalFiles.filter((f) => f.withinBrfScope),
        };
      });

    // 7. Filer raderas EFTER commit, med avsikt.
    //
    // Filsystemet deltar inte i databastransaktionen. Raderas filerna före
    // eller under transaktionen och den sedan rullas tillbaka, står
    // databasen kvar med Document-rader vars filer är borta - en tyst,
    // permanent dataförlust. Görs det efteråt är värsta utfallet i stället
    // en kvarlämnad, oreferad fil. Det är den säkra riktningen.
    let filesDeleted = 0;
    let filesSkipped = 0;
    for (const file of filesToDelete) {
      try {
        const removed = await this.storage.deleteFile(file.storagePath);
        if (removed) filesDeleted += 1;
        else filesSkipped += 1;
      } catch (err) {
        filesSkipped += 1;
        this.logger.warn(
          `BRF-104: kunde inte radera fil för dokument ${file.documentId}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const totalDeletedRows = Object.values(deletedCounts).reduce(
      (a, b) => a + b,
      0,
    );
    const durationMs = Date.now() - startedAt;

    // Audit (BRF-104 punkt 18): ingen ny tabell införs - kraven uppfylls av
    // en strukturerad lograd. Inga personuppgifter, inga credentials.
    this.logger.log(
      `BRF-104 ${mode} COMPLETED brfId=${brfId} orgNumber=${orgNumber} ` +
        `rows=${totalDeletedRows} files=${filesDeleted} durationMs=${durationMs} ` +
        `counts=${JSON.stringify(deletedCounts)}`,
    );

    return {
      outcome: 'COMPLETED',
      brfId,
      organisationNumber: orgNumber,
      mode,
      deletedCounts,
      totalDeletedRows,
      fieldsReset,
      physicalFilesDeleted: filesDeleted,
      physicalFilesSkipped: filesSkipped,
      durationMs,
      message: null,
    };
  }

  /**
   * Raderar i den ordning FK-grafen kräver (RESTRICT-barn före förälder).
   *
   * Varje `deleteMany` är scopad till exakt `brfId` eller till en
   * relationsfilter som landar på brf_id. Source/SourceReference raderas
   * endast via de id-listor planen bevisat exklusiva.
   */
  private async deleteInDependencyOrder(
    tx: Prisma.TransactionClient,
    brfId: string,
    plan: BrfResetPlan,
  ): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const record = (model: string, result: { count: number }) => {
      counts[model] = result.count;
    };

    record(
      'extractedFindingApply',
      await tx.extractedFindingApply.deleteMany({ where: { brfId } }),
    );
    record(
      'extractedFindingReview',
      await tx.extractedFindingReview.deleteMany({
        where: { finding: { brfId } },
      }),
    );
    record(
      'extractedFinding',
      await tx.extractedFinding.deleteMany({ where: { brfId } }),
    );
    record(
      'documentText',
      await tx.documentText.deleteMany({ where: { document: { brfId } } }),
    );
    record(
      'boardMember',
      await tx.boardMember.deleteMany({ where: { brfId } }),
    );
    record('brfContact', await tx.brfContact.deleteMany({ where: { brfId } }));
    record(
      'brfFieldEvidence',
      await tx.brfFieldEvidence.deleteMany({ where: { brfId } }),
    );
    record(
      'externalSourceFinding',
      await tx.externalSourceFinding.deleteMany({ where: { brfId } }),
    );

    record(
      'priceCalculationBasis',
      await tx.priceCalculationBasis.deleteMany({
        where: {
          resultPriceRecord: {
            OR: [
              { agreement: { brfId } },
              { agreementService: { agreement: { brfId } } },
            ],
          },
        },
      }),
    );
    record(
      'priceRecord',
      await tx.priceRecord.deleteMany({
        where: {
          OR: [
            { agreement: { brfId } },
            { agreementService: { agreement: { brfId } } },
          ],
        },
      }),
    );
    record(
      'agreementServiceFieldEvidence',
      await tx.agreementServiceFieldEvidence.deleteMany({
        where: { agreementService: { agreement: { brfId } } },
      }),
    );
    record(
      'agreementFieldEvidence',
      await tx.agreementFieldEvidence.deleteMany({
        where: { agreement: { brfId } },
      }),
    );
    record(
      'agreementService',
      await tx.agreementService.deleteMany({
        where: { agreement: { brfId } },
      }),
    );
    record('agreement', await tx.agreement.deleteMany({ where: { brfId } }));

    record(
      'bolagsverketOrganisation',
      await tx.bolagsverketOrganisation.deleteMany({ where: { brfId } }),
    );
    record(
      'bolagsverketCheckResult',
      await tx.bolagsverketCheckResult.deleteMany({ where: { brfId } }),
    );

    record(
      'documentImportAttempt',
      await tx.documentImportAttempt.deleteMany({ where: { brfId } }),
    );
    record(
      'documentCandidateEvidence',
      await tx.documentCandidateEvidence.deleteMany({
        where: { candidate: { brfId } },
      }),
    );
    record(
      'documentCandidate',
      await tx.documentCandidate.deleteMany({ where: { brfId } }),
    );
    record(
      'externalSourceCandidateEvidence',
      await tx.externalSourceCandidateEvidence.deleteMany({
        where: { candidate: { brfId } },
      }),
    );
    record(
      'externalSourceCandidate',
      await tx.externalSourceCandidate.deleteMany({ where: { brfId } }),
    );

    // Brf.sourceReferenceId måste nollas innan raden den pekar på raderas.
    await tx.brf.update({
      where: { id: brfId },
      data: { sourceReferenceId: null },
    });

    record('document', await tx.document.deleteMany({ where: { brfId } }));

    record(
      'brfDeepCheckRun',
      await tx.brfDeepCheckRun.deleteMany({ where: { brfId } }),
    );
    record(
      'discoveryRun',
      await tx.discoveryRun.deleteMany({ where: { brfId } }),
    );
    record(
      'externalSourceDiscoveryRun',
      await tx.externalSourceDiscoveryRun.deleteMany({ where: { brfId } }),
    );
    record(
      'boardContactSearchRun',
      await tx.boardContactSearchRun.deleteMany({ where: { brfId } }),
    );
    record(
      'brfWorkItem',
      await tx.brfWorkItem.deleteMany({ where: { brfId } }),
    );
    record(
      'bulkDiscoveryRunItem',
      await tx.bulkDiscoveryRunItem.deleteMany({ where: { brfId } }),
    );

    // Provenance sist, och endast det planen bevisat exklusivt ägt.
    if (plan.exclusiveSourceReferenceIds.length > 0) {
      record(
        'sourceReference',
        await tx.sourceReference.deleteMany({
          where: { id: { in: plan.exclusiveSourceReferenceIds } },
        }),
      );
    } else {
      counts.sourceReference = 0;
    }
    if (plan.exclusiveSourceIds.length > 0) {
      record(
        'source',
        await tx.source.deleteMany({
          where: { id: { in: plan.exclusiveSourceIds } },
        }),
      );
    } else {
      counts.source = 0;
    }

    return counts;
  }
}
