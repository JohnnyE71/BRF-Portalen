/**
 * BRF-129 — STEG 2 (inventering/detaljvy, DB-only), STEG 3 (orsaksklassificering,
 * återanvänder den rena `classifyExceptionReason()`), STEG 6/7 (gransknings-
 * beslut + guardad skarp skrivning). Denna tjänst känner till Prisma/Nest;
 * all ren klassificeringslogik ligger i `physical-identity-exception-reason.ts`
 * (STEG 3) och `physical-identity-exception-review-version.ts` (STEG 6).
 *
 * VIKTIGA REGLER FÖR DENNA TJÄNST (sprintuppdraget, se CLAUDE.md `## Fysisk
 * identitet`):
 * - `GET`-vägarna (`listExceptions`/`getExceptionDetail`) gör ALDRIG ett nytt
 *   Lantmäteriet-anrop - de läser ENDAST redan persisterad data.
 * - En BRF med `existingStatus === 'CONFLICT'` FÅR ALDRIG skrivas till via
 *   `APPROVE_EXACT_MATCH` här - CONFLICT löses inte av detta granskningsflöde
 *   (STEG 9 är en separat, READ-ONLY revision utan bulk-resolution). Detta är
 *   den tjänstspecifika kontroll CLAUDE.md kräver av VARJE ny skrivväg, eftersom
 *   `decidePhysicalIdentityPersistence()` bara skyddar en redan VERIFIED rad.
 * - Ett beslut skriver ALDRIG över/raderar ett `ExtractedFinding` eller en
 *   `PropertyDesignationLookup`-rad - all evidens är append-only, permanent.
 */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import {
  classifyExceptionReason,
  ExceptionReasonInput,
  PhysicalIdentityExceptionReason as ReasonLiteral,
} from './physical-identity-exception-reason';
import { computeExceptionReviewVersion } from './physical-identity-exception-review-version';
import {
  PhysicalIdentityExceptionDecision,
  PhysicalIdentityExceptionReason,
  PhysicalIdentityFindingClassification,
  PropertyDesignationOutcome,
} from '../../../generated/prisma/client';

/** STEG 3/9 — utfall som REQUIRES mänsklig granskning. EXACT_MATCH/ALREADY_VERIFIED är aldrig exceptions. */
export const EXCEPTION_OUTCOMES: readonly PropertyDesignationOutcome[] = [
  'AMBIGUOUS',
  'NO_MATCH',
  'CONFLICT',
  'MUNICIPALITY_MISMATCH',
  'PARSE_FAILED',
  'SOURCE_INVALID',
  'ERROR',
];

export interface ExceptionListItem {
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  municipality: string | null;
  normalizedDesignation: string;
  outcome: PropertyDesignationOutcome;
  suggestedReason: ReasonLiteral;
  lookupId: string;
  lookedUpAt: Date;
  currentPhysicalIdentityStatus: string;
  latestDecision: PhysicalIdentityExceptionDecision | null;
  latestClassification: PhysicalIdentityFindingClassification | null;
  isOpen: boolean;
}

export interface ExceptionDetail extends ExceptionListItem {
  lookupHistory: {
    id: string;
    rawDesignation: string;
    outcome: PropertyDesignationOutcome;
    reason: string | null;
    trakt: string | null;
    block: string | null;
    enhet: number | null;
    lantmaterietObjectId: string | null;
    registerenhetsreferens: string | null;
    method: string;
    lookedUpAt: Date;
    sourceEvidenceText: string;
    sourceDocumentId: string | null;
  }[];
  reviewHistory: {
    id: string;
    decision: PhysicalIdentityExceptionDecision;
    reason: PhysicalIdentityExceptionReason;
    classification: PhysicalIdentityFindingClassification | null;
    canonicalDesignation: string | null;
    decisionNote: string;
    decidedAt: Date;
    decidedById: string | null;
  }[];
  otherKnownDesignationsForBrf: string[];
  currentPhysicalIdentity: {
    status: string;
    properties: { objectId: string; designation: string | null }[];
  };
  reviewVersion: string;
}

