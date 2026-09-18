import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BuildingImageCandidateStatus } from '../../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * BRF-140 - granskningskö och godkännande för byggnadsbildskandidater.
 * Exakt EN kandidat kan vara APPROVED per BRF åt gången (STEG 10 -
 * "ersättning kräver explicit operator action"). En redan APPROVED rad
 * raderas ALDRIG - en explicit ersättning sätter den till REPLACED
 * (terminal, historik bevarad), aldrig en tyst överskrivning.
 */

interface ReviewDecisionInput {
  reviewedById?: string;
  reviewNote?: string;
}

@Injectable()
export class BuildingImageReviewService {
  constructor(private readonly prisma: PrismaService) {}

  async getCandidatesForDocument(documentId: string) {
    return this.prisma.buildingImageCandidate.findMany({
      where: { documentId },
      orderBy: { pageNumber: 'asc' },
    });
  }

  async getReviewQueueForBrf(brfId: string) {
    const candidates = await this.prisma.buildingImageCandidate.findMany({
      where: { brfId },
      orderBy: [{ createdAt: 'desc' }],
      include: {
        document: { select: { title: true, fiscalYear: true } },
      },
    });
    const approved =
      candidates.find(
        (c) => c.status === BuildingImageCandidateStatus.APPROVED,
      ) ?? null;
    const pending = candidates.filter(
      (c) => c.status === BuildingImageCandidateStatus.PENDING,
    );
    const deferred = candidates.filter(
      (c) => c.status === BuildingImageCandidateStatus.DEFERRED,
    );
    const decided = candidates.filter((c) =>
      (
        [
          BuildingImageCandidateStatus.APPROVED,
          BuildingImageCandidateStatus.REJECTED,
          BuildingImageCandidateStatus.REPLACED,
        ] as BuildingImageCandidateStatus[]
      ).includes(c.status),
    );
    return { approved, pending, deferred, decided, all: candidates };
  }

  private async getCandidateOrThrow(candidateId: string) {
    const candidate = await this.prisma.buildingImageCandidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Byggnadsbildskandidat ${candidateId} hittades inte.`,
      );
    }
    return candidate;
  }

  async approve(
    candidateId: string,
    input: ReviewDecisionInput & { replaceExisting?: boolean },
  ) {
    const candidate = await this.getCandidateOrThrow(candidateId);
    if (
      candidate.status !== BuildingImageCandidateStatus.PENDING &&
      candidate.status !== BuildingImageCandidateStatus.DEFERRED
    ) {
      throw new ConflictException({
        message: `Kandidaten har redan ett slutgiltigt beslut (${candidate.status}) och kan inte godkännas på nytt.`,
        code: 'ALREADY_DECIDED',
        status: candidate.status,
      });
    }

    const existingApproved = await this.prisma.buildingImageCandidate.findFirst(
      {
        where: {
          brfId: candidate.brfId,
          status: BuildingImageCandidateStatus.APPROVED,
          id: { not: candidateId },
        },
      },
    );

    if (existingApproved && !input.replaceExisting) {
      throw new ConflictException({
        message:
          'Föreningen har redan en godkänd byggnadsbild. Skicka replaceExisting=true för att uttryckligen ersätta den.',
        code: 'ALREADY_APPROVED',
        existingCandidateId: existingApproved.id,
      });
    }

    return this.prisma.$transaction(async (tx) => {
      if (existingApproved) {
        await tx.buildingImageCandidate.update({
          where: { id: existingApproved.id },
          data: {
            status: BuildingImageCandidateStatus.REPLACED,
            replacedAt: new Date(),
          },
        });
      }
      return tx.buildingImageCandidate.update({
        where: { id: candidateId },
        data: {
          status: BuildingImageCandidateStatus.APPROVED,
          reviewedAt: new Date(),
          reviewedById: input.reviewedById ?? null,
          reviewNote: input.reviewNote ?? null,
        },
      });
    });
  }

  async reject(candidateId: string, input: ReviewDecisionInput) {
    const candidate = await this.getCandidateOrThrow(candidateId);
    if (
      candidate.status !== BuildingImageCandidateStatus.PENDING &&
      candidate.status !== BuildingImageCandidateStatus.DEFERRED
    ) {
      throw new ConflictException({
        message: `Kandidaten har redan ett slutgiltigt beslut (${candidate.status}) och kan inte avvisas på nytt.`,
        code: 'ALREADY_DECIDED',
        status: candidate.status,
      });
    }
    return this.prisma.buildingImageCandidate.update({
      where: { id: candidateId },
      data: {
        status: BuildingImageCandidateStatus.REJECTED,
        reviewedAt: new Date(),
        reviewedById: input.reviewedById ?? null,
        reviewNote: input.reviewNote ?? null,
      },
    });
  }

  async defer(candidateId: string, input: ReviewDecisionInput) {
    const candidate = await this.getCandidateOrThrow(candidateId);
    if (candidate.status !== BuildingImageCandidateStatus.PENDING) {
      throw new ConflictException({
        message: `Endast en väntande (PENDING) kandidat kan skjutas upp - denna är ${candidate.status}.`,
        code: 'NOT_PENDING',
        status: candidate.status,
      });
    }
    return this.prisma.buildingImageCandidate.update({
      where: { id: candidateId },
      data: {
        status: BuildingImageCandidateStatus.DEFERRED,
        reviewedAt: new Date(),
        reviewedById: input.reviewedById ?? null,
        reviewNote: input.reviewNote ?? null,
      },
    });
  }

  async getApprovedImage(brfId: string) {
    const candidate = await this.prisma.buildingImageCandidate.findFirst({
      where: { brfId, status: BuildingImageCandidateStatus.APPROVED },
      include: {
        document: { select: { title: true, fiscalYear: true } },
      },
    });
    if (!candidate) return null;
    const sourceLabel = candidate.document.fiscalYear
      ? `Årsredovisning ${candidate.document.fiscalYear} · sida ${candidate.pageNumber}`
      : `${candidate.document.title} · sida ${candidate.pageNumber}`;
    return {
      candidateId: candidate.id,
      documentId: candidate.documentId,
      pageNumber: candidate.pageNumber,
      width: candidate.width,
      height: candidate.height,
      fiscalYear: candidate.document.fiscalYear,
      sourceLabel,
    };
  }
}
