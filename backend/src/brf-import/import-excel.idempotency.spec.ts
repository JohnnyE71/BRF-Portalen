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
    // BRF-025B: mätt som DELTA, inte ett absolut globalt antal - den delade
    // dev-databasen kan redan innehålla legitima, mänskligt godkända
    // Supplier/Agreement-rader från ANDRA funktioner (t.ex. BRF-025A/025B:s
    // TV-/bredbandsgranskning). Ett absolut `toBe(0)` skulle ge falska
    // negativ så fort NÅGON funktion legitimt skapat en enda sådan rad någon
    // gång i databasens historik - det påståendet detta test faktiskt ska
    // bevisa är att IMPORTEN specifikt inte skapar några, inte att databasen
    // globalt är tom.
    const supplierCountBefore = await prisma.supplier.count();
    const agreementCountBefore = await prisma.agreement.count();
    const agreementServiceCountBefore = await prisma.agreementService.count();

    await runBrfImport(prisma, { filePath, dryRun: false });

    expect(await prisma.supplier.count()).toBe(supplierCountBefore);
    expect(await prisma.agreement.count()).toBe(agreementCountBefore);
    expect(await prisma.agreementService.count()).toBe(
      agreementServiceCountBefore,
    );
  }, 60000);
});