export interface SubmitDecisionInput {
  brfId: string;
  normalizedDesignation: string;
  reviewVersion: string;
  decision: PhysicalIdentityExceptionDecision;
  reason: PhysicalIdentityExceptionReason;
  decisionNote: string;
  /** Krävs för APPROVE_EXACT_MATCH - den registerenhet en människa manuellt bekräftat (t.ex. via STEG 4-utredning). */
  resolvedRegisterenhetsreferens?: string;
  /** Krävs för MARK_CANONICAL_EQUIVALENT - måste vara en av BRF:ens REDAN lösta normaliserade beteckningar. */
  canonicalDesignation?: string;
  decidedById?: string;
}

export interface SubmitDecisionResult {
  reviewId: string;
  decision: PhysicalIdentityExceptionDecision;
  populated: boolean;
  physicalIdentityStatus: string;
}

@Injectable()
export class PhysicalIdentityExceptionService {
  private readonly logger = new Logger(PhysicalIdentityExceptionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly identityPersistence: PhysicalIdentityPersistenceService,
  ) {}

  /**
   * STEG 2 — alla normaliserade-beteckningar som REDAN har en lyckad
   * klassificering (EXACT_MATCH eller ALREADY_VERIFIED) för denna BRF. Läses
   * FÄRSKT vid varje anrop - används ENDAST för att FÖRESLÅ en trolig
   * typo-/OCR-variant åt granskaren (se `classifyExceptionReason()`), aldrig
   * för att skriva något.
   */
  private async loadOtherKnownDesignations(brfId: string): Promise<string[]> {
    const rows = await this.prisma.propertyDesignationLookup.findMany({
      where: {
        brfId,
        outcome: { in: ['EXACT_MATCH', 'ALREADY_VERIFIED'] },
      },
      select: { normalizedDesignation: true },
      distinct: ['normalizedDesignation'],
    });
    return rows.map((r) => r.normalizedDesignation);
  }

  /** STEG 2 — läser aktuell fysisk identitetsstatus (`getStored()`, aldrig ett nytt Lantmäteriet-anrop). */
  private async loadCurrentPhysicalIdentityStatus(
    brfId: string,
  ): Promise<{ status: string; propertyObjectIds: string[] }> {
    const identity = await this.identityPersistence.getStored(brfId);
    return {
      status: identity.status,
      propertyObjectIds: identity.properties
        .map((p) => p.objectId)
        .filter((id): id is string => id !== null),
    };
  }

