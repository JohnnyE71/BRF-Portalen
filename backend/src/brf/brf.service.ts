import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfSortField, ListBrfsDto } from './dto/list-brfs.dto';
import { Prisma } from '../../generated/prisma/client';
import { BrfCompletenessService } from './brf-completeness.service';
import {
  buildCompletenessFilters,
  resolveCompletenessPolicy,
} from './brf-completeness-filters';

function buildOrderBy(
  sortBy: BrfSortField,
  sortOrder: 'asc' | 'desc',
): Prisma.BrfOrderByWithRelationInput {
  if (sortBy === 'managingAgent') {
    return { managingAgent: { name: sortOrder } };
  }
  return { [sortBy]: sortOrder };
}

/**
 * BRF-005D (krav #2): en träff ska hittas på lokalt namn, officiellt
 * Bolagsverket-namn, organisationsnummer, lokal adress ELLER
 * Bolagsverket-adress - allt i EN OR-lista på Brf (via den 1:1-relaterade
 * `bolagsverketOrganisation`), så en BRF aldrig kan matcha två gånger och ge
 * dubbletter i resultatet (Prisma genererar ett EXISTS-villkor för
 * relationsfiltret, ingen join-multiplicering).
 */
function buildSearchFilter(search: string): Prisma.BrfWhereInput {
  const insensitive = { contains: search, mode: 'insensitive' as const };
  return {
    OR: [
      { name: insensitive },
      { organisationNumber: insensitive },
      { correspondenceStreet: insensitive },
      { correspondencePostalCode: insensitive },
      { correspondencePostalCity: insensitive },
      { bolagsverketOrganisation: { name: insensitive } },
      { bolagsverketOrganisation: { correspondenceStreet: insensitive } },
      { bolagsverketOrganisation: { correspondencePostalCode: insensitive } },
      { bolagsverketOrganisation: { correspondencePostalCity: insensitive } },
    ],
  };
}

@Injectable()
export class BrfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly completenessService: BrfCompletenessService,
  ) {}

  async list(query: ListBrfsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const sortBy = query.sortBy ?? 'name';
    const sortOrder = query.sortOrder ?? 'asc';

    // BRF-021D DEL 7: varje "behöver arbete"-flagga lägger till SAMMA
    // relations-where som Dashboard-räkningarna använder (se
    // brf-completeness-filters.ts) - filtreringen sker i databasen, aldrig
    // genom att hämta alla BRF:er och filtrera i minnet (DEL 16).
    const COMPLETENESS_FILTERS = buildCompletenessFilters(
      await resolveCompletenessPolicy(this.prisma),
    );
    const completenessFilters: Prisma.BrfWhereInput[] = [];
    if (query.missingAnnualReport === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.missingAnnualReport);
    if (query.needsOcr === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.needsOcr);
    if (query.missingBoard === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.missingBoard);
    if (query.boardNeedsReview === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.boardNeedsReview);
    if (query.missingContact === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.missingContact);
    if (query.contactNeedsReview === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.contactNeedsReview);
    if (query.missingTvBroadband === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.missingTvBroadband);
    if (query.hasBroadband === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.hasBroadband);
    if (query.hasTv === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.hasTv);
    if (query.hasGroupAgreement === 'true')
      completenessFilters.push(COMPLETENESS_FILTERS.hasGroupAgreement);

    const where = {
      AND: [
        query.municipality ? { municipality: query.municipality } : {},
        query.managingAgentId ? { managingAgentId: query.managingAgentId } : {},
        query.search ? buildSearchFilter(query.search) : {},
        ...completenessFilters,
      ],
    };

    const [items, total] = await Promise.all([
      this.prisma.brf.findMany({
        where,
        include: { managingAgent: true },
        orderBy: buildOrderBy(sortBy, sortOrder),
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.brf.count({ where }),
    ]);

    // BRF-021D DEL 6/15: completeness beräknas ENDAST för sidans BRF:er
    // (max `pageSize`, default 25) - en batchad hämtning (åtta frågor
    // totalt), inte en fråga per rad (DEL 16).
    const brfIds = items.map((b) => b.id);
    const [completenessById, workQueueById, scbContactAvailableById] =
      await Promise.all([
        this.completenessService.computeForBrfIds(brfIds),
        // BRF-022C DEL 10: samma batch-princip - en extra fråga för hela
        // sidan, inte per rad.
        this.completenessService.getActiveWorkItemSummaryForBrfIds(brfIds),
        // BRF-023E DEL 27: samma batch-princip - läser ENDAST redan
        // persisterad preview-data, gör ALDRIG ett SCB-anrop vid sidladdning.
        this.completenessService.getScbContactAvailabilityForBrfIds(brfIds),
      ]);

    return {
      items: items.map((b) => ({
        ...b,
        completeness: completenessById.get(b.id) ?? null,
        workQueueStatus: workQueueById.get(b.id) ?? null,
        scbContactAvailable: scbContactAvailableById.get(b.id) ?? false,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async findOne(id: string) {
    const brf = await this.prisma.brf.findUnique({
      where: { id },
      include: {
        managingAgent: true,
        agreements: true,
        bolagsverketOrganisation: true,
      },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${id} hittades inte.`);
    }
    const [completeness, workQueueById, scbContactAvailableById] =
      await Promise.all([
        this.completenessService.computeForBrfId(id),
        this.completenessService.getActiveWorkItemSummaryForBrfIds([id]),
        // BRF-023E DEL 28: läser ENDAST redan persisterad preview-data,
        // gör ALDRIG ett SCB-anrop vid sidladdning.
        this.completenessService.getScbContactAvailabilityForBrfIds([id]),
      ]);
    return {
      ...brf,
      completeness,
      workQueueStatus: workQueueById.get(id) ?? null,
      scbContactAvailable: scbContactAvailableById.get(id) ?? false,
    };
  }

  async listMunicipalities(): Promise<string[]> {
    const rows = await this.prisma.brf.findMany({
      where: { municipality: { not: null } },
      select: { municipality: true },
      distinct: ['municipality'],
      orderBy: { municipality: 'asc' },
    });
    return rows.map((r) => r.municipality!).filter(Boolean);
  }
}
