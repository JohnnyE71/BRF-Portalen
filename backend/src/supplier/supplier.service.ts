import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSupplierDto } from './dto/create-supplier.dto';
import { ListSuppliersDto } from './dto/list-suppliers.dto';

@Injectable()
export class SupplierService {
  constructor(private readonly prisma: PrismaService) {}

  list(query: ListSuppliersDto) {
    return this.prisma.supplier.findMany({
      where: query.search
        ? { name: { contains: query.search, mode: 'insensitive' } }
        : undefined,
      orderBy: { name: 'asc' },
    });
  }

  /**
   * "Skapa eller återanvänd" - INTE fuzzy matching (BRF-006 krav #3). Ett
   * exakt namn, oavsett skiftläge/omgivande blanksteg, återanvänder samma
   * leverantör istället för att skapa en nästan-dublett ("Tele2" vs
   * "tele2"). Postgres UNIQUE-constraint på `name` är den yttersta
   * dubblettspärren (case-sensitive) - denna kontroll fångar även
   * case-varianter INNAN det blir en databasfelsituation.
   */
  async findOrCreate(dto: CreateSupplierDto) {
    const name = dto.name.trim();
    const existing = await this.prisma.supplier.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
    });
    if (existing) return existing;
    return this.prisma.supplier.create({ data: { name } });
  }
}