  /**
   * STEG 2 — inventeringslistan: senaste uppslagsraden PER (brf, normaliserad
   * beteckning) BLAND DE PAR SOM NÅGON GÅNG HAFT ETT EXCEPTION-UTFALL - men
   * "senaste" avgörs mot HELA lookup-historiken (alla utfall), inte bara
   * exception-raderna. Detta är AVSIKTLIGT: om en senare, ny rad (t.ex. ett
   * manuellt APPROVE_EXACT_MATCH-beslut, se `submitDecision()`, eller en
   * framtida omkörning av den automatiska pipelinen) gav EXACT_MATCH/
   * ALREADY_VERIFIED, är paret INTE längre en aktuell exception - det ska då
   * försvinna ur KÖN (men hela historiken finns kvar, oförändrad, via
   * `getExceptionDetail()`s `lookupHistory`). Ett granskningsbeslut som
   * ENDAST sätter en `classification` (REJECT_FINDING/MARK_CANONICAL_EQUIVALENT/
   * MARK_CONFLICT/KEEP_UNRESOLVED, som INTE skapar en ny lookup-rad) lämnar
   * paret kvar i listan - `isOpen` skiljer "väntar på beslut" från "redan
   * granskat och dokumenterat".
   */
  async listExceptions(): Promise<ExceptionListItem[]> {
    const exceptionKeys = await this.prisma.propertyDesignationLookup.findMany({
      where: { outcome: { in: [...EXCEPTION_OUTCOMES] } },
      select: { brfId: true, normalizedDesignation: true },
      distinct: ['brfId', 'normalizedDesignation'],
    });
    if (exceptionKeys.length === 0) return [];
    const relevantKeys = new Set(
      exceptionKeys.map((k) => `${k.brfId}::${k.normalizedDesignation}`),
    );
    const brfIds = Array.from(new Set(exceptionKeys.map((k) => k.brfId)));

    const allRows = await this.prisma.propertyDesignationLookup.findMany({
      where: { brfId: { in: brfIds } },
      orderBy: { lookedUpAt: 'asc' },
      include: {
        brf: {
          select: {
            id: true,
            name: true,
            organisationNumber: true,
            municipality: true,
          },
        },
      },
    });

    const latestByKey = new Map<string, (typeof allRows)[number]>();
    for (const row of allRows) {
      const key = `${row.brfId}::${row.normalizedDesignation}`;
      if (!relevantKeys.has(key)) continue;
      latestByKey.set(key, row);
    }
    // Ett par vars FAKTISKA senaste rad nu är EXACT_MATCH/ALREADY_VERIFIED är
    // inte längre en aktuell exception - se moduldoc ovan.
    for (const [key, row] of latestByKey) {
      if (!EXCEPTION_OUTCOMES.includes(row.outcome)) {
        latestByKey.delete(key);
      }
    }
    const reviews = brfIds.length
      ? await this.prisma.physicalIdentityExceptionReview.findMany({
          where: { brfId: { in: brfIds } },
          orderBy: { decidedAt: 'asc' },
        })
      : [];
    const latestReviewByKey = new Map<string, (typeof reviews)[number]>();
    for (const r of reviews) {
      latestReviewByKey.set(`${r.brfId}::${r.normalizedDesignation}`, r);
    }

    const results: ExceptionListItem[] = [];
    for (const [key, row] of latestByKey) {
      const latestReview = latestReviewByKey.get(key) ?? null;
      const identity = await this.loadCurrentPhysicalIdentityStatus(row.brfId);
      const otherKnown = await this.loadOtherKnownDesignations(row.brfId);
      const suggestedReason = classifyExceptionReason(
        this.toReasonInput(row, otherKnown, identity.status),
      );
      results.push({
        brfId: row.brfId,
        brfName: row.brf.name,
        organisationNumber: row.brf.organisationNumber,
        municipality: row.brf.municipality,
        normalizedDesignation: row.normalizedDesignation,
        outcome: row.outcome,
        suggestedReason,
        lookupId: row.id,
        lookedUpAt: row.lookedUpAt,
        currentPhysicalIdentityStatus: identity.status,
        latestDecision: latestReview?.decision ?? null,
        latestClassification: latestReview?.classification ?? null,
        isOpen: !latestReview || latestReview.decision === 'KEEP_UNRESOLVED',
      });
    }
    return results.sort(
      (a, b) => a.lookedUpAt.getTime() - b.lookedUpAt.getTime(),
    );
  }

  private toReasonInput(
    row: {
      outcome: PropertyDesignationOutcome;
      normalizedDesignation: string;
      reason?: string | null;
    },
    otherKnownDesignationsForBrf: readonly string[],
    currentPhysicalIdentityStatus: string,
  ): ExceptionReasonInput {
    return {
      outcome: row.outcome,
      normalizedDesignation: row.normalizedDesignation,
      otherKnownDesignationsForBrf,
      brfAlreadyVerified: currentPhysicalIdentityStatus === 'VERIFIED',
      lookupReasonText: row.reason ?? null,
    };
  }

