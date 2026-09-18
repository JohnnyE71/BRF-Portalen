/**
 * BRF-125 STEG 8/9/11 — DB-vändande orkestrering runt den rena
 * klassificeringslogiken i `../../lantmateriet/fastighetsindelning/designation-recovery.ts`.
 * Denna fil känner till Prisma/Nest; all faktisk klassificeringslogik
 * (parsning, normalisering, 9-vägs-utfall) ligger OFÖRÄNDRAT i den redan
 * testade, rena modulen. Placerad i en egen undermapp
 * `physical-address/designation-recovery/` - INTE direkt i
 * `physical-address/` (dit `physical-address.service.spec.ts` har ett
 * strukturellt, icke-rekursivt test som kräver att alla filer DÄR, utom den
 * uttryckliga skrivvägen `physical-identity-persistence.service.ts`, är
 * skrivfria) och INTE under `lantmateriet/` (dit
 * `lantmateriet-capability-probe.spec.ts` har motsvarande, REKURSIVA
 * strukturella krav - BRF-103A: INGEN fil under `src/lantmateriet/` får
 * importera Prisma, som bevis för att capability-integrationen förblir
 * läsbar/skrivfri).
 *
 * VIKTIG PRINCIP (sprintuppdraget, gäller hela denna tjänst): EXACT_MATCH
 * från en tidigare körning (t.ex. BRF-124:s pilot) är ALDRIG skäl nog att
 * skriva - varje körning gör ett NYTT, live-anrop och omvärderar alla guards.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { ExistingPropertyClaimant } from '../property-collision';
import {
  classifyDesignationCandidate,
  DesignationLookupFn,
  DesignationRecoveryCandidateInput,
  DesignationRecoveryOutcome,
  DesignationRecoveryResult,
  DESIGNATION_RECOVERY_METHOD_VERSION,
  FetchExistingClaimantsFn,
} from '../../lantmateriet/fastighetsindelning/designation-recovery';
import { FASTIGHETSINDELNING_DESIGNATION_LOOKUP } from '../../lantmateriet/fastighetsindelning/designation-recovery.tokens';
import type { FastighetsindelningDesignationLookup } from '../../lantmateriet/fastighetsindelning/designation-recovery.tokens';

export interface DesignationRecoveryRunResult extends DesignationRecoveryResult {
  /** Sant ENDAST i en skarp körning (`runPopulation()`) när skrivningen faktiskt gav VERIFIED. Alltid `false` i dry-run. */
  populated: boolean;
  /**
   * STEG 13 — kedjefullständighet för en FAKTISKT populerad kandidat (alltid
   * `null` om `populated` är `false`). Tvingar aldrig fram adress/byggnad -
   * rapporterar bara vad Lantmäteriets kedja faktiskt gav.
   */
  chainCompleteness: {
    propertyCount: number;
    hasAddress: boolean;
    hasBuilding: boolean;
  } | null;
}

export type DesignationRecoveryCounts = Record<
  DesignationRecoveryOutcome,
  number
>;

export interface DesignationRecoveryRunReport {
  results: DesignationRecoveryRunResult[];
  counts: DesignationRecoveryCounts;
  eligibleForPopulationCount: number;
  populatedCount: number;
  /** STEG 13 — bland de faktiskt populerade: hur många fick minst en adress/byggnad. */
  chainStats: {
    populatedWithAddress: number;
    populatedWithBuilding: number;
  };
}

function emptyCounts(): DesignationRecoveryCounts {
  return {
    EXACT_MATCH: 0,
    NO_MATCH: 0,
    AMBIGUOUS: 0,
    MUNICIPALITY_MISMATCH: 0,
    PARSE_FAILED: 0,
    SOURCE_INVALID: 0,
    ALREADY_VERIFIED: 0,
    CONFLICT: 0,
    ERROR: 0,
  };
}

function tally(
  results: readonly DesignationRecoveryResult[],
): DesignationRecoveryCounts {
  const counts = emptyCounts();
  for (const r of results) counts[r.outcome] += 1;
  return counts;
}

