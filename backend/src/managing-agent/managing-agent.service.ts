import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ManagingAgentService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const agents = await this.prisma.managingAgent.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { brfs: true } } },
    });
    return agents.map((a) => ({
      id: a.id,
      name: a.name,
      brfCount: a._count.brfs,
    }));
  }
}