  /**
   * STEG 2 — full läsbar kontext för EN exception: hela lookup- och
   * granskningshistoriken, aktuell fysisk identitet och en färsk
   * `reviewVersion` (STEG 6). Gör ALDRIG ett nytt Lantmäteriet-anrop.
   */
  async getExceptionDetail(
    brfId: string,
    normalizedDesignation: string,
  ): Promise<ExceptionDetail> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
      },
    });
    if (!brf) {
      throw new NotFoundException(`Ingen BRF med id ${brfId}.`);
    }

    const lookupHistory = await this.prisma.propertyDesignationLookup.findMany({
      where: { brfId, normalizedDesignation },
      orderBy: { lookedUpAt: 'asc' },
    });
    if (lookupHistory.length === 0) {
      throw new NotFoundException(
        `Ingen fastighetsbeteckning-uppslagshistorik för BRF ${brfId} / "${normalizedDesignation}".`,
      );
    }
    const latestLookup = lookupHistory[lookupHistory.length - 1];

    const reviewHistory =
      await this.prisma.physicalIdentityExceptionReview.findMany({
        where: { brfId, normalizedDesignation },
        orderBy: { decidedAt: 'asc' },
      });
    const latestReview = reviewHistory[reviewHistory.length - 1] ?? null;

    const identity = await this.loadCurrentPhysicalIdentityStatus(brfId);
    const otherKnown = await this.loadOtherKnownDesignations(brfId);
    const suggestedReason = classifyExceptionReason(
      this.toReasonInput(latestLookup, otherKnown, identity.status),
    );

    const reviewVersion = computeExceptionReviewVersion({
      lookupId: latestLookup.id,
      outcome: latestLookup.outcome,
      lantmaterietObjectId: latestLookup.lantmaterietObjectId,
      currentPhysicalIdentityStatus: identity.status,
      existingPropertyObjectIds: identity.propertyObjectIds,
      priorReviewCount: reviewHistory.length,
    });

    const storedIdentity = await this.identityPersistence.getStored(brfId);

    return {
      brfId,
      brfName: brf.name,
      organisationNumber: brf.organisationNumber,
      municipality: brf.municipality,
      normalizedDesignation,
      outcome: latestLookup.outcome,
      suggestedReason,
      lookupId: latestLookup.id,
      lookedUpAt: latestLookup.lookedUpAt,
      currentPhysicalIdentityStatus: identity.status,
      latestDecision: latestReview?.decision ?? null,
      latestClassification: latestReview?.classification ?? null,
      isOpen: !latestReview || latestReview.decision === 'KEEP_UNRESOLVED',
      lookupHistory: lookupHistory.map((r) => ({
        id: r.id,
        rawDesignation: r.rawDesignation,
        outcome: r.outcome,
        reason: null,
        trakt: r.trakt,
        block: r.block,
        enhet: r.enhet,
        lantmaterietObjectId: r.lantmaterietObjectId,
        registerenhetsreferens: r.registerenhetsreferens,
        method: r.method,
        lookedUpAt: r.lookedUpAt,
        sourceEvidenceText: r.sourceEvidenceText,
        sourceDocumentId: r.sourceDocumentId,
      })),
      reviewHistory: reviewHistory.map((r) => ({
        id: r.id,
        decision: r.decision,
        reason: r.reason,
        classification: r.classification,
        canonicalDesignation: r.canonicalDesignation,
        decisionNote: r.decisionNote,
        decidedAt: r.decidedAt,
        decidedById: r.decidedById,
      })),
      otherKnownDesignationsForBrf: otherKnown,
      currentPhysicalIdentity: {
        status: storedIdentity.status,
        properties: storedIdentity.properties.map((p) => ({
          objectId: p.objectId,
          designation: p.designation,
        })),
      },
      reviewVersion,
    };
  }

  /**
   * STEG 6/7 — tillämpar ETT granskningsbeslut. Kontrollerar `reviewVersion`
   * FÖRE något annat (stale-write-skydd, samma mönster som BRF-114:s
   * `computeReviewVersion()`), sedan beslutstypsspecifik preflight, och
   * SKRIVER (append-only granskningsrad + ev. skarp fysisk identitet)
   * ENDAST om samtliga guards passerar.
   */
  async submitDecision(
    input: SubmitDecisionInput,
  ): Promise<SubmitDecisionResult> {
    const lookupHistory = await this.prisma.propertyDesignationLookup.findMany({
      where: {
        brfId: input.brfId,
        normalizedDesignation: input.normalizedDesignation,
      },
      orderBy: { lookedUpAt: 'asc' },
    });
    if (lookupHistory.length === 0) {
      throw new NotFoundException(
        `Ingen fastighetsbeteckning-uppslagshistorik för BRF ${input.brfId} / "${input.normalizedDesignation}".`,
      );
    }
    const latestLookup = lookupHistory[lookupHistory.length - 1];

    const reviewHistory =
      await this.prisma.physicalIdentityExceptionReview.findMany({
        where: {
          brfId: input.brfId,
          normalizedDesignation: input.normalizedDesignation,
        },
        orderBy: { decidedAt: 'asc' },
      });

    const identity = await this.loadCurrentPhysicalIdentityStatus(input.brfId);

    const freshReviewVersion = computeExceptionReviewVersion({
      lookupId: latestLookup.id,
      outcome: latestLookup.outcome,
      lantmaterietObjectId: latestLookup.lantmaterietObjectId,
      currentPhysicalIdentityStatus: identity.status,
      existingPropertyObjectIds: identity.propertyObjectIds,
      priorReviewCount: reviewHistory.length,
    });
    if (freshReviewVersion !== input.reviewVersion) {
      throw new ConflictException({
        code: 'PHYSICAL_IDENTITY_EXCEPTION_REVIEW_STALE',
        message:
          'Granskningen är inaktuell - underlaget har ändrats sedan du öppnade den (t.ex. en ny klassificering eller ett samtidigt beslut). Ladda om och kontrollera igen.',
        currentReviewVersion: freshReviewVersion,
      });
    }

    if (!input.decisionNote.trim()) {
      throw new BadRequestException('decisionNote krävs för samtliga beslut.');
    }

    let populated = false;
    let classification: PhysicalIdentityFindingClassification | null = null;
    let canonicalDesignation: string | null = null;

    switch (input.decision) {
      case 'APPROVE_EXACT_MATCH': {
        // CLAUDE.md `## Fysisk identitet`: "CONFLICT får ALDRIG auto-resolvas"
        // - `decidePhysicalIdentityPersistence()` skyddar bara VERIFIED, så
        // DENNA skrivväg måste själv blockera CONFLICT (permanent regel för
        // varje ny skrivväg). CONFLICT hanteras uteslutande av STEG 9:s
        // separata, read-only revisionsprocess.
        if (identity.status === 'CONFLICT') {
          throw new BadRequestException(
            'APPROVE_EXACT_MATCH är inte tillåtet för en BRF med olöst CONFLICT-status - CONFLICT löses aldrig av detta granskningsflöde. Se den separata konfliktrevisionen (STEG 9).',
          );
        }
        if (!input.resolvedRegisterenhetsreferens?.trim()) {
          throw new BadRequestException(
            'APPROVE_EXACT_MATCH kräver resolvedRegisterenhetsreferens (den registerenhet en människa manuellt bekräftat).',
          );
        }
        const resolvedDesignation =
          input.canonicalDesignation?.trim() ||
          latestLookup.normalizedDesignation;

        const writeResult =
          identity.status === 'VERIFIED'
            ? await this.identityPersistence.addPropertyFromRegisterenhet(
                input.brfId,
                input.resolvedRegisterenhetsreferens,
                resolvedDesignation,
              )
            : await this.identityPersistence
                .verifyAndPersistFromRegisterenhet(
                  input.brfId,
                  input.resolvedRegisterenhetsreferens,
                  resolvedDesignation,
                )
                .then((i) => ({ identity: i, added: i.status === 'VERIFIED' }));

        populated = writeResult.added;
        if (!populated) {
          throw new ConflictException({
            code: 'PHYSICAL_IDENTITY_EXCEPTION_WRITE_REJECTED',
            message:
              'Den skarpa skrivningen avvisades av ett oberoende guard-lager (t.ex. property-collision eller ett degraderingsskydd) - se identitetens egna anteckningar. Inget skrevs.',
          });
        }

        // Append-only provenance för det manuella beslutet - samma logg som
        // den automatiska klassificeringen, så framtida `loadCandidates()`
        // korrekt ser denna beteckning som redan löst.
        await this.prisma.propertyDesignationLookup.create({
          data: {
            brfId: input.brfId,
            sourceDocumentId: latestLookup.sourceDocumentId,
            sourceEvidenceText: latestLookup.sourceEvidenceText,
            rawDesignation: latestLookup.rawDesignation,
            normalizedDesignation: resolvedDesignation,
            lookupMunicipality: latestLookup.lookupMunicipality,
            trakt: latestLookup.trakt,
            block: latestLookup.block,
            enhet: latestLookup.enhet,
            lantmaterietObjectId:
              writeResult.identity.properties.find(
                (p) => p.designation === resolvedDesignation,
              )?.objectId ?? latestLookup.lantmaterietObjectId,
            registerenhetsreferens: input.resolvedRegisterenhetsreferens,
            outcome: 'EXACT_MATCH',
            method: 'BRF-129-manual-review-v1',
          },
        });
        break;
      }
      case 'MARK_CANONICAL_EQUIVALENT': {
        if (!input.canonicalDesignation?.trim()) {
          throw new BadRequestException(
            'MARK_CANONICAL_EQUIVALENT kräver canonicalDesignation.',
          );
        }
        const otherKnown = await this.loadOtherKnownDesignations(input.brfId);
        if (!otherKnown.includes(input.canonicalDesignation.trim())) {
          throw new BadRequestException(
            `canonicalDesignation ("${input.canonicalDesignation}") måste vara en redan LÖST (EXACT_MATCH/ALREADY_VERIFIED) beteckning för denna BRF - inget sådant fynd hittades.`,
          );
        }
        classification = 'CANONICAL_EQUIVALENT';
        canonicalDesignation = input.canonicalDesignation.trim();
        break;
      }
      case 'REJECT_FINDING': {
        classification = 'REJECTED_AS_FALSE_DESIGNATION';
        break;
      }
      case 'MARK_CONFLICT': {
        classification = 'UNRESOLVED_REAL_PROPERTY';
        break;
      }
      case 'KEEP_UNRESOLVED': {
        classification = null;
        break;
      }
      default:
        throw new BadRequestException(
          `Okänt beslut: ${String(input.decision)}`,
        );
    }

    const review = await this.prisma.physicalIdentityExceptionReview.create({
      data: {
        brfId: input.brfId,
        normalizedDesignation: input.normalizedDesignation,
        sourceLookupId: latestLookup.id,
        reason: input.reason,
        classification,
        canonicalDesignation,
        decision: input.decision,
        decisionNote: input.decisionNote.trim(),
        reviewVersion: input.reviewVersion,
        decidedById: input.decidedById ?? null,
      },
    });

    const finalIdentity = await this.identityPersistence.getStored(input.brfId);
    this.logger.log(
      `Fysisk identitet-exception granskad: BRF ${input.brfId} / "${input.normalizedDesignation}" -> ${input.decision}.`,
    );

    return {
      reviewId: review.id,
      decision: review.decision,
      populated,
      physicalIdentityStatus: finalIdentity.status,
    };
  }
}
