import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfService } from './brf.service';
import { BrfCompletenessService } from './brf-completeness.service';
import { ListBrfsDto } from './dto/list-brfs.dto';

/**
 * BRF-025A DEL 25: integrationstest för de tre nya /brfs-filtren (hasBroadband/
 * hasTv/hasGroupAgreement) - samma delade Prisma-where-arkitektur som de
 * redan befintliga "behöver arbete"-filtren (brf-completeness-filters.ts).
 * Egen, unikt namngiven testfixtur (två BRF:er) - påverkar aldrig riktig data.
 */
describe('BrfService.list() - TV/bredband-filter (BRF-025A, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfService;
  let brfWithBroadbandId: string;
  let brfWithoutId: string;
  const suffix = Date.now();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BrfService(prisma, new BrfCompletenessService(prisma));

    const withBroadband = await prisma.brf.create({
      data: { name: `Filterfixtur Med Bredband ${suffix}` },
    });
    brfWithBroadbandId = withBroadband.id;
    const agreement = await prisma.agreement.create({
      data: { brfId: withBroadband.id },
    });
    await prisma.agreementService.create({
      data: {
        agreementId: agreement.id,
        serviceType: 'BROADBAND',
        validFrom: new Date(),
        groupAgreement: true,
      },
    });

    const without = await prisma.brf.create({
      data: { name: `Filterfixtur Utan Avtal ${suffix}` },
    });
    brfWithoutId = without.id;
  }, 30000);

  afterAll(async () => {
    // cascade: agreement -> agreement_service
    await prisma.brf
      .delete({ where: { id: brfWithBroadbandId } })
      .catch(() => undefined);
    await prisma.brf
      .delete({ where: { id: brfWithoutId } })
      .catch(() => undefined);
    await prisma.$disconnect();
  }, 30000);

  it('hasBroadband hittar BRF:en med en BROADBAND-tjänst, inte den utan avtal', async () => {
    const result = await service.list({
      hasBroadband: 'true',
      search: `Filterfixtur`,
      pageSize: 50,
    } satisfies ListBrfsDto);
    const ids = result.items.map((i) => i.id);
    expect(ids).toContain(brfWithBroadbandId);
    expect(ids).not.toContain(brfWithoutId);
  });

  it('hasGroupAgreement hittar samma BRF (tjänsten har groupAgreement=true)', async () => {
    const result = await service.list({
      hasGroupAgreement: 'true',
      search: `Filterfixtur`,
      pageSize: 50,
    } satisfies ListBrfsDto);
    const ids = result.items.map((i) => i.id);
    expect(ids).toContain(brfWithBroadbandId);
    expect(ids).not.toContain(brfWithoutId);
  });

  it('hasTv hittar INGEN av de två (ingen TV-tjänst registrerad)', async () => {
    const result = await service.list({
      hasTv: 'true',
      search: `Filterfixtur`,
      pageSize: 50,
    } satisfies ListBrfsDto);
    const ids = result.items.map((i) => i.id);
    expect(ids).not.toContain(brfWithBroadbandId);
    expect(ids).not.toContain(brfWithoutId);
  });

  it('missingTvBroadband hittar ENDAST BRF:en utan avtal', async () => {
    const result = await service.list({
      missingTvBroadband: 'true',
      search: `Filterfixtur`,
      pageSize: 50,
    } satisfies ListBrfsDto);
    const ids = result.items.map((i) => i.id);
    expect(ids).toContain(brfWithoutId);
    expect(ids).not.toContain(brfWithBroadbandId);
  });
});
