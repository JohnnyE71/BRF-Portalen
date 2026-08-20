import 'dotenv/config';
import * as path from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client';
import { runBrfImport } from './import-excel.service';

/**
 * Integrationstest mot den lokala BRF-Portalen-dev-databasen (docker compose,
 * port 5434). Kräver att `docker compose up -d` körts i projektroten.
 *
 * Testet är självständigt oavsett databasens utgångsläge: det kör importen
 * två gånger i följd och verifierar att andra körningen inte ändrar någonting
 * - det är själva definitionen av idempotens, snarare än att anta att
 * databasen redan innehåller en tidigare importkörning.
 */
describe('BRF-import idempotens (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaClient;
  const filePath = path.resolve(
    __dirname,
    '../../../Lista 200 BRFer Göteborg.xlsx',
  );

  beforeAll(() => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('andra körningen i rad skapar noll nya BRF:er och matchar alla rader som EXISTING', async () => {
    const firstReport = await runBrfImport(prisma, { filePath, dryRun: false });
    const countAfterFirst = await prisma.brf.count();

    const secondReport = await runBrfImport(prisma, {
      filePath,
      dryRun: false,
    });
    const countAfterSecond = await prisma.brf.count();

    expect(secondReport.totals.created).toBe(0);
    expect(secondReport.totals.errors).toBe(0);
    expect(secondReport.totals.matchedExisting).toBe(
      firstReport.totals.totalRows,
    );
    expect(countAfterSecond).toBe(countAfterFirst);
  }, 60000);

  it('skapar aldrig Supplier eller Agreement utifrån Excel-importen (e-postdomäner får inte tolkas som leverantörssignal)', async () => {
    await runBrfImport(prisma, { filePath, dryRun: false });
    expect(await prisma.supplier.count()).toBe(0);
    expect(await prisma.agreement.count()).toBe(0);
    expect(await prisma.agreementService.count()).toBe(0);
  }, 60000);
});
