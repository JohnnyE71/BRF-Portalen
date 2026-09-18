import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentDiscoverySettingsService } from './document-discovery-settings.service';

/**
 * BRF-026A DEL 22 #18: settings-persistens mot en riktig databas -
 * singleton-mönstret (skapa defaultraden första gången, uppdatera samma
 * rad därefter, aldrig en andra rad).
 */
describe('DocumentDiscoverySettingsService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: DocumentDiscoverySettingsService;
  let createdId: string | null = null;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new DocumentDiscoverySettingsService(prisma);
  }, 30000);

  afterAll(async () => {
    // BRF-026A: städar ENDAST bort raden om testet självt skapade den
    // (dvs. ingen rad fanns innan) - rör aldrig en redan existerande,
    // administratörssparad konfiguration.
    if (createdId) {
      await prisma.documentDiscoverySettings.deleteMany({
        where: { id: createdId },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  it('skapar en defaultrad första gången getSettings() anropas, om ingen finns', async () => {
    const before = await prisma.documentDiscoverySettings.findFirst();
    const settings = await service.getSettings();
    if (!before) {
      createdId = settings.id;
      expect(settings.annualReportEnabled).toBe(true);
      expect(settings.managementReportEnabled).toBe(true);
      expect(settings.priorityYears).toEqual([2025, 2024, 2023, 2022]);
      expect(settings.primaryYear).toBe(2025);
      expect(settings.queriesPerBrf).toBe(2);
    }
  });

  it('updateSettings() uppdaterar SAMMA singleton-rad - skapar aldrig en andra', async () => {
    const before = await service.getSettings();
    const countBefore = await prisma.documentDiscoverySettings.count();

    const updated = await service.updateSettings({
      annualReportEnabled: true,
      managementReportEnabled: false,
      priorityYears: [2025, 2024],
      primaryYear: 2025,
      localCrawlEnabled: true,
      externalSearchEnabled: true,
      queriesPerBrf: 3,
      earlyStopEnabled: true,
      allowUnknownYearToReview: false,
      hsbRiksbyggenEnabled: true,
      brokerSiteEnabled: true,
    });

    const countAfter = await prisma.documentDiscoverySettings.count();
    expect(countAfter).toBe(countBefore);
    expect(updated.id).toBe(before.id);
    expect(updated.managementReportEnabled).toBe(false);
    expect(updated.priorityYears).toEqual([2025, 2024]);
    expect(updated.queriesPerBrf).toBe(3);

    // Återställ till den bekräftade defaultkonfigurationen (DEL 4) så
    // efterföljande tester/körningar i samma dev-databas inte påverkas.
    // BRF-026B: brokerSiteEnabled=false är det FAKTISKA defaultvärdet
    // (ToS-avstämning, se ARCHITECTURE.md) - INTE true.
    await service.updateSettings({
      annualReportEnabled: true,
      managementReportEnabled: true,
      priorityYears: [2025, 2024, 2023, 2022],
      primaryYear: 2025,
      localCrawlEnabled: true,
      externalSearchEnabled: true,
      queriesPerBrf: 2,
      earlyStopEnabled: true,
      allowUnknownYearToReview: true,
      hsbRiksbyggenEnabled: true,
      brokerSiteEnabled: false,
    });
  });

  it('kastar BadRequestException för ogiltig konfiguration - skriver ALDRIG en ogiltig rad', async () => {
    const before = await service.getSettings();
    await expect(
      service.updateSettings({
        annualReportEnabled: true,
        managementReportEnabled: true,
        priorityYears: [2025, 2024],
        primaryYear: 2019, // saknas i priorityYears
        localCrawlEnabled: true,
        externalSearchEnabled: true,
        queriesPerBrf: 2,
        earlyStopEnabled: true,
        allowUnknownYearToReview: true,
        hsbRiksbyggenEnabled: true,
        brokerSiteEnabled: true,
      }),
    ).rejects.toThrow();

    const after = await service.getSettings();
    expect(after.primaryYear).toBe(before.primaryYear);
  });

  it('klampar en för hög queriesPerBrf till SEARCH_BUDGET.MAX_QUERIES_PER_BRF istället för att spara den råa siffran', async () => {
    const updated = await service.updateSettings({
      annualReportEnabled: true,
      managementReportEnabled: true,
      priorityYears: [2025, 2024, 2023, 2022],
      primaryYear: 2025,
      localCrawlEnabled: true,
      externalSearchEnabled: true,
      queriesPerBrf: 999,
      earlyStopEnabled: true,
      allowUnknownYearToReview: true,
      hsbRiksbyggenEnabled: true,
      brokerSiteEnabled: true,
    });
    expect(updated.queriesPerBrf).toBe(6);

    // Återställ. BRF-026B: brokerSiteEnabled=false är det FAKTISKA
    // defaultvärdet (ToS-avstämning, se ARCHITECTURE.md) - INTE true.
    await service.updateSettings({
      annualReportEnabled: true,
      managementReportEnabled: true,
      priorityYears: [2025, 2024, 2023, 2022],
      primaryYear: 2025,
      localCrawlEnabled: true,
      externalSearchEnabled: true,
      queriesPerBrf: 2,
      earlyStopEnabled: true,
      allowUnknownYearToReview: true,
      hsbRiksbyggenEnabled: true,
      brokerSiteEnabled: false,
    });
  });
});
