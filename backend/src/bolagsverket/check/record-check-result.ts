import { BolagsverketCheckOutcome } from '../../../generated/prisma/client';

interface CheckResultCounts {
  sameCount: number;
  differentCount: number;
  remoteOnlyCount: number;
  localOnlyCount: number;
  bothEmptyCount: number;
  differingFieldCount: number;
  nameDifferent: boolean;
  careOfDifferent: boolean;
  addressDifferentCount: number;
}

/** Minsta Prisma-yta som behövs - gör kärnlogiken testbar utan riktig databas. */
export interface CheckResultWriter {
  bolagsverketCheckResult: {
    upsert: (args: {
      where: { brfId: string };
      create: CheckResultCounts & {
        brfId: string;
        lastAttemptedAt: Date;
        lastSucceededAt: Date | null;
        outcome: BolagsverketCheckOutcome;
        errorMessage: string | null;
      };
      update: CheckResultCounts & {
        lastAttemptedAt: Date;
        lastSucceededAt?: Date;
        outcome: BolagsverketCheckOutcome;
        errorMessage: string | null;
      };
    }) => Promise<unknown>;
  };
}

export interface RecordCheckResultInput {
  brfId: string;
  succeeded: boolean;
  outcome: BolagsverketCheckOutcome;
  sameCount?: number;
  differentCount?: number;
  remoteOnlyCount?: number;
  localOnlyCount?: number;
  bothEmptyCount?: number;
  differingFieldCount?: number;
  nameDifferent?: boolean;
  careOfDifferent?: boolean;
  addressDifferentCount?: number;
  errorMessage?: string | null;
}

/**
 * Skriver om (INTE append-only) den senaste kontrollens utfall för EN BRF -
 * se schema.prisma-kommentaren på BolagsverketCheckResult för varför detta
 * medvetet skiljer sig från BrfFieldEvidence-mönstret. `lastSucceededAt`
 * uppdateras ENDAST när `succeeded=true` - det är den som blir
 * `BrfComparisonResult.lastCheckedAt`, medvetet skild från `lastAppliedAt`
 * (som kommer från BrfFieldEvidence och aldrig rörs här). Vid `succeeded=false`
 * (CHECK_ERROR) finns ingen fältjämförelse - alla räknare förblir 0/false.
 */
export async function recordCheckResult(
  writer: CheckResultWriter,
  input: RecordCheckResultInput,
  now: Date = new Date(),
): Promise<void> {
  const counts: CheckResultCounts = {
    sameCount: input.sameCount ?? 0,
    differentCount: input.differentCount ?? 0,
    remoteOnlyCount: input.remoteOnlyCount ?? 0,
    localOnlyCount: input.localOnlyCount ?? 0,
    bothEmptyCount: input.bothEmptyCount ?? 0,
    differingFieldCount: input.differingFieldCount ?? 0,
    nameDifferent: input.nameDifferent ?? false,
    careOfDifferent: input.careOfDifferent ?? false,
    addressDifferentCount: input.addressDifferentCount ?? 0,
  };

  await writer.bolagsverketCheckResult.upsert({
    where: { brfId: input.brfId },
    create: {
      brfId: input.brfId,
      lastAttemptedAt: now,
      lastSucceededAt: input.succeeded ? now : null,
      outcome: input.outcome,
      ...counts,
      errorMessage: input.errorMessage ?? null,
    },
    update: {
      lastAttemptedAt: now,
      ...(input.succeeded ? { lastSucceededAt: now } : {}),
      outcome: input.outcome,
      ...counts,
      errorMessage: input.errorMessage ?? null,
    },
  });
}
