import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfSortField, ListBrfsDto } from './dto/list-brfs.dto';
import { Prisma } from '../../generated/prisma/client';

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
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListBrfsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const sortBy = query.sortBy ?? 'name';
    const sortOrder = query.sortOrder ?? 'asc';

    const where = {
      AND: [
        query.municipality ? { municipality: query.municipality } : {},
        query.managingAgentId ? { managingAgentId: query.managingAgentId } : {},
        query.search ? buildSearchFilter(query.search) : {},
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

    return {
      items,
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
    return brf;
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
