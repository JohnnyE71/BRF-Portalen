import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfService } from './brf.service';
import { BrfCompletenessService } from './brf-completeness.service';

/**
 * Integrationstest mot dev-databasen (BRF-005D, krav #11) - verifierar att
 * sökningen hittar en BRF på BÅDE lokalt namn och officiellt
 * Bolagsverket-namn/adress, utan att ge dubbletter när båda matchar samma
 * sökterm. Egen, unikt namngiven testfixtur - påverkar aldrig de 199 riktiga
 * BRF:erna.
 */
describe('BrfService.list() - sökning (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfService;
  let brfId: string;
  const suffix = Date.now();
  const localName = `Sökfixtur Lokalt Namn ${suffix}`;
  const officialName = `Sökfixtur Officiellt Namn ${suffix}`;
  const orgNumberDigits = `9300000${suffix}`.slice(0, 10);
  const orgNumberFormatted = `${orgNumberDigits.slice(0, 6)}-${orgNumberDigits.slice(6)}`;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BrfService(prisma, new BrfCompletenessService(prisma));

    const brf = await prisma.brf.create({
      data: {
        name: localName,
        organisationNumber: orgNumberFormatted,
        correspondenceStreet: `Lokala Gatan ${suffix}`,
      },
    });
    brfId = brf.id;
    await prisma.bolagsverketOrganisation.create({
      data: {
        brfId,
        organisationNumber: orgNumberDigits,
        name: officialName,
        correspondenceStreet: `Officiella Gatan ${suffix}`,
        fetchedAt: new Date(),
      },
    });
  }, 30000);

  afterAll(async () => {
    await prisma.brf.delete({ where: { id: brfId } }).catch(() => undefined);
    await prisma.$disconnect();
  }, 30000);

  it('sökning på lokalt namn hittar BRF:en', async () => {
    const result = await service.list({ search: localName });
    expect(result.items.map((i) => i.id)).toContain(brfId);
    expect(result.total).toBe(1);
  });

  it('sökning på officiellt Bolagsverket-namn hittar SAMMA BRF, trots att Brf.name skiljer sig', async () => {
    const result = await service.list({ search: officialName });
    expect(result.items.map((i) => i.id)).toContain(brfId);
    expect(result.total).toBe(1);
  });

  it('sökning på organisationsnummer hittar BRF:en', async () => {
    const result = await service.list({ search: orgNumberFormatted });
    expect(result.items.map((i) => i.id)).toContain(brfId);
  });

  it('sökning på lokal adress hittar BRF:en', async () => {
    const result = await service.list({ search: `Lokala Gatan ${suffix}` });
    expect(result.items.map((i) => i.id)).toContain(brfId);
  });

  it('sökning på Bolagsverket-adress hittar BRF:en', async () => {
    const result = await service.list({ search: `Officiella Gatan ${suffix}` });
    expect(result.items.map((i) => i.id)).toContain(brfId);
  });

  it('en sökterm som matchar BÅDE lokalt namn och officiellt namn (delad suffix) ger INGEN dubblett', async () => {
    // `suffix` förekommer i BÅDE localName och officialName - om relationen
    // via bolagsverketOrganisation av misstag skulle multiplicera raden
    // (t.ex. via en join istället för ett EXISTS-villkor) skulle BRF:en
    // dyka upp två gånger i resultatet.
    const result = await service.list({ search: String(suffix) });
    const matches = result.items.filter((i) => i.id === brfId);
    expect(matches).toHaveLength(1);
    expect(result.total).toBeGreaterThanOrEqual(1);
  });

  it('findOne() inkluderar den relaterade Bolagsverket-snapshoten', async () => {
    const brf = await service.findOne(brfId);
    expect(brf.bolagsverketOrganisation?.name).toBe(officialName);
  });
});
