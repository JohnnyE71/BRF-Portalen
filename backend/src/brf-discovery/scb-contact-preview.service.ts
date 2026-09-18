import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScbBusinessRegistryClient } from '../scb-business-registry/scb-business-registry-client';
import { SCB_BUSINESS_REGISTRY_CLIENT } from '../scb-business-registry/scb-business-registry-client.token';
import { ScbBusinessRegistryPopulationProvider } from '../scb-business-registry/population/scb-business-registry-population.provider';
import { ScbBusinessRegistryError } from '../scb-business-registry/scb-business-registry.errors';
import {
  buildActiveBrfFilterBody,
  SCB_MAX_FETCH_ROWS,
} from '../scb-business-registry/population/scb-business-registry-population.provider';
import {
  mapScbContactRow,
  ScbBusinessContactObservation,
} from '../scb-business-registry/contact/scb-business-contact-observation';
import {
  classifyContactFieldStatus,
  ScbContactFieldStatus,
} from './scb-contact-field-status';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import {
  normalizeEmailForComparison,
  normalizePhoneForComparison,
} from '../external-sources/contact-normalize';
import { SCB_COVERAGE_STALE_THRESHOLD_MS } from './scb-coverage.service';
import {
  BrfPopulationRunStatus,
  ScbContactPreviewRun,
} from '../../generated/prisma/client';

interface ExistingContactValues {
  emails: string[];
  phones: string[];
}

/** SCB-BRF-146: exakt organisationsnummer avgör OM en Brf hittas - detta uttrycker DÄRUTÖVER hur fyndet ska tolkas (se schema.prisma-kommentaren på `ScbContactPreviewItem.matchStatus`). */
export type ScbContactMatchStatus =
  'MATCHED' | 'NO_BRF' | 'MUNICIPALITY_CONFLICT' | 'DUPLICATE_ORG_NUMBER';

interface BrfMatchCandidate {
  id: string;
  name: string;
  municipality: string | null;
}

type BrfLookupResult =
  { kind: 'MATCH'; entry: BrfMatchCandidate } | { kind: 'DUPLICATE' };

/**
 * SCB-BRF-146 STEG 16/17: normaliserad jämförelse - "Ale" === " ale " ===
 * "ALE", men aldrig fuzzy/förkortad matchning. Exporterad så att
 * `ScbContactImportService` kan göra EXAKT samma kontroll server-side vid
 * import (aldrig en andra, parallell jämförelsedefinition - BRF-072A-
 * principen om delad urvalslogik).
 */
export function municipalitiesMatch(
  a: string | null,
  b: string | null,
): boolean {
  if (!a || !b) return false;
  return (
    a.trim().toLocaleLowerCase('sv-SE') === b.trim().toLocaleLowerCase('sv-SE')
  );
}

/**
 * BRF-023E DEL 6-12: skalar BRF-023D:s (synkrona, Askersund-lagom)
 * kontaktpreview till en PERSISTENT, ASYNKRON körning - samma
 * PENDING/RUNNING/COMPLETED/FAILED/CANCELLED-livscykel som
 * `BrfPopulationDiscoveryRun` (BRF-019J), men en HELT EGEN, minimal
 * modell (`ScbContactPreviewRun`/`ScbContactPreviewItem`) eftersom den
 * andra modellens fält (Bolagsverket-verifiering, crawl-kvalitet,
 * kandidatskapande) inte har någon motsvarighet här (DEL 7).
 *
 * DEL 2: den rena matchnings-/klassificeringslogiken (`mapScbContactRow`,
 * `classifyContactFieldStatus`, `buildActiveBrfFilterBody`,
 * `normalizeEmailForComparison`/`normalizePhoneForComparison`) är EXAKT
 * samma som BRF-023D - bara orkestreringslagret (synkront återgivet
 * resultat → asynkron, persisterad körning) är nytt.
 */
