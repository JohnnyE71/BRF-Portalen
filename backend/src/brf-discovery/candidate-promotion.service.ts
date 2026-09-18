import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { BrfCandidateService } from './brf-candidate.service';
import { derivePromotionPolicyInput } from './promotion-policy-signals';
import { classifyPromotionPolicy } from './promotion-policy';
import {
  BrfCandidateStatus,
  BrfFieldName,
  DataQuality,
  Prisma,
} from '../../generated/prisma/client';

/**
 * BRF-082 DEL 5: den ENDA kod som får skapa en `Brf` från en `BrfCandidate`
 * via BRF-081s Policy C-granskningslager - HELT SEPARAT från
 * `PromotionReviewService.review()` (som ALDRIG skriver `Brf`, se
 * CLAUDE.md DEL 14/15) och medvetet EN EGEN klass, inte ihopblandad med den
 * redan existerande `BrfCandidateService.promote()` (BRF-021A, som gatear
 * på det ÄLDRE `candidateStatus===APPROVED` - ett annat, DISCOVERY-lager-
 * beslut, se samma DEL 14). Fältallowlistan och idempotens-/dublett-
 * mönstret ÅTERANVÄNDS dock medvetet från `promote()` (samma redan
 * genomtänkta §8/§13-resonemang) - se DEL 9.
 *
 * DEL 7: samtliga "sharp gates" omvärderas VID SJÄLVA SKRIVÖGONBLICKET,
 * inuti en `$transaction`, via EXAKT samma delade klassificerare som
 * granskningskön (`derivePromotionPolicyInput`/`classifyPromotionPolicy`,
 * BRF-081) - ingen duplicerad policylogik, ingen tillit till en gammal
 * frontend-/preflight-momentbild.
 */

export type PromotionOutcome =
  'CREATED' | 'ALREADY_PROMOTED' | 'ALREADY_REGISTERED' | 'BLOCKED';

export interface PromotionResult {
  outcome: PromotionOutcome;
  brfId: string | null;
  blockReason: string | null;
}

export type PromotionDryRunOutcome =
  'WOULD_PROMOTE' | 'ALREADY_PROMOTED' | 'ALREADY_REGISTERED' | 'BLOCKED';

export interface PromotionDryRunResult {
  outcome: PromotionDryRunOutcome;
  brfId: string | null;
  blockReason: string | null;
}

type EvaluationResult =
  | { verdict: 'ALREADY_PROMOTED'; brfId: string }
  | { verdict: 'ALREADY_REGISTERED'; brfId: string; candidateId: string }
  | { verdict: 'BLOCKED'; blockReason: string }
  | { verdict: 'OK'; candidateId: string; normalizedOrgNumber: string };

