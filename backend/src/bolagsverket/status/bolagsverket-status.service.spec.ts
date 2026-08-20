import { BolagsverketStatusService } from './bolagsverket-status.service';
import { SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS } from '../snapshot/snapshot-freshness';

function makePrisma() {
  return {
    bolagsverketOrganisation: {
      count: jest
        .fn()
        .mockResolvedValueOnce(199) // snapshotCount
        .mockResolvedValueOnce(3), // staleSnapshotCount
    },
    brf: {
      count: jest.fn().mockResolvedValue(199),
    },
    bolagsverketBulkImportRun: {
      findFirst: jest.fn().mockResolvedValue({
        completedAt: new Date('2026-08-17T05:39:03.858Z'),
      }),
    },
    bolagsverketCheckResult: {
      count: jest
        .fn()
        .mockResolvedValueOnce(0) // identityConflictCount
        .mockResolvedValueOnce(2) // checkErrorCount
        .mockResolvedValueOnce(41), // addressDiscrepancyCount
    },
  };
}

describe('BolagsverketStatusService.getSummary', () => {
  it('mappar räknarna korrekt (dashboard-räknare)', async () => {
    const prisma = makePrisma();
    const service = new BolagsverketStatusService(prisma as never);

    const summary = await service.getSummary();

    expect(summary).toEqual({
      snapshotCount: 199,
      brfWithOrgNumberCount: 199,
      lastFullImportAt: '2026-08-17T05:39:03.858Z',
      identityConflictCount: 0,
      checkErrorCount: 2,
      addressDiscrepancyCount: 41,
      staleSnapshotCount: 3,
      staleThresholdDays: SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS.fresh,
    });
  });

  it('lastFullImportAt är null om ingen slutförd massimport finns', async () => {
    const prisma = makePrisma();
    prisma.bolagsverketBulkImportRun.findFirst.mockResolvedValue(null);
    const service = new BolagsverketStatusService(prisma as never);

    const summary = await service.getSummary();
    expect(summary.lastFullImportAt).toBeNull();
  });

  it('frågar bolagsverketBulkImportRun endast efter COMPLETED-körningar, senaste först', async () => {
    const prisma = makePrisma();
    const service = new BolagsverketStatusService(prisma as never);
    await service.getSummary();
    expect(prisma.bolagsverketBulkImportRun.findFirst).toHaveBeenCalledWith({
      where: { status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
      select: { completedAt: true },
    });
  });

  it('addressDiscrepancyCount frågar BolagsverketCheckResult med addressDifferentCount > 0', async () => {
    const prisma = makePrisma();
    const service = new BolagsverketStatusService(prisma as never);
    await service.getSummary();
    expect(prisma.bolagsverketCheckResult.count).toHaveBeenNthCalledWith(3, {
      where: { addressDifferentCount: { gt: 0 } },
    });
  });
});
