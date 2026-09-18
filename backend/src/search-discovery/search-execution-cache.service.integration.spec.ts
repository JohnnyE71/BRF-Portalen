import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { SearchExecutionCacheService } from './search-execution-cache.service';
import type { SearchResponse } from './search-provider.interface';

/**
 * BRF-060 DEL 27: integrationstest mot dev-databasen - `tryClaim()`s
 * atomiska "villkorad UPDATE"-logik måste testas mot en RIKTIG databas
 * (unique constraint + updateMany-race), inte en mock.
 */
describe('SearchExecutionCacheService (BRF-060)', () => {
  let prisma: PrismaService;
  let service: SearchExecutionCacheService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new SearchExecutionCacheService(prisma);
  }, 30000);

  afterAll(async () => {
    await prisma.searchExecutionCache.deleteMany({
      where: { provider: 'brf-060-test-provider' },
    });
    await prisma.$disconnect();
  }, 30000);

  function fakeResponse(results: SearchResponse['results']): SearchResponse {
    return {
      provider: 'brf-060-test-provider',
      results,
      searchedAt: new Date(),
    };
  }

  it('DEL 2: en NY fingerprint utan tidigare rad exekverar alltid executor()', async () => {
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      'brf-060-test-provider',
      'brf-1',
      'OFFICIAL_WEBSITE',
      'unik fraga 1',
    );
    let executorCalls = 0;
    const { response, reused } = await service.execute(
      fingerprint,
      'brf-060-test-provider',
      'brf-1',
      'OFFICIAL_WEBSITE',
      async () => {
        executorCalls += 1;
        return fakeResponse([
          { title: 'T', url: 'https://x.invalid/', snippet: '', rank: 1 },
        ]);
      },
    );
    expect(reused).toBe(false);
    expect(executorCalls).toBe(1);
    expect(response.results).toHaveLength(1);
  });

  it('DEL 3/7: en FÄRSK SUCCESS-rad återanvänds - executor() anropas INTE en andra gång (identisk-run-testet)', async () => {
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      'brf-060-test-provider',
      'brf-2',
      'ANNUAL_REPORT',
      'unik fraga 2',
    );
    let executorCalls = 0;
    const run1 = await service.execute(
      fingerprint,
      'brf-060-test-provider',
      'brf-2',
      'ANNUAL_REPORT',
      async () => {
        executorCalls += 1;
        return fakeResponse([
          { title: 'T', url: 'https://y.invalid/', snippet: '', rank: 1 },
        ]);
      },
    );
    const run2 = await service.execute(
      fingerprint,
      'brf-060-test-provider',
      'brf-2',
      'ANNUAL_REPORT',
      async () => {
        executorCalls += 1;
        return fakeResponse([]);
      },
    );
    expect(run1.reused).toBe(false);
    expect(run2.reused).toBe(true);
    expect(executorCalls).toBe(1); // executor() anropades ALDRIG den andra gången
    expect(run2.response.results).toEqual(run1.response.results); // exakt samma resultat återanvänt
  });

  it('DEL 2: NO_RESULT (0 träffar) cachas och återanvänds precis som SUCCESS', async () => {
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      'brf-060-test-provider',
      'brf-3',
      'OFFICIAL_WEBSITE',
      'unik fraga 3',
    );
    let executorCalls = 0;
    await service.execute(
      fingerprint,
      'brf-060-test-provider',
      'brf-3',
      'OFFICIAL_WEBSITE',
      async () => {
        executorCalls += 1;
        return fakeResponse([]);
      },
    );
    const second = await service.execute(
      fingerprint,
      'brf-060-test-provider',
      'brf-3',
      'OFFICIAL_WEBSITE',
      async () => {
        executorCalls += 1;
        return fakeResponse([]);
      },
    );
    expect(second.reused).toBe(true);
    expect(executorCalls).toBe(1);

    const row = await prisma.searchExecutionCache.findUnique({
      where: { fingerprint },
    });
    expect(row?.status).toBe('NO_RESULT');
  });

  it('DEL 1/2: en FAILED sökning cachas ALDRIG som återanvändbar - nästa anrop försöker ALLTID igen', async () => {
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      'brf-060-test-provider',
      'brf-4',
      'ANNUAL_REPORT',
      'unik fraga 4',
    );
    let executorCalls = 0;
    await expect(
      service.execute(
        fingerprint,
        'brf-060-test-provider',
        'brf-4',
        'ANNUAL_REPORT',
        async () => {
          executorCalls += 1;
          throw new Error('simulerat providerfel');
        },
      ),
    ).rejects.toThrow('simulerat providerfel');

    const row = await prisma.searchExecutionCache.findUnique({
      where: { fingerprint },
    });
    expect(row?.status).toBe('FAILED');

    // Ett andra försök (retry efter tekniskt fel) ska INTE återanvända -
    // FAILED är aldrig ett giltigt cache-hit.
    const retry = await service.execute(
      fingerprint,
      'brf-060-test-provider',
      'brf-4',
      'ANNUAL_REPORT',
      async () => {
        executorCalls += 1;
        return fakeResponse([
          { title: 'T', url: 'https://z.invalid/', snippet: '', rank: 1 },
        ]);
      },
    );
    expect(retry.reused).toBe(false);
    expect(executorCalls).toBe(2);
  });

  it('DEL 4: en färsk RUNNING-claim (annan process arbetar just nu) blockerar en konkurrerande claim - `tryClaim` returnerar ALREADY_CLAIMED', async () => {
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      'brf-060-test-provider',
      'brf-5',
      'OFFICIAL_WEBSITE',
      'unik fraga 5',
    );
    const first = await service.tryClaim(
      fingerprint,
      'brf-060-test-provider',
      'brf-5',
      'OFFICIAL_WEBSITE',
    );
    const second = await service.tryClaim(
      fingerprint,
      'brf-060-test-provider',
      'brf-5',
      'OFFICIAL_WEBSITE',
    );
    expect(first).toBe('CLAIMED');
    expect(second).toBe('ALREADY_CLAIMED');
  });

  it('DEL 4/6: en ÖVERGIVEN (stale) RUNNING-claim (t.ex. efter en krasch/omstart) kan återtas av en ny claim - restart-testet', async () => {
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      'brf-060-test-provider',
      'brf-6',
      'OFFICIAL_WEBSITE',
      'unik fraga 6',
    );
    await prisma.searchExecutionCache.create({
      data: {
        fingerprint,
        provider: 'brf-060-test-provider',
        brfId: 'brf-6',
        intent: 'OFFICIAL_WEBSITE',
        status: 'RUNNING',
        // Simulerar en process som kraschade för längre än stale-tröskeln sedan.
        claimedAt: new Date(Date.now() - 20 * 60 * 1000),
      },
    });
    const claim = await service.tryClaim(
      fingerprint,
      'brf-060-test-provider',
      'brf-6',
      'OFFICIAL_WEBSITE',
    );
    expect(claim).toBe('CLAIMED');
  });

  it('DEL 3: ett GAMMALT (icke-färskt) SUCCESS-resultat räknas INTE som en giltig reuse - tryReuse returnerar null', async () => {
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      'brf-060-test-provider',
      'brf-7',
      'OFFICIAL_WEBSITE',
      'unik fraga 7',
    );
    await prisma.searchExecutionCache.create({
      data: {
        fingerprint,
        provider: 'brf-060-test-provider',
        brfId: 'brf-7',
        intent: 'OFFICIAL_WEBSITE',
        status: 'SUCCESS',
        claimedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
        updatedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
        resultData: {
          provider: 'x',
          results: [],
          searchedAt: new Date().toISOString(),
        },
      },
    });
    const cached = await service.tryReuse(fingerprint);
    expect(cached).toBeNull();
  });
});