interface ProposedFieldsWithDesignation {
  propertyDesignation?: unknown;
}

function extractRawDesignation(proposedFields: unknown): string | null {
  if (!proposedFields || typeof proposedFields !== 'object') return null;
  const value = (proposedFields as ProposedFieldsWithDesignation)
    .propertyDesignation;
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * BRF-125 — orkestrerar hela flödet: kandidatunderlag (STEG 1/4) →
 * klassificering (STEG 5-7, ren logik) → dry-run-rapport (STEG 9) ELLER
 * skarp, guardad population (STEG 11) med append-only provenance (STEG 8)
 * för VARJE kandidat, oavsett utfall.
 */
@Injectable()
export class DesignationRecoveryService {
  private readonly logger = new Logger(DesignationRecoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly identityPersistence: PhysicalIdentityPersistenceService,
    @Inject(FASTIGHETSINDELNING_DESIGNATION_LOOKUP)
    private readonly fastighetsindelning: FastighetsindelningDesignationLookup,
  ) {}

  private readonly lookup: DesignationLookupFn = async (
    kommunnamn,
    trakt,
    enhet,
    block,
  ) => {
    if (!this.fastighetsindelning.enabled) {
      throw new Error(
        'Lantmäteriet fastighets-/byggnadskedja är inte aktiverad (LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED).',
      );
    }
    const result = await this.fastighetsindelning.getParcelByDesignation(
      kommunnamn,
      trakt,
      enhet,
      block,
    );
    return result.data;
  };

  private readonly fetchExistingClaimants: FetchExistingClaimantsFn = async (
    lantmaterietObjectId,
  ): Promise<readonly ExistingPropertyClaimant[]> => {
    const rows = await this.prisma.brfProperty.findMany({
      where: {
        lantmaterietObjectId,
        physicalAddress: { status: 'VERIFIED' },
      },
      select: { physicalAddress: { select: { brfId: true } } },
    });
    return rows.map((r) => ({ brfId: r.physicalAddress.brfId }));
  };

  /**
   * STEG 5 (MUNICIPALITY_MISMATCH-underlag) — SCB:s officiella kommunnamn,
   * ALDRIG en fritextjämförelse (samma etablerade princip som
   * `shared-address-risk.ts`).
   */
  async loadOfficialMunicipalities(): Promise<Set<string>> {
    const rows = await this.prisma.municipality.findMany({
      where: { active: true },
      select: { normalizedName: true },
    });
    return new Set(rows.map((r) => r.normalizedName.toUpperCase()));
  }

  /**
   * STEG 1/4 — kandidatunderlaget: varje `ExtractedFinding` av typen
   * `PROPERTY_FACTS_MENTION` med ett faktiskt extraherat `propertyDesignation`
   * (BRF-034/038-pipelinen), joinat mot BRF:ens EGEN, redan registrerade
   * kommun (aldrig en beteckning-härledd kommun) och den senast lästa fysiska
   * identitetsstatusen (STEG 4: "läs aktuell BRF" - ALDRIG en cachead status
   * från en tidigare sprint).
   *
   * `filterBrfIds`, om angiven, begränsar underlaget till EXAKT dessa BRF:er -
   * samma "kontrollerade chunkar"-princip som BRF-119/120B:s populationskörningar
   * redan använder (aldrig "alla på en gång" mot en delad, växande databas).
   *
   * DEDUPLICERING PER (BRF, NORMALISERAD BETECKNING) — BRF-127, ersätter
   * BRF-125:s per-BRF-deduplicering. VIKTIG SEMANTIK (sprintuppdraget):
   * "BRF → exakt 1 fastighetsbeteckning" får INTE längre antas - korrekt
   * semantik är BRF → 0..N PROPERTY_FACTS → 0..N unika fastighetsbeteckningar.
   * En förening nämner ofta SAMMA fastighetsbeteckning i FLERA
   * årsredovisningar (empiriskt: 417 fynd bland 176 unika föreningar i denna
   * databas) - sådan repetition dedupliceras FORTFARANDE till EN kandidat
   * per unik, normaliserad beteckningstext (ingen fuzzy matchning: exakt
   * textlikhet efter trim/whitespace-normalisering, aldrig en gissning om
   * att två OLIKA texter avser samma fastighet). Men en BRF som nämner FLERA
   * GENUINT OLIKA beteckningar (t.ex. tre skilda fastigheter i en och samma
   * årsredovisning - det bekräftade BRF-126-fallet) får nu EN kandidat PER
   * unik beteckning, inte längre bara en enda "vinnare". Inom en grupp
   * (samma beteckning nämnd flera gånger) väljs fortfarande den SENAST
   * skapade förekomsten som representant för gruppens metadata.
   *
   * Varje kandidat får även `alreadyResolvedNormalizedDesignations` - de
   * normaliserade beteckningar som REDAN har en persisterad, VERIFIED
   * `BrfProperty` för just den BRF:en (källa: append-only
   * `PropertyDesignationLookup` med outcome EXACT_MATCH, korsverifierat mot
   * faktiskt persisterade `BrfProperty.lantmaterietObjectId` - en
   * klassificering som ALDRIG skrevs, t.ex. pga ett senare fel, räknas alltså
   * inte som "redan löst"). Detta låter `classifyDesignationCandidate()`
   * skilja "denna EXAKTA fastighet är redan klar" (idempotent skip) från
   * "BRF:en är VERIFIED men för en ANNAN fastighet" (en ny multi-property-
   * kandidat) - se STEG 4-7 i `../../lantmateriet/fastighetsindelning/designation-recovery.ts`.
   */
  async loadCandidates(
    filterBrfIds?: readonly string[],
  ): Promise<DesignationRecoveryCandidateInput[]> {
    const findings = await this.prisma.extractedFinding.findMany({
      where: {
        findingType: 'PROPERTY_FACTS_MENTION',
        ...(filterBrfIds ? { brfId: { in: [...filterBrfIds] } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: {
        brfId: true,
        proposedFields: true,
        createdAt: true,
        brf: { select: { municipality: true } },
        documentText: { select: { documentId: true } },
        sourceReference: { select: { excerpt: true } },
      },
    });
    const brfIds = Array.from(new Set(findings.map((f) => f.brfId)));
    const physicalRows = await this.prisma.brfPhysicalAddress.findMany({
      where: { brfId: { in: brfIds } },
      select: {
        brfId: true,
        status: true,
        properties: { select: { lantmaterietObjectId: true } },
      },
    });
    const statusByBrf = new Map(physicalRows.map((r) => [r.brfId, r.status]));
    const persistedObjectIdsByBrf = new Map(
      physicalRows.map((r) => [
        r.brfId,
        new Set(
          r.properties
            .map((p) => p.lantmaterietObjectId)
            .filter((id): id is string => id !== null),
        ),
      ]),
    );

    // BRF-127 — det oberoende, append-only idempotenslogget: senaste
    // EXACT_MATCH-klassificeringen per (brfId, normalizedDesignation). Denna
    // BEHÖVER inte betyda att skrivningen faktiskt lyckades (se docstring
    // ovan) - därför korsverifieras varje träff mot `persistedObjectIdsByBrf`
    // innan den räknas som "redan löst" nedan.
    const priorExactMatches = brfIds.length
      ? await this.prisma.propertyDesignationLookup.findMany({
          where: {
            brfId: { in: brfIds },
            outcome: 'EXACT_MATCH',
            lantmaterietObjectId: { not: null },
          },
          orderBy: { lookedUpAt: 'asc' },
          select: {
            brfId: true,
            normalizedDesignation: true,
            lantmaterietObjectId: true,
          },
        })
      : [];
    const alreadyResolvedByBrf = new Map<string, Set<string>>();
    for (const row of priorExactMatches) {
      const persistedIds = persistedObjectIdsByBrf.get(row.brfId);
      if (!persistedIds || !row.lantmaterietObjectId) continue;
      if (!persistedIds.has(row.lantmaterietObjectId)) continue;
      const set = alreadyResolvedByBrf.get(row.brfId);
      if (set) set.add(row.normalizedDesignation);
      else
        alreadyResolvedByBrf.set(
          row.brfId,
          new Set([row.normalizedDesignation]),
        );
    }

    interface FindingWithDesignation {
      brfId: string;
      knownMunicipality: string | null;
      rawSnippet: string;
      normalized: string;
      sourceDocumentId: string;
      sourceEvidenceText: string;
      createdAt: Date;
    }
    const byBrf = new Map<string, FindingWithDesignation[]>();
    for (const f of findings) {
      const rawSnippet = extractRawDesignation(f.proposedFields);
      if (!rawSnippet) continue;
      const entry: FindingWithDesignation = {
        brfId: f.brfId,
        knownMunicipality: f.brf.municipality,
        rawSnippet,
        normalized: rawSnippet.trim().replace(/\s+/g, ' ').toUpperCase(),
        sourceDocumentId: f.documentText.documentId,
        sourceEvidenceText: f.sourceReference.excerpt ?? rawSnippet,
        createdAt: f.createdAt,
      };
      const existing = byBrf.get(f.brfId);
      if (existing) existing.push(entry);
      else byBrf.set(f.brfId, [entry]);
    }

    const candidates: DesignationRecoveryCandidateInput[] = [];
    for (const [brfId, entries] of byBrf) {
      const groupsByNormalized = new Map<string, FindingWithDesignation[]>();
      for (const e of entries) {
        const group = groupsByNormalized.get(e.normalized);
        if (group) group.push(e);
        else groupsByNormalized.set(e.normalized, [e]);
      }
      const alreadyResolved = Array.from(alreadyResolvedByBrf.get(brfId) ?? []);
      // BRF-127: EN kandidat PER unik normaliserad beteckning - inte längre
      // en enda "vinnare" per BRF (se docstring ovan för motivering).
      for (const group of groupsByNormalized.values()) {
        const winner = group[group.length - 1]; // redan orderBy createdAt asc
        candidates.push({
          brfId,
          knownMunicipality: winner.knownMunicipality,
          rawSnippet: winner.rawSnippet,
          sourceDocumentId: winner.sourceDocumentId,
          sourceEvidenceText: winner.sourceEvidenceText,
          existingStatus: statusByBrf.get(brfId) ?? null,
          alreadyResolvedNormalizedDesignations: alreadyResolved,
        });
      }
    }
    return candidates;
  }

  private async classifyOne(
    candidate: DesignationRecoveryCandidateInput,
    officialMunicipalities: Set<string>,
  ): Promise<DesignationRecoveryResult> {
    try {
      return await classifyDesignationCandidate(
        candidate,
        officialMunicipalities,
        this.lookup,
        this.fetchExistingClaimants,
      );
    } catch (err) {
      // classifyDesignationCandidate() fångar redan sina egna interna fel som
      // ERROR - denna catch är ett sista skyddsnät mot ett oväntat kastat fel
      // (t.ex. en bugg i en guard), så en enskild kandidat ALDRIG kan avbryta
      // hela körningen (STEG 11: "fel på en BRF ska inte påverka övriga").
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Fastighetsbeteckning-klassificering: oväntat fel för BRF ${candidate.brfId}: ${reason}`,
      );
      return {
        brfId: candidate.brfId,
        outcome: 'ERROR',
        reason,
        rawDesignation: candidate.rawSnippet,
        normalizedDesignation: candidate.rawSnippet.trim(),
        lookupMunicipality: candidate.knownMunicipality,
        trakt: null,
        block: null,
        enhet: null,
        normalizationSafety: 'NORMALIZED_SAFE',
        lantmaterietObjectId: null,
        registerenhetsreferens: null,
        eligibleForPopulation: false,
      };
    }
  }

  /**
   * STEG 9 — klassificerar SAMTLIGA kandidater mot AKTUELL data. Gör
   * Lantmäteriet-anrop (för kandidater som klarar de tidiga guarderna) men
   * INGA databasskrivningar alls - varken provenance eller fysisk identitet.
   */
  async runDryRun(
    filterBrfIds?: readonly string[],
  ): Promise<DesignationRecoveryRunReport> {
    const [candidates, officialMunicipalities] = await Promise.all([
      this.loadCandidates(filterBrfIds),
      this.loadOfficialMunicipalities(),
    ]);
    const results: DesignationRecoveryRunResult[] = [];
    for (const candidate of candidates) {
      const result = await this.classifyOne(candidate, officialMunicipalities);
      results.push({ ...result, populated: false, chainCompleteness: null });
    }
    return {
      results,
      counts: tally(results),
      eligibleForPopulationCount: results.filter((r) => r.eligibleForPopulation)
        .length,
      populatedCount: 0,
      chainStats: { populatedWithAddress: 0, populatedWithBuilding: 0 },
    };
  }

  /**
   * STEG 11 — som `runDryRun()`, men för varje kandidat: (1) skriver ALLTID
   * en `PropertyDesignationLookup`-rad (append-only provenance, STEG 8) med
   * det FAKTISKA slututfallet, (2) om och ENDAST om utfallet är EXACT_MATCH,
   * anropar den redan guardade `verifyAndPersistFromRegisterenhet()` (som
   * omvärderar degraderings-/kollisionsskydden EN GÅNG TILL, oberoende av
   * klassificeringen ovan). Ett fel på EN kandidat stoppar aldrig övriga -
   * varje kandidat är sin egen, isolerade enhet (restart-safe: en omkörning
   * klassificerar bara om, skriver aldrig en degraderad identitet).
   */
  async runPopulation(
    filterBrfIds?: readonly string[],
  ): Promise<DesignationRecoveryRunReport> {
    const [candidates, officialMunicipalities] = await Promise.all([
      this.loadCandidates(filterBrfIds),
      this.loadOfficialMunicipalities(),
    ]);
    const results: DesignationRecoveryRunResult[] = [];
    for (const candidate of candidates) {
      let result = await this.classifyOne(candidate, officialMunicipalities);
      let populated = false;
      let chainCompleteness: DesignationRecoveryRunResult['chainCompleteness'] =
        null;

      if (result.eligibleForPopulation && result.registerenhetsreferens) {
        try {
          // STEG 8 (BRF-127): beslutet mellan förstagångsverifiering och
          // additivt tillägg baseras ALLTID på en FÄRSK statusläsning här,
          // vid skrivtillfället - ALDRIG på `candidate.existingStatus`
          // (en stillastående ögonblicksbild från `loadCandidates()`, som
          // kan vara föråldrad t.ex. om en TIDIGARE kandidat i SAMMA
          // körning just gjorde BRF:en VERIFIED för första gången).
          const freshRow = await this.prisma.brfPhysicalAddress.findUnique({
            where: { brfId: candidate.brfId },
            select: { status: true },
          });

          if (freshRow?.status === 'VERIFIED') {
            // BRF:en är REDAN VERIFIED - detta är en multi-property-kandidat.
            // Additiv skrivväg: rör ALDRIG befintliga fastigheter, degraderar
            // ALDRIG identiteten vid en avvisning (STEG 7: property-collision-
            // guarden är oförändrad, men träffar bara DETTA tillägg).
            const addResult =
              await this.identityPersistence.addPropertyFromRegisterenhet(
                candidate.brfId,
                result.registerenhetsreferens,
                result.normalizedDesignation,
              );
            populated = addResult.added;
            if (populated) {
              chainCompleteness = {
                propertyCount: addResult.identity.properties.length,
                hasAddress: addResult.identity.addresses.length > 0,
                hasBuilding: addResult.identity.buildings.length > 0,
              };
            } else if (addResult.rejectionReason === 'COLLISION') {
              result = {
                ...result,
                outcome: 'CONFLICT',
                eligibleForPopulation: false,
                reason:
                  'Additiv fastighetsskrivning avvisades av property-collision-guarden - registerenheten är redan VERIFIED för en annan förening. Den befintliga identiteten för denna BRF påverkades inte.',
              };
            } else if (addResult.rejectionReason === 'ALREADY_PRESENT') {
              // Idempotens: exakt denna fastighet finns redan - ingen ny
              // mutation, men inget FEL heller.
              result = {
                ...result,
                outcome: 'ALREADY_VERIFIED',
                eligibleForPopulation: false,
                reason:
                  'Fastigheten är redan persisterad för denna BRF (additiv skrivning, idempotent).',
              };
            } else {
              result = {
                ...result,
                outcome: 'ERROR',
                eligibleForPopulation: false,
                reason: `Additiv fastighetsskrivning kunde inte reproducera fastigheten (orsak: ${addResult.rejectionReason}) - se identitetens egna anteckningar.`,
              };
            }
          } else {
            const identity =
              await this.identityPersistence.verifyAndPersistFromRegisterenhet(
                candidate.brfId,
                result.registerenhetsreferens,
                result.normalizedDesignation,
              );
            populated = identity.status === 'VERIFIED';
            if (populated) {
              chainCompleteness = {
                propertyCount: identity.properties.length,
                hasAddress: identity.addresses.length > 0,
                hasBuilding: identity.buildings.length > 0,
              };
            } else if (identity.status === 'CONFLICT') {
              // Det oberoende post-resolution-guard-lagret (checkPropertyCollision,
              // körs EN GÅNG TILL inuti verifyAndPersistFromRegisterenhet) hittade
              // en kollision som klassificeringsstegets EGEN kollisionskoll inte
              // fångade (t.ex. ett race mot en samtidig annan körning).
              result = {
                ...result,
                outcome: 'CONFLICT',
                eligibleForPopulation: false,
                reason:
                  'Ett oberoende guard-lager vid den skarpa skrivningen (property-collision) avvisade populationen - se identitetens egna anteckningar för orsak.',
              };
            } else {
              // Klassificeringen gav EXACT_MATCH (en fastighetsyta hittades via
              // beteckning-sökningen), men den OBEROENDE registerenhet-baserade
              // kedjeupplösningen (Fastighetsindelning getParcelByRegisterenhet)
              // reproducerade ingen fastighet - en teknisk inkonsekvens mellan
              // Fastighetsindelnings två sökvägar, INTE en kollision. Rapporteras
              // som ERROR (kan vara transient, en omkörning kan lyckas) - gissar
              // aldrig att detta betyder att beteckningen var fel.
              result = {
                ...result,
                outcome: 'ERROR',
                eligibleForPopulation: false,
                reason:
                  'Den oberoende registerenhet-baserade kedjeupplösningen kunde inte reproducera fastigheten (status: ' +
                  identity.status +
                  ') - se identitetens egna anteckningar för orsak.',
              };
            }
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Fastighetsbeteckning-population: skrivning misslyckades för BRF ${candidate.brfId}: ${reason}`,
          );
          result = {
            ...result,
            outcome: 'ERROR',
            eligibleForPopulation: false,
            reason: `Populationsskrivning misslyckades: ${reason}`,
          };
        }
      }

      await this.prisma.propertyDesignationLookup.create({
        data: {
          brfId: candidate.brfId,
          sourceDocumentId: candidate.sourceDocumentId,
          sourceEvidenceText: candidate.sourceEvidenceText,
          rawDesignation: result.rawDesignation,
          normalizedDesignation: result.normalizedDesignation,
          lookupMunicipality: result.lookupMunicipality,
          trakt: result.trakt,
          block: result.block,
          enhet: result.enhet,
          lantmaterietObjectId: result.lantmaterietObjectId,
          registerenhetsreferens: result.registerenhetsreferens,
          outcome: result.outcome,
          method: DESIGNATION_RECOVERY_METHOD_VERSION,
        },
      });

      results.push({ ...result, populated, chainCompleteness });
    }
    return {
      results,
      counts: tally(results),
      eligibleForPopulationCount: results.filter((r) => r.eligibleForPopulation)
        .length,
      populatedCount: results.filter((r) => r.populated).length,
      chainStats: {
        populatedWithAddress: results.filter(
          (r) => r.chainCompleteness?.hasAddress,
        ).length,
        populatedWithBuilding: results.filter(
          (r) => r.chainCompleteness?.hasBuilding,
        ).length,
      },
    };
  }
}
