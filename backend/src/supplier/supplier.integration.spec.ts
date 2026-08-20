import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { SupplierService } from './supplier.service';

/**
 * Integrationstest mot den lokala BRF-Portalen-dev-databasen. Skapar sina
 * egna, tydligt namngivna testleverantörer och städar bort dem i afterAll.
 */
describe('SupplierService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: SupplierService;
  const createdIds: string[] = [];
  const testName = `BRF-006 Testleverantör ${Date.now()}`;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new SupplierService(prisma);
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await prisma.supplier.deleteMany({ where: { id: { in: createdIds } } });
    }
    await prisma.$disconnect();
  });

  it('skapar en ny leverantör', async () => {
    const supplier = await service.findOrCreate({ name: testName });
    createdIds.push(supplier.id);
    expect(supplier.name).toBe(testName);
  });

  it('återanvänder EXAKT samma leverantör vid case-okänsligt namn (dubblettskydd, ingen fuzzy matching)', async () => {
    const first = await service.findOrCreate({ name: testName });
    const second = await service.findOrCreate({ name: testName.toUpperCase() });
    const third = await service.findOrCreate({ name: `  ${testName}  ` });
    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);

    const all = await prisma.supplier.findMany({
      where: { name: { equals: testName, mode: 'insensitive' } },
    });
    expect(all).toHaveLength(1);
  });

  it('skapar INTE en dubblett för ett tydligt ANNAT namn (ingen fuzzy matching)', async () => {
    const other = await service.findOrCreate({
      name: `${testName} Fiber`,
    });
    createdIds.push(other.id);
    const original = await service.findOrCreate({ name: testName });
    expect(other.id).not.toBe(original.id);
  });

  it('list() filtrerar på substräng', async () => {
    const result = await service.list({ search: testName });
    expect(result.some((s) => s.name === testName)).toBe(true);
  });
});