@Injectable()
export class CandidatePromotionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly candidates: BrfCandidateService,
  ) {}

  /**
   * DEL 7: alla "sharp gates" i EN funktion, körbar mot antingen
   * `this.prisma` (dry-run, read-only) eller en `tx`-klient (den skarpa
   * transaktionen) - identisk kontrollogik i båda fallen (DEL 17: dry-run
   * ska visa exakt vad en skarp körning skulle göra).
   */
  private async evaluate(
    client: Pick<
      PrismaService,
      'brfCandidate' | 'brf' | 'scbPopulationDiscrepancyCheck'
    >,
    id: string,
  ): Promise<EvaluationResult> {
    const candidate = await client.brfCandidate.findUnique({ where: { id } });
    if (!candidate) {
      throw new NotFoundException(`BrfCandidate med id ${id} hittades inte.`);
    }

    // DEL 12: idempotens - redan länkad till en levande Brf.
    if (candidate.linkedBrfId) {
      const existing = await client.brf.findUnique({
        where: { id: candidate.linkedBrfId },
      });
      if (existing) return { verdict: 'ALREADY_PROMOTED', brfId: existing.id };
      // Defensivt (Brf raderas normalt aldrig, §20): trasig länk - faller
      // igenom till en ny utvärdering nedan istället för att fastna.
    }

    // DEL 7.2: giltigt, normaliserat organisationsnummer.
    const normalizedOrgNumber = candidate.organisationNumber
      ? normalizeOrgNumberDigits(candidate.organisationNumber)
      : '';
    if (normalizedOrgNumber.length !== 10) {
      return { verdict: 'BLOCKED', blockReason: 'INVALID_ORGNR' };
    }

    // DEL 7.11/7.12 + DEL 11: ett ANNAT org.nr-match - dublettskydd,
    // länka istället för att skapa en ny rad (samma princip som promote()).
    const existingBrf = await client.brf.findUnique({
      where: { organisationNumber: normalizedOrgNumber },
    });
    if (existingBrf) {
      return {
        verdict: 'ALREADY_REGISTERED',
        brfId: existingBrf.id,
        candidateId: id,
      };
    }

    // DEL 3/7.3: explicit APPROVE_FOR_PROMOTION krävs - MANUAL_REVIEW och
    // HIGH_CONFIDENCE_MANUAL i sig räcker ALDRIG.
    if (candidate.promotionReviewDecision !== 'APPROVE_FOR_PROMOTION') {
      return { verdict: 'BLOCKED', blockReason: 'NOT_APPROVED_FOR_PROMOTION' };
    }

    // DEL 7.4-7.10 + DEL 8: samtliga övriga hard gates (legal form,
    // activity, geografi, identitet, kommun, SCB) via DEN delade
    // policyklassificeraren - SCB_STATUS_POPULATION_EXCLUDED blockerar
    // ALDRIG en explicit godkänd Policy C-kandidat (DEL 8), men
    // SCB_OTHER_MUNICIPALITY gör det fortsatt (redan kodat i
    // `classifyPromotionPolicy()`, ingen särskild kod behövs här).
    const [liveBrfOrgNumbers, latestScbCheck] = await Promise.all([
      this.candidates.getLiveBrfOrgNumbers(),
      client.scbPopulationDiscrepancyCheck.findFirst({
        where: { organisationNumber: normalizedOrgNumber },
        orderBy: { checkedAt: 'desc' },
      }),
    ]);
    const policyInput = derivePromotionPolicyInput(
      candidate,
      liveBrfOrgNumbers,
      latestScbCheck,
    );
    const classification = classifyPromotionPolicy(policyInput);
    if (classification.result === 'BLOCKED') {
      return {
        verdict: 'BLOCKED',
        blockReason: classification.blockedReason ?? 'BLOCKED',
      };
    }

    return { verdict: 'OK', candidateId: id, normalizedOrgNumber };
  }

  /** DEL 17: read-only - 0 writes, samma kontroller som den skarpa vägen. */
  async dryRun(id: string): Promise<PromotionDryRunResult> {
    const result = await this.evaluate(this.prisma, id);
    switch (result.verdict) {
      case 'ALREADY_PROMOTED':
        return {
          outcome: 'ALREADY_PROMOTED',
          brfId: result.brfId,
          blockReason: null,
        };
      case 'ALREADY_REGISTERED':
        return {
          outcome: 'ALREADY_REGISTERED',
          brfId: result.brfId,
          blockReason: null,
        };
      case 'BLOCKED':
        return {
          outcome: 'BLOCKED',
          brfId: null,
          blockReason: result.blockReason,
        };
      case 'OK':
        return { outcome: 'WOULD_PROMOTE', brfId: null, blockReason: null };
    }
  }

  /**
   * DEL 6/10: skapar HÖGST EN `Brf` per anrop, alltid inuti en atomisk
   * transaktion som omvärderar ALLA gates en sista gång (DEL 11:
   * samtidighetsskydd - `Brf.organisationNumber` har en DB-nivå unik-
   * constraint, se schema.prisma, som en sista, ovillkorlig spärr även om
   * applikationslogiken någonsin skulle missa en race).
   */
  async promote(id: string): Promise<PromotionResult> {
    // DEL 11: samtidighetsskydd. `organisation_number` har en riktig
    // DB-nivå unik-constraint (schema.prisma) som en SISTA, ovillkorlig
    // spärr. Två samtidiga promotion-anrop kan BÅDA passera evaluate()s
    // existingBrf-kontroll (READ COMMITTED - klassisk TOCTOU) innan någon
    // av dem hunnit committa - `tx.brf.create()` för förloraren kastar då
    // ett P2002-fel. Postgres tillåter INGA fler kommandon på en redan
    // avbruten transaktion (25P02) - återhämtningen MÅSTE därför ske EFTER
    // att transaktionen rullats tillbaka, i ett separat, nytt anrop -
    // löser förloraren EXAKT likadant som en redan känd dublett
    // (ALREADY_REGISTERED, ALDRIG en rå 500:a eller en andra rad).
    let capturedOrgNumber: string | null = null;
    let capturedCandidateId: string | null = null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const result = await this.evaluate(tx, id);

        if (result.verdict === 'ALREADY_PROMOTED') {
          return {
            outcome: 'ALREADY_PROMOTED',
            brfId: result.brfId,
            blockReason: null,
          };
        }
        if (result.verdict === 'BLOCKED') {
          return {
            outcome: 'BLOCKED',
            brfId: null,
            blockReason: result.blockReason,
          };
        }
        if (result.verdict === 'ALREADY_REGISTERED') {
          await tx.brfCandidate.update({
            where: { id: result.candidateId },
            data: {
              candidateStatus: BrfCandidateStatus.IMPORTED,
              linkedBrfId: result.brfId,
            },
          });
          return {
            outcome: 'ALREADY_REGISTERED',
            brfId: result.brfId,
            blockReason: null,
          };
        }

        // result.verdict === 'OK' - DEL 9: fältallowlista, EXAKT samma
        // verifierade fält/proveniensresonemang som `promote()` (BRF-021A).
        // Kopierar ALDRIG website/board/contact/managingAgent/agreements/
        // documents/TV-bredbandsfynd eller annan enrichment.
        capturedOrgNumber = result.normalizedOrgNumber;
        capturedCandidateId = result.candidateId;

        const fresh = await tx.brfCandidate.findUniqueOrThrow({
          where: { id: result.candidateId },
        });
        const brf = await tx.brf.create({
          data: {
            organisationNumber: result.normalizedOrgNumber,
            name: fresh.bolagsverketName ?? fresh.name,
            organisationForm: fresh.bolagsverketOrganisationForm,
            municipality: fresh.municipality,
            county: fresh.county,
            correspondenceStreet: fresh.bolagsverketStreet ?? fresh.address,
            correspondencePostalCode:
              fresh.bolagsverketPostalCode ?? fresh.postalCode,
            correspondencePostalCity:
              fresh.bolagsverketPostalCity ?? fresh.city,
            registeredAt: fresh.registrationDate,
            sourceReferenceId: fresh.sourceReferenceId,
          },
        });

        return await this.attachEvidenceAndLink(
          tx,
          result.candidateId,
          fresh,
          brf,
        );
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        capturedOrgNumber &&
        capturedCandidateId
      ) {
        const winner = await this.prisma.brf.findUniqueOrThrow({
          where: { organisationNumber: capturedOrgNumber },
        });
        await this.prisma.brfCandidate.update({
          where: { id: capturedCandidateId },
          data: {
            candidateStatus: BrfCandidateStatus.IMPORTED,
            linkedBrfId: winner.id,
          },
        });
        return {
          outcome: 'ALREADY_REGISTERED',
          brfId: winner.id,
          blockReason: null,
        };
      }
      throw err;
    }
  }

  /**
   * Utbruten som en egen metod ENDAST för att hålla `promote()`s
   * huvudflöde läsbart - ingen egen affärslogik, ingen återanvändning
   * utifrån.
   */
  private async attachEvidenceAndLink(
    tx: Prisma.TransactionClient,
    candidateId: string,
    fresh: { verificationSourceReferenceId: string | null },
    brf: { id: string; name: string; organisationForm: string | null },
  ): Promise<PromotionResult> {
    // DEL 15/16: append-only proveniens - EN NY BrfFieldEvidence-rad som
    // pekar på den REDAN BEFINTLIGA Bolagsverket-SourceReference:n.
    // Ändrar ALDRIG kandidatens historiska SourceReference till att
    // "tillhöra" den nya Brf:en.
    if (fresh.verificationSourceReferenceId) {
      const evidence: Prisma.BrfFieldEvidenceCreateManyInput[] = [
        {
          brfId: brf.id,
          fieldName: BrfFieldName.NAME,
          valueText: brf.name,
          dataQuality: DataQuality.VERIFIED,
          sourceReferenceId: fresh.verificationSourceReferenceId,
        },
      ];
      if (brf.organisationForm) {
        evidence.push({
          brfId: brf.id,
          fieldName: BrfFieldName.ORGANISATION_FORM,
          valueText: brf.organisationForm,
          dataQuality: DataQuality.VERIFIED,
          sourceReferenceId: fresh.verificationSourceReferenceId,
        });
      }
      await tx.brfFieldEvidence.createMany({ data: evidence });
    }

    // DEL 14: candidate raderas ALDRIG - länkas bara, precis som
    // `promote()`. `linkedBrfId` gör att den strukturellt slutar räknas
    // som "unresolved" (getUnresolvedCandidateIds()/getLiveBrfOrgNumbers()),
    // och den delade policyklassificeraren returnerar `isAlreadyLinked`
    // → BLOCKED (ALREADY_REGISTERED) för alla framtida granskningsvyer.
    await tx.brfCandidate.update({
      where: { id: candidateId },
      data: {
        candidateStatus: BrfCandidateStatus.IMPORTED,
        linkedBrfId: brf.id,
      },
    });

    return { outcome: 'CREATED', brfId: brf.id, blockReason: null };
  }
}
