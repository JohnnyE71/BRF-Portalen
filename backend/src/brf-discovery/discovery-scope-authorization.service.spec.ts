import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { BrfPopulationSource } from '../../generated/prisma/client';
import { normalizeMunicipalityName } from './municipality-normalize';

/**
 * BRF-019I DEL 18: integrationstest mot dev-databasen. Läser den REDAN
 * backfyllda Partille/Mölndal-statusen read-only (§DEL 6) - skapar ALDRIG
 * riktiga rader för Mölnlycke/Göteborg (§DEL 19: "skapa inte authorization
 * bara för test om det inte behövs"). All CRUD-testning (activate/
 * deactivate/normalisering/provider-isolering) använder istället helt
 * fiktiva `Testort-<seed>`-värden, städade i afterAll.
 */
describe('DiscoveryScopeAuthorizationService (BRF-019I, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: DiscoveryScopeAuthorizationService;
  const createdIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new DiscoveryScopeAuthorizationService(prisma);
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await prisma.discoveryScopeAuthorization.deleteMany({
        where: { id: { in: createdIds } },
      });
    }
    await prisma.$disconnect();
  });

  it('DEL 6: Partille är backfyllt och tillåtet för skarp discovery', async () => {
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        'Partille',
      ),
    ).toBe(true);
  });

  it('DEL 6: Mölndal är backfyllt och tillåtet för skarp discovery', async () => {
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        'Mölndal',
      ),
    ).toBe(true);
  });

  it('DEL 6/18: Göteborg är INTE aktiverat - ingen automatisk utökning utöver backfillen', async () => {
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        'Göteborg',
      ),
    ).toBe(false);
  });

  it('DEL 18: Mölnlycke är blockerat från början (ingen authorization skapad ännu)', async () => {
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        'Mölnlycke',
      ),
    ).toBe(false);
  });

  it('ett helt nytt, aldrig sett område är blockerat från början', async () => {
    const scope = `Testort-${Date.now()}`;
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scope,
      ),
    ).toBe(false);
  });

  it('DEL 9/17: activate() skapar en authorization (productionEnabled=true) men startar ALDRIG en run', async () => {
    const scope = `Testort-${Date.now() + 1}`;
    const auth = await service.activate(
      BrfPopulationSource.SVENSKBRF_DIRECTORY,
      scope,
    );
    createdIds.push(auth.id);

    expect(auth.productionEnabled).toBe(true);
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scope,
      ),
    ).toBe(true);

    const runCount = await prisma.brfPopulationDiscoveryRun.count({
      where: { scopeValue: scope },
    });
    expect(runCount).toBe(0);
  });

  it('DEL 11: setProductionEnabled(false) blockerar framtida start men bevarar raden (ingen DELETE)', async () => {
    const scope = `Testort-${Date.now() + 2}`;
    const auth = await service.activate(
      BrfPopulationSource.SVENSKBRF_DIRECTORY,
      scope,
    );
    createdIds.push(auth.id);

    await service.setProductionEnabled(auth.id, false);

    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scope,
      ),
    ).toBe(false);
    const stillExists = await prisma.discoveryScopeAuthorization.findUnique({
      where: { id: auth.id },
    });
    expect(stillExists).not.toBeNull();
    expect(stillExists!.productionEnabled).toBe(false);
  });

  it('DEL 17/18: case/mellanslag-normalisering - "mölndal"/" MÖLNDAL " matchar samma authorization som "Mölndal"', async () => {
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        'mölndal',
      ),
    ).toBe(true);
    expect(
      await service.isProductionEnabled(
        BrfPopulationSource.SVENSKBRF_DIRECTORY,
        ' MÖLNDAL ',
      ),
    ).toBe(true);
  });

  it('DEL 17: normalisering skapar ALDRIG en dubblettrad - activate() med olika casing för SAMMA område uppdaterar samma rad', async () => {
    const base = `testort-${Date.now() + 3}`;
    const first = await service.activate(
      BrfPopulationSource.SVENSKBRF_DIRECTORY,
      base,
    );
    createdIds.push(first.id);
    const second = await service.activate(
      BrfPopulationSource.SVENSKBRF_DIRECTORY,
      base.toUpperCase(),
    );
    expect(second.id).toBe(first.id);

    const count = await prisma.discoveryScopeAuthorization.count({
      where: { normalizedScopeValue: normalizeMunicipalityName(base) },
    });
    expect(count).toBe(1);
  });

  it('DEL 17: en authorization för EN provider ger INTE automatiskt behörighet för en annan provider', async () => {
    const scope = `Testort-${Date.now() + 4}`;
    const auth = await service.activate(
      BrfPopulationSource.SVENSKBRF_DIRECTORY,
      scope,
    );
    createdIds.push(auth.id);

    expect(
      await service.isProductionEnabled(BrfPopulationSource.MANUAL, scope),
    ).toBe(false);
  });

  it('DEL 4/12: describe() klassificerar en verifierad ort (Mölnlycke -> Härryda) korrekt UTAN att skriva någon rad', async () => {
    const before = await prisma.discoveryScopeAuthorization.count();
    const status = await service.describe(
      BrfPopulationSource.SVENSKBRF_DIRECTORY,
      'Mölnlycke',
    );
    // BRF-019I2 DEL 14: Mölnlycke kopplas till Härryda kommun UTAN att
    // sökområdet (scopeValue, det providern faktiskt söker på) byter
    // namn - kommun och sökområde är två separata fält/dimensioner.
    expect(status).toMatchObject({
      scopeValue: 'Mölnlycke',
      scopeType: 'LOCALITY',
      municipalityCode: '1401',
      municipalityName: 'Härryda',
      productionEnabled: false,
      authorizationId: null,
    });
    const after = await prisma.discoveryScopeAuthorization.count();
    expect(after).toBe(before);
  });
});