@Injectable()
export class ScbContactPreviewService implements OnModuleInit {
  private readonly logger = new Logger(ScbContactPreviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SCB_BUSINESS_REGISTRY_CLIENT)
    private readonly client: ScbBusinessRegistryClient | null,
    @Inject(ScbBusinessRegistryPopulationProvider)
    private readonly provider: ScbBusinessRegistryPopulationProvider | null,
  ) {}

  /** DEL 9 (allmän robusthet): samma orphan-återhämtning som ScbPopulationDiscoveryService.onModuleInit. */
  async onModuleInit(): Promise<void> {
    const orphaned = await this.prisma.scbContactPreviewRun.updateMany({
      where: { status: BrfPopulationRunStatus.RUNNING },
      data: {
        status: BrfPopulationRunStatus.FAILED,
        completedAt: new Date(),
        errorMessage:
          'Avbruten av en serveromstart (upptäckt vid uppstart). Starta en ny förhandsgranskning via POST /scb-discovery/contact-previews.',
      },
    });
    if (orphaned.count > 0) {
      this.logger.warn(
        `${orphaned.count} ScbContactPreviewRun-rad(er) var RUNNING vid uppstart - markerade FAILED.`,
      );
    }
  }

  /**
   * DEL 6/10: svarar snabbt med run-id (POST returnerar innan hämtningen
   * är klar). DEL 10: en vänlig applikationsnivå-kontroll FÖRE create()
   * (bra felmeddelande i normalfallet) - den FAKTISKA race-säkerheten
   * kommer från ett partiellt unikt index i databasen (migrationen), som
   * fångas via P2002 nedan om två requests ändå kapplöper.
   */
  async startPreview(
    municipalityCode: string,
  ): Promise<{ id: string; status: BrfPopulationRunStatus }> {
    if (!this.client || !this.provider) {
      throw new Error(
        'SCB Företagsregister är inte konfigurerat (certifikat/lösenord saknas i miljön).',
      );
    }
    const municipality = await this.prisma.municipality.findUnique({
      where: { code: municipalityCode },
      select: { name: true },
    });
    if (!municipality) {
      throw new BadRequestException(`Okänd kommunkod "${municipalityCode}".`);
    }

    const active = await this.prisma.scbContactPreviewRun.findFirst({
      where: {
        municipalityCode,
        status: {
          in: [BrfPopulationRunStatus.PENDING, BrfPopulationRunStatus.RUNNING],
        },
      },
    });
    if (active) {
      throw new ConflictException(
        `En SCB-kontaktförhandsgranskning för "${municipality.name}" pågår redan (run ${active.id}).`,
      );
    }

    let run: ScbContactPreviewRun;
    try {
      run = await this.prisma.scbContactPreviewRun.create({
        data: {
          municipalityCode,
          municipalityName: municipality.name,
        },
      });
    } catch (err) {
      if (isUniqueConstraintViolation(err)) {
        throw new ConflictException(
          `En SCB-kontaktförhandsgranskning för "${municipality.name}" startades samtidigt av en annan begäran.`,
        );
      }
      throw err;
    }

    void this.runInBackground(run.id, municipalityCode, municipality.name);

    return { id: run.id, status: run.status };
  }

  /** DEL 11: kooperativ avbrytning - satt av `cancelPreview()`, pollas mellan säkra steg nedan. */
  async cancelPreview(runId: string): Promise<void> {
    const run = await this.prisma.scbContactPreviewRun.findUnique({
      where: { id: runId },
    });
    if (!run) throw new NotFoundException(`Ingen körning med id "${runId}".`);
    if (
      run.status !== BrfPopulationRunStatus.PENDING &&
      run.status !== BrfPopulationRunStatus.RUNNING
    ) {
      throw new ConflictException(
        'Endast en pågående SCB-kontaktförhandsgranskning kan avbrytas.',
      );
    }
    await this.prisma.scbContactPreviewRun.update({
      where: { id: runId },
      data: { cancelRequestedAt: new Date() },
    });
  }

  /** DEL 6: pollningsendpointen läser ENDAST redan persisterad state - gör aldrig ett SCB-anrop. */
  async getRun(
    runId: string,
  ): Promise<ScbContactPreviewRun & { stale: boolean }> {
    const run = await this.prisma.scbContactPreviewRun.findUnique({
      where: { id: runId },
    });
    if (!run) throw new NotFoundException(`Ingen körning med id "${runId}".`);
    return { ...run, stale: isRunStale(run) };
  }

  /** DEL 24: historik - senaste körningarna, ev. filtrerat per kommun. */
  async listRuns(
    municipalityCode?: string,
  ): Promise<(ScbContactPreviewRun & { stale: boolean })[]> {
    const runs = await this.prisma.scbContactPreviewRun.findMany({
      where: municipalityCode ? { municipalityCode } : undefined,
      orderBy: { startedAt: 'desc' },
      take: 100,
    });
    return runs.map((run) => ({ ...run, stale: isRunStale(run) }));
  }

  /**
   * DEL 30: global sammanfattning ÖVER de senaste COMPLETED-körningarna per
   * kommun. `SUM(täljare)/SUM(nämnare)`, ALDRIG genomsnittet av
   * per-kommun-procenttal (samma princip som `ScbCoverageService.
   * getGlobalCoverage()`, BRF-023C). Läser ENDAST redan persisterad data -
   * gör aldrig ett SCB-anrop.
   */
  async getGlobalContactSummary(): Promise<{
    analyzedMunicipalities: number;
    populationTotalSum: number;
    matchedBrfSum: number;
    noBrfSum: number;
    withPhoneSum: number;
    withEmailSum: number;
    importableContactValues: number;
    importedContactValues: number;
    pendingReviewContactValues: number;
  }> {
    const allRuns = await this.prisma.scbContactPreviewRun.findMany({
      where: { status: BrfPopulationRunStatus.COMPLETED },
      orderBy: { completedAt: 'desc' },
    });
    // Senaste COMPLETED-körningen per kommun - äldre re-körningar av samma
    // kommun ska inte dubbelräknas i summan.
    const latestByMunicipality = new Map<string, ScbContactPreviewRun>();
    for (const run of allRuns) {
      if (!latestByMunicipality.has(run.municipalityCode)) {
        latestByMunicipality.set(run.municipalityCode, run);
      }
    }
    const latestRuns = [...latestByMunicipality.values()];

    const importableContactValues =
      await this.prisma.scbContactPreviewItem.count({
        where: {
          runId: { in: latestRuns.map((r) => r.id) },
          OR: [
            {
              phoneValidity: 'VALID',
              phoneStatus: { in: ['NEW', 'DIFFERENT_EXISTING_VALUE'] },
            },
            {
              emailValidity: 'VALID',
              emailStatus: { in: ['NEW', 'DIFFERENT_EXISTING_VALUE'] },
            },
          ],
        },
      });

    const [importedContactValues, pendingReviewContactValues] =
      await Promise.all([
        this.prisma.brfContact.count({
          where: {
            sourceReference: {
              source: { description: { contains: 'SCB Företagsregister' } },
            },
          },
        }),
        this.prisma.brfContact.count({
          where: {
            sourceReference: {
              source: { description: { contains: 'SCB Företagsregister' } },
            },
            verificationStatus: 'UNVERIFIED',
          },
        }),
      ]);

    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    return {
      analyzedMunicipalities: latestRuns.length,
      populationTotalSum: sum(latestRuns.map((r) => r.populationTotal)),
      matchedBrfSum: sum(latestRuns.map((r) => r.matchedBrfCount)),
      noBrfSum: sum(latestRuns.map((r) => r.noBrfCount)),
      withPhoneSum: sum(latestRuns.map((r) => r.withPhoneCount)),
      withEmailSum: sum(latestRuns.map((r) => r.withEmailCount)),
      importableContactValues,
      importedContactValues,
      pendingReviewContactValues,
    };
  }

  /** DEL 15: filter/sök sker CLIENT-SIDE mot denna redan persisterade lista - inget nytt SCB-anrop. */
  async getItems(runId: string) {
    const run = await this.prisma.scbContactPreviewRun.findUnique({
      where: { id: runId },
      select: { id: true },
    });
    if (!run) throw new NotFoundException(`Ingen körning med id "${runId}".`);
    return this.prisma.scbContactPreviewItem.findMany({
      where: { runId },
      orderBy: { scbName: 'asc' },
    });
  }

  /**
   * DEL 16/19/20/23: löser {itemId, field}-urval till {organisationNumber,
   * field}-par som `ScbContactImportService.importSelected()` (oförändrad,
   * DEL 2) kan konsumera. Kräver COMPLETED (aldrig import från en
   * pågående/misslyckad/avbruten körning). Om körningen är STALE görs
   * INGET SCB-anrop - anroparen (controllern) ansvarar för att returnera
   * SKIPPED_STALE per post istället.
   */
  async resolveItemsForImport(
    runId: string,
    selections: { itemId: string; field: 'PHONE' | 'EMAIL' }[],
  ): Promise<
    | { stale: true }
    | {
        stale: false;
        resolved: { organisationNumber: string; field: 'PHONE' | 'EMAIL' }[];
        itemIds: string[];
        // SCB-BRF-146 STEG 17/20: skickas vidare till ScbContactImportService
        // så den kan göra en EGEN, färsk kommun-konflikt-kontroll server-
        // side - importtjänsten litar aldrig på preview-postens redan
        // lagrade `matchStatus`.
        municipalityName: string;
      }
  > {
    const run = await this.getRun(runId);
    if (run.status !== BrfPopulationRunStatus.COMPLETED) {
      throw new ConflictException(
        'Körningen är inte klar (COMPLETED) - kan inte importera från den ännu.',
      );
    }
    if (run.stale) {
      return { stale: true };
    }

    const itemIds = selections.map((s) => s.itemId);
    const items = await this.prisma.scbContactPreviewItem.findMany({
      where: { id: { in: itemIds }, runId },
    });
    const byId = new Map(items.map((item) => [item.id, item]));

    const resolved: { organisationNumber: string; field: 'PHONE' | 'EMAIL' }[] =
      [];
    const resolvedItemIds: string[] = [];
    for (const selection of selections) {
      const item = byId.get(selection.itemId);
      if (!item) continue;
      resolved.push({
        organisationNumber: item.organisationNumber,
        field: selection.field,
      });
      resolvedItemIds.push(selection.itemId);
    }
    return {
      stale: false,
      resolved,
      itemIds: resolvedItemIds,
      municipalityName: run.municipalityName,
    };
  }

  // -------------------------------------------------------------------
  // Bakgrundskörning
  // -------------------------------------------------------------------

  private async isCancelled(runId: string): Promise<boolean> {
    const fresh = await this.prisma.scbContactPreviewRun.findUnique({
      where: { id: runId },
      select: { cancelRequestedAt: true },
    });
    return fresh?.cancelRequestedAt != null;
  }

  private async runInBackground(
    runId: string,
    municipalityCode: string,
    municipalityName: string,
  ): Promise<void> {
    try {
      await this.prisma.scbContactPreviewRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });

      if (await this.isCancelled(runId)) {
        await this.markCancelled(runId);
        return;
      }

      // DEL 5: count MÅSTE godkännas innan hämtning (samma disciplin som BRF-023B/D).
      const countResult =
        await this.provider!.countMunicipality(municipalityCode);
      if (countResult.tooLarge) {
        await this.prisma.scbContactPreviewRun.update({
          where: { id: runId },
          data: {
            status: BrfPopulationRunStatus.FAILED,
            completedAt: new Date(),
            populationTotal: countResult.count,
            errorMessage: `SCB-populationen för "${municipalityName}" (${countResult.count} rader) överskrider gränsen på ${SCB_MAX_FETCH_ROWS} - kontaktpreview stöder ingen partitionering i denna sprint.`,
          },
        });
        return;
      }
      // DEL 8: total känd direkt efter count-steget, INNAN fetch/matchning.
      await this.prisma.scbContactPreviewRun.update({
        where: { id: runId },
        data: { populationTotal: countResult.count },
      });

      if (await this.isCancelled(runId)) {
        await this.markCancelled(runId);
        return;
      }

      let rawRows: unknown;
      try {
        rawRows = await this.client!.fetchCompanies(
          buildActiveBrfFilterBody(municipalityCode),
        );
      } catch (err) {
        throw new Error(
          `SCB-hämtning misslyckades: ${err instanceof ScbBusinessRegistryError ? err.message : String(err)}`,
        );
      }
      const fetchedAt = new Date();
      const rows: Record<string, unknown>[] = Array.isArray(rawRows)
        ? (rawRows.filter((r) => typeof r === 'object' && r !== null) as Record<
            string,
            unknown
          >[])
        : [];
      const technicalErrors = Array.isArray(rawRows)
        ? rawRows.length - rows.length
        : 0;

      if (rows.length !== countResult.count) {
        throw new Error(
          `COUNT_FETCH_MISMATCH: SCB:s count-anrop gav ${countResult.count} men hamtaforetag returnerade ${rows.length} poster - resultatet kan inte betraktas som fullständigt/tillförlitligt.`,
        );
      }

      if (await this.isCancelled(runId)) {
        await this.markCancelled(runId, { fetchedAt });
        return;
      }

      const allObservations = rows.map((row) =>
        mapScbContactRow(row, { municipalityName, fetchedAt }),
      );

      // SCB-BRF-146 STEG 14/15: defense-in-depth - en post vars EGET
      // "Säteskommun, kod"-fält inte matchar den efterfrågade kommunen
      // tillhör INTE denna körnings population, oavsett varför SCB
      // returnerade den. Räknas separat, persisteras ALDRIG som ett item.
      // Ett `null`-kommunkod-fält (fältet saknades i SCB-svaret) räknas
      // INTE som en avvikelse - bara ett EXPLICIT annat kommunvärde gör.
      const observations = allObservations.filter(
        (o) => !o.municipalityCode || o.municipalityCode === municipalityCode,
      );
      const foreignMunicipalityCount =
        allObservations.length - observations.length;
      if (foreignMunicipalityCount > 0) {
        this.logger.warn(
          `ScbContactPreviewRun ${runId}: ${foreignMunicipalityCount} SCB-post(er) hade en avvikande egen kommunkod (förväntad "${municipalityCode}") - exkluderade från resultatet.`,
        );
      }

      const brfByOrgNumber = await this.loadBrfByOrgNumber();
      const matchedBrfIds = new Set<string>();
      for (const observation of observations) {
        if (!observation.organisationNumber) continue;
        const lookup = brfByOrgNumber.get(observation.organisationNumber);
        if (lookup?.kind === 'MATCH') matchedBrfIds.add(lookup.entry.id);
      }
      const existingByBrf = await this.loadExistingContactValues([
        ...matchedBrfIds,
      ]);

      const CHUNK_SIZE = 50;
      let processed = 0;
      let cancelledMidway = false;
      for (let i = 0; i < observations.length; i += CHUNK_SIZE) {
        if (await this.isCancelled(runId)) {
          cancelledMidway = true;
          break;
        }
        const chunk = observations.slice(i, i + CHUNK_SIZE);
        await this.prisma.scbContactPreviewItem.createMany({
          data: chunk.map((observation) =>
            this.toItemData(
              runId,
              observation,
              brfByOrgNumber,
              existingByBrf,
              municipalityName,
            ),
          ),
        });
        processed += chunk.length;
        // DEL 8: genuin, inte fabricerad, progress - reflekterar faktiskt
        // persisterade poster hittills.
        await this.prisma.scbContactPreviewRun.update({
          where: { id: runId },
          data: { processed },
        });
      }

      if (cancelledMidway) {
        await this.markCancelled(runId, { fetchedAt });
        return;
      }

      const summary = await this.aggregateSummary(runId);
      await this.prisma.scbContactPreviewRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.COMPLETED,
          completedAt: new Date(),
          fetchedAt,
          processed: observations.length,
          technicalErrors,
          foreignMunicipalityCount,
          ...summary,
        },
      });
    } catch (err) {
      this.logger.error(
        `ScbContactPreviewRun ${runId} misslyckades: ${(err as Error).message}`,
        (err as Error).stack,
      );
      await this.prisma.scbContactPreviewRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          errorMessage: (err as Error).message,
        },
      });
    }
  }

  private async markCancelled(
    runId: string,
    extra: { fetchedAt?: Date } = {},
  ): Promise<void> {
    await this.prisma.scbContactPreviewRun.update({
      where: { id: runId },
      data: {
        status: BrfPopulationRunStatus.CANCELLED,
        completedAt: new Date(),
        ...extra,
      },
    });
  }

  /** DEL 8/summering: räknar om de faktiskt persisterade posterna - alltid konsekvent med items-tabellen. */
  private async aggregateSummary(runId: string): Promise<{
    matchedBrfCount: number;
    noBrfCount: number;
    withPhoneCount: number;
    withEmailCount: number;
    withBothCount: number;
    withoutContactCount: number;
    newPhoneCount: number;
    newEmailCount: number;
    existingPhoneCount: number;
    existingEmailCount: number;
    differentExistingValueCount: number;
    invalidPhoneCount: number;
    ambiguousPhoneCount: number;
    invalidEmailCount: number;
  }> {
    const items = await this.prisma.scbContactPreviewItem.findMany({
      where: { runId },
      select: {
        matchStatus: true,
        phoneOriginal: true,
        phoneStatus: true,
        phoneValidity: true,
        emailOriginal: true,
        emailStatus: true,
        emailValidity: true,
      },
    });
    let matchedBrfCount = 0;
    let noBrfCount = 0;
    let withPhoneCount = 0;
    let withEmailCount = 0;
    let withBothCount = 0;
    let withoutContactCount = 0;
    let newPhoneCount = 0;
    let newEmailCount = 0;
    let existingPhoneCount = 0;
    let existingEmailCount = 0;
    let differentExistingValueCount = 0;
    let invalidPhoneCount = 0;
    let ambiguousPhoneCount = 0;
    let invalidEmailCount = 0;

    for (const item of items) {
      // SCB-BRF-146: `matchedBrfCount` betyder "säker, importerbar org.nr-
      // match" - MUNICIPALITY_CONFLICT/DUPLICATE_ORG_NUMBER räknas i
      // `noBrfCount` (ALDRIG importerbara, precis som NO_BRF), oavsett att
      // en MUNICIPALITY_CONFLICT-post har ett ifyllt `brfId` för visning.
      if (item.matchStatus === 'MATCHED') matchedBrfCount += 1;
      else noBrfCount += 1;

      const hasPhone = item.phoneOriginal !== null;
      const hasEmail = item.emailOriginal !== null;
      if (hasPhone) withPhoneCount += 1;
      if (hasEmail) withEmailCount += 1;
      if (hasPhone && hasEmail) withBothCount += 1;
      if (!hasPhone && !hasEmail) withoutContactCount += 1;

      if (item.phoneStatus === 'NEW') newPhoneCount += 1;
      if (item.phoneStatus === 'EXISTING') existingPhoneCount += 1;
      if (item.phoneStatus === 'DIFFERENT_EXISTING_VALUE')
        differentExistingValueCount += 1;
      if (item.phoneValidity === 'INVALID') invalidPhoneCount += 1;
      if (item.phoneValidity === 'AMBIGUOUS') ambiguousPhoneCount += 1;

      if (item.emailStatus === 'NEW') newEmailCount += 1;
      if (item.emailStatus === 'EXISTING') existingEmailCount += 1;
      if (item.emailStatus === 'DIFFERENT_EXISTING_VALUE')
        differentExistingValueCount += 1;
      if (item.emailValidity === 'INVALID') invalidEmailCount += 1;
    }

    return {
      matchedBrfCount,
      noBrfCount,
      withPhoneCount,
      withEmailCount,
      withBothCount,
      withoutContactCount,
      newPhoneCount,
      newEmailCount,
      existingPhoneCount,
      existingEmailCount,
      differentExistingValueCount,
      invalidPhoneCount,
      ambiguousPhoneCount,
      invalidEmailCount,
    };
  }

  private toItemData(
    runId: string,
    observation: ScbBusinessContactObservation,
    brfByOrgNumber: Map<string, BrfLookupResult>,
    existingByBrf: Map<string, ExistingContactValues>,
    municipalityName: string,
  ) {
    const lookup = observation.organisationNumber
      ? brfByOrgNumber.get(observation.organisationNumber)
      : undefined;

    let brfMatch: BrfMatchCandidate | undefined;
    let matchStatus: ScbContactMatchStatus;
    if (!lookup) {
      matchStatus = 'NO_BRF';
    } else if (lookup.kind === 'DUPLICATE') {
      // STEG 32: fler än en Brf delar samma normaliserade org.nr - ingen
      // automatisk gissning om vilken. `brfId` sätts ALDRIG i detta läge.
      matchStatus = 'DUPLICATE_ORG_NUMBER';
    } else {
      brfMatch = lookup.entry;
      matchStatus = municipalitiesMatch(
        lookup.entry.municipality,
        municipalityName,
      )
        ? 'MATCHED'
        : 'MUNICIPALITY_CONFLICT';
    }

    const existing = brfMatch
      ? (existingByBrf.get(brfMatch.id) ?? { emails: [], phones: [] })
      : { emails: [], phones: [] };

    const phoneStatus: ScbContactFieldStatus = classifyContactFieldStatus({
      normalizedValue: observation.phoneNormalized,
      isInvalid: observation.phoneValidity === 'INVALID',
      existingNormalizedValues: existing.phones,
    });
    const emailStatus: ScbContactFieldStatus = classifyContactFieldStatus({
      normalizedValue: observation.emailNormalized,
      isInvalid: observation.emailValidity === 'INVALID',
      existingNormalizedValues: existing.emails,
    });

    return {
      runId,
      organisationNumber: observation.organisationNumber ?? '',
      scbName: observation.officialName,
      // STEG 17: `brfId`/`brfName` fylls i för BÅDE MATCHED och
      // MUNICIPALITY_CONFLICT (en människa ska kunna se/länka till VILKEN
      // Brf org.nr:et pekar på, även när den blockeras från import) - men
      // ALDRIG för DUPLICATE_ORG_NUMBER (ingen entydig Brf att peka på).
      brfId: brfMatch?.id ?? null,
      brfName: brfMatch?.name ?? null,
      matchStatus,
      phoneOriginal: observation.phoneOriginal,
      phoneStatus,
      phoneValidity: observation.phoneValidity,
      emailOriginal: observation.emailOriginal,
      emailStatus,
      emailValidity: observation.emailValidity,
    };
  }

  private async loadBrfByOrgNumber(): Promise<Map<string, BrfLookupResult>> {
    const brfs = await this.prisma.brf.findMany({
      where: { organisationNumber: { not: null } },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
      },
    });
    const grouped = new Map<string, BrfMatchCandidate[]>();
    for (const brf of brfs) {
      if (!brf.organisationNumber) continue;
      const normalized = normalizeOrgNumberDigits(brf.organisationNumber);
      if (normalized.length !== 10) continue;
      const list = grouped.get(normalized) ?? [];
      list.push({ id: brf.id, name: brf.name, municipality: brf.municipality });
      grouped.set(normalized, list);
    }
    const result = new Map<string, BrfLookupResult>();
    for (const [orgNr, entries] of grouped) {
      result.set(
        orgNr,
        entries.length > 1
          ? { kind: 'DUPLICATE' }
          : { kind: 'MATCH', entry: entries[0] },
      );
    }
    return result;
  }

  /** DEL12/BRF-023D: jämförs mot REDAN LAGRADE BRF_GENERAL-kontakter - inte mot styrelsepersoner/förvaltare. */
  private async loadExistingContactValues(
    brfIds: string[],
  ): Promise<Map<string, ExistingContactValues>> {
    const result = new Map<string, ExistingContactValues>();
    if (brfIds.length === 0) return result;
    const contacts = await this.prisma.brfContact.findMany({
      where: { brfId: { in: brfIds }, category: 'BRF_GENERAL' },
      select: { brfId: true, email: true, phone: true },
    });
    for (const contact of contacts) {
      const entry = result.get(contact.brfId) ?? { emails: [], phones: [] };
      if (contact.email) {
        entry.emails.push(normalizeEmailForComparison(contact.email));
      }
      if (contact.phone) {
        entry.phones.push(normalizePhoneForComparison(contact.phone));
      }
      result.set(contact.brfId, entry);
    }
    return result;
  }
}

/** DEL 23: samma frescheshet-motivering som BRF-023C:s `SCB_COVERAGE_STALE_THRESHOLD_MS` (SCB uppdaterar Företagsregistret nattligen) - återanvänd oförändrad, inte en ny, konkurrerande policy. */
export function isRunStale(run: {
  status: BrfPopulationRunStatus;
  completedAt: Date | null;
}): boolean {
  if (run.status !== BrfPopulationRunStatus.COMPLETED || !run.completedAt) {
    return false;
  }
  return (
    Date.now() - run.completedAt.getTime() > SCB_COVERAGE_STALE_THRESHOLD_MS
  );
}

function isUniqueConstraintViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === 'P2002'
  );
}
