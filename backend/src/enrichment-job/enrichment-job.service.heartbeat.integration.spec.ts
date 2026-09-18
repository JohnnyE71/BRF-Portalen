import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { EnrichmentJobService } from './enrichment-job.service';

/**
 * BRF-065A: riktigt integrationstest mot dev-databasen (INGEN mock av
 * `updateMany()`) - verifierar den FAKTISKA SQL-semantiken hos
 * `onModuleInit()`s heartbeat/lease-baserade orphan recovery, inte bara att
 * rätt objektform skickas in (det täcks redan av det rena enhetstestet i
 * enrichment-job.service.spec.ts). Detta är avgörande eftersom den
 * ursprungliga BRF-065-incidenten var ett SQL/scoping-fel som ett
 * mockat unit-test aldrig hade kunnat fånga.
 *
 * `EnrichmentJobService` konstrueras med en RIKTIG `PrismaService` men
 * fejkade (tomma, aldrig anropade) beroenden för de sex andra tjänsterna -
 * `onModuleInit()` rör ENDAST `this.prisma`, så detta är säkert och håller
 * testet snabbt/fokuserat utan att dra in hela pipelinens beroendekedja.
 */
describe('EnrichmentJobService.onModuleInit() - heartbeat/lease orphan recovery (BRF-065A, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: EnrichmentJobService;
  const createdRunIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new EnrichmentJobService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  }, 30000);

  afterAll(async () => {
    if (createdRunIds.length > 0) {
      await prisma.brfEnrichmentRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    await prisma.$disconnect();
  });

  const MINUTES = 60 * 1000;

  async function createRun(overrides: {
    status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
    heartbeatAt?: Date | null;
    createdAt?: Date;
    ownerInstanceId?: string | null;
    selectionLabel: string;
  }) {
    const run = await prisma.brfEnrichmentRun.create({
      data: {
        status: overrides.status,
        brfIds: ['brf-065a-test-fixture'],
        selectionLabel: overrides.selectionLabel,
        totalSteps: 7,
        heartbeatAt: overrides.heartbeatAt ?? null,
        ownerInstanceId: overrides.ownerInstanceId ?? null,
        ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
      },
    });
    createdRunIds.push(run.id);
    return run;
  }

  async function reload(id: string) {
    return prisma.brfEnrichmentRun.findUniqueOrThrow({ where: { id } });
  }

  it('TEST 1: en levande instans (färsk heartbeat) förblir RUNNING när en annan instans "startar" (onModuleInit anropas)', async () => {
    const runA = await createRun({
      status: 'RUNNING',
      heartbeatAt: new Date(),
      ownerInstanceId: 'instance-A',
      selectionLabel: 'BRF-065A TEST 1 - run A (levande)',
    });

    await service.onModuleInit();

    const after = await reload(runA.id);
    expect(after.status).toBe('RUNNING');
  });

  it('TEST 2: flera parallella, friska runs (olika ägare) - ingen av dem markeras FAILED av en processomstart', async () => {
    const runA = await createRun({
      status: 'RUNNING',
      heartbeatAt: new Date(),
      ownerInstanceId: 'instance-A',
      selectionLabel: 'BRF-065A TEST 2 - run A',
    });
    const runB = await createRun({
      status: 'RUNNING',
      heartbeatAt: new Date(Date.now() - 1 * MINUTES),
      ownerInstanceId: 'instance-B',
      selectionLabel: 'BRF-065A TEST 2 - run B',
    });

    await service.onModuleInit();

    expect((await reload(runA.id)).status).toBe('RUNNING');
    expect((await reload(runB.id)).status).toBe('RUNNING');
  });

  it('TEST 3: en RUNNING-rad vars heartbeat är äldre än tröskeln (10 min) markeras FAILED med en tydlig "stale"-orsak', async () => {
    const staleRun = await createRun({
      status: 'RUNNING',
      heartbeatAt: new Date(Date.now() - 11 * MINUTES),
      ownerInstanceId: 'instance-dead',
      selectionLabel: 'BRF-065A TEST 3 - stale run',
    });

    await service.onModuleInit();

    const after = await reload(staleRun.id);
    expect(after.status).toBe('FAILED');
    expect(after.errorMessage).toMatch(/stale/i);
    expect(after.completedAt).not.toBeNull();
  });

  it('TEST 4: en RUNNING-rad med färsk heartbeat (under tröskeln) rörs INTE', async () => {
    const freshRun = await createRun({
      status: 'RUNNING',
      heartbeatAt: new Date(Date.now() - 2 * MINUTES),
      ownerInstanceId: 'instance-alive',
      selectionLabel: 'BRF-065A TEST 4 - fresh run',
    });

    await service.onModuleInit();

    expect((await reload(freshRun.id)).status).toBe('RUNNING');
  });

  it('TEST 5: COMPLETED/FAILED/CANCELLED-rader påverkas ALDRIG av startup recovery, oavsett hur gammal deras heartbeat är', async () => {
    const veryOldHeartbeat = new Date(Date.now() - 24 * 60 * MINUTES);
    const completed = await createRun({
      status: 'COMPLETED',
      heartbeatAt: veryOldHeartbeat,
      selectionLabel: 'BRF-065A TEST 5 - completed',
    });
    const failed = await createRun({
      status: 'FAILED',
      heartbeatAt: veryOldHeartbeat,
      selectionLabel: 'BRF-065A TEST 5 - failed',
    });
    const cancelled = await createRun({
      status: 'CANCELLED',
      heartbeatAt: veryOldHeartbeat,
      selectionLabel: 'BRF-065A TEST 5 - cancelled',
    });

    await service.onModuleInit();

    expect((await reload(completed.id)).status).toBe('COMPLETED');
    expect((await reload(failed.id)).status).toBe('FAILED');
    expect((await reload(cancelled.id)).status).toBe('CANCELLED');
  });

  describe('TEST 6: legacy-rader (ingen heartbeatAt) - konservativ policy via createdAt', () => {
    it('en GAMMAL legacy-rad (heartbeatAt null, createdAt äldre än tröskeln) reapas som stale', async () => {
      const oldLegacy = await createRun({
        status: 'RUNNING',
        heartbeatAt: null,
        createdAt: new Date(Date.now() - 24 * 60 * MINUTES),
        selectionLabel: 'BRF-065A TEST 6 - gammal legacy-rad',
      });

      await service.onModuleInit();

      const after = await reload(oldLegacy.id);
      expect(after.status).toBe('FAILED');
    });

    it('en NYSKAPAD rad (heartbeatAt null, createdAt precis nu - väntar på sin första heartbeat) reapas INTE', async () => {
      const freshLegacy = await createRun({
        status: 'PENDING',
        heartbeatAt: null,
        selectionLabel: 'BRF-065A TEST 6 - nyskapad rad utan heartbeat än',
      });

      await service.onModuleInit();

      expect((await reload(freshLegacy.id)).status).toBe('PENDING');
    });
  });
});
