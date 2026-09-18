import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { MunicipalityRegistryService } from './municipality-registry.service';
import type {
  ScbCodeList,
  ScbStatisticsClient,
} from '../statistics/scb/scb-statistics-client';

/**
 * BRF-019I2 DEL 14: två distinkta grupper av tester.
 *
 * 1) Read-only assertioner mot det REDAN IMPORTERADE, RIKTIGA registret
 *    (importerat en gång via en skarp `POST /municipalities/refresh` under
 *    denna sprint) - verifierar DEL 3:s "alla 290 kommuner importerade"
 *    och de konkret efterfrågade kommunkoderna, utan att skriva något.
 *
 * 2) refresh()-LOGIKEN (idempotens, insert/update/deactivate,
 *    "orimligt liten källa"-spärren) testas mot en FAKE ScbStatisticsClient
 *    med HELT FIKTIVA kommunkoder ("9001" osv.) - aldrig mot riktiga
 *    SCB-koder - så ett testkörning aldrig kan skriva över/inaktivera
 *    riktiga, redan importerade kommuner. Städas i afterAll.
 */
describe('MunicipalityRegistryService (BRF-019I2, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('DEL 3: det redan importerade, riktiga registret (read-only)', () => {
    it('innehåller exakt 290 aktiva kommuner', async () => {
      const count = await prisma.municipality.count({
        where: { active: true },
      });
      expect(count).toBe(290);
    });

    it('har 290 unika kommunkoder', async () => {
      const rows = await prisma.municipality.findMany({
        where: { active: true },
        select: { code: true },
      });
      const uniqueCodes = new Set(rows.map((r) => r.code));
      expect(uniqueCodes.size).toBe(290);
    });

    it.each([
      ['1480', 'Göteborg', '14', 'Västra Götalands län'],
      ['1481', 'Mölndal', '14', 'Västra Götalands län'],
      ['1402', 'Partille', '14', 'Västra Götalands län'],
      ['1401', 'Härryda', '14', 'Västra Götalands län'],
      ['1384', 'Kungsbacka', '13', 'Hallands län'],
    ])(
      'kommunkod %s -> %s (länskod %s, %s)',
      async (code, name, countyCode, countyName) => {
        const row = await prisma.municipality.findUnique({ where: { code } });
        expect(row).not.toBeNull();
        expect(row!.name).toBe(name);
        expect(row!.countyCode).toBe(countyCode);
        expect(row!.countyName).toBe(countyName);
        expect(row!.active).toBe(true);
      },
    );

    it('BRF-019I3 DEL 3/13: list() (samma metod GET /municipalities/frontend-dropdownen anropar) returnerar alla 290 kommuner, och Node/ICU:s "sv-SE"-collation sorterar dem korrekt (Å/Ä/Ö sist, EFTER Ö-fritt Ystad/Öckerö - INTE Postgres databascollation, som testet nedan visar avviker)', async () => {
      const service = new MunicipalityRegistryService(
        prisma,
        {} as never, // scbClient rörs aldrig av list()
      );
      const rows = await service.list();
      expect(rows).toHaveLength(290);

      const names = rows.map((r) => r.name);
      const sortedBySwedishLocale = [...names].sort((a, b) =>
        a.localeCompare(b, 'sv-SE'),
      );
      // §DEL 3: Å/Ä/Ö-kommuner ska hamna SIST (efter Ö kommer alfabetet inte
      // längre - Å/Ä/Ö är egna bokstäver EFTER Z i svensk ordning), inte
      // sammanblandade med A/O-liknande namn.
      const firstAoUmlautIndex = sortedBySwedishLocale.findIndex((n) =>
        /^[ÅÄÖ]/.test(n),
      );
      expect(firstAoUmlautIndex).toBeGreaterThan(-1);
      expect(
        sortedBySwedishLocale
          .slice(firstAoUmlautIndex)
          .every((n) => /^[ÅÄÖ]/.test(n)),
      ).toBe(true);

      // Dokumenterat fynd (BRF-019I3): databasens EGEN `ORDER BY name`
      // (Postgres default collation) sorterar INTE enligt svenska
      // alfabetregler - Å/Ä/Ö hamnar utspridda bland A/O-liknande namn
      // istället för sist. `list()` returnerar därför INTE redan
      // Swedish-sorterad data - frontenden MÅSTE (och gör, se
      // `sortedMunicipalities` i discovery-sidan) sortera klientsidigt med
      // `localeCompare('sv-SE')` istället för att lita på API-ordningen.
      expect(names).not.toEqual(sortedBySwedishLocale);
    });

    it('DEL 14: Municipality påverkar INTE production authorization - Kungsbacka finns i registret men har ingen aktiverad DiscoveryScopeAuthorization', async () => {
      const auth = await prisma.discoveryScopeAuthorization.findUnique({
        where: {
          provider_normalizedScopeValue: {
            provider: 'SVENSKBRF_DIRECTORY',
            normalizedScopeValue: 'Kungsbacka',
          },
        },
      });
      expect(auth?.productionEnabled ?? false).toBe(false);
    });
  });

  describe('refresh() - logik testad mot en FAKE klient med fiktiva koder OCH en egen källtagg (rör ALDRIG riktiga kommuner)', () => {
    // KRITISKT (upptäckt och åtgärdat under denna sprint, se DOKUMENTATION.md):
    // ett tidigt testförsök utan `source`-isolering råkade INAKTIVERA alla
    // 290 riktiga, redan importerade kommuner - eftersom refresh()s
    // "vad försvann"-jämförelse ursprungligen skannade ALLA rader oavsett
    // källa. `MunicipalityRegistryService`s tredje konstruktorargument
    // (`source`) skopar nu BÅDE jämförelsen och skrivningarna till EN
    // källtagg - ett test som använder `'TEST'` kan därför fysiskt inte
    // röra de riktiga `'SCB'`-taggade raderna, oavsett kodkollision.
    const TEST_SOURCE = 'TEST';

    afterAll(async () => {
      await prisma.municipality.deleteMany({ where: { source: TEST_SOURCE } });
    });

    function buildFakeClient(
      kommunValues: { code: string; label: string }[],
    ): ScbStatisticsClient {
      const kommunList: ScbCodeList = {
        id: 'vs_RegionKommun07EjAggr',
        label: 'Kommuner',
        values: kommunValues,
      };
      const lanList: ScbCodeList = {
        id: 'vs_RegionLän99EjAggr',
        label: 'Län',
        values: [{ code: '95', label: 'Testlän' }],
      };
      return {
        getCodeList: (id: string) => {
          if (id === 'vs_RegionKommun07EjAggr')
            return Promise.resolve(kommunList);
          if (id === 'vs_RegionLän99EjAggr') return Promise.resolve(lanList);
          return Promise.reject(new Error(`Oväntat kodliste-id i test: ${id}`));
        },
      } as unknown as ScbStatisticsClient;
    }

    it('§DEL 13: en orimligt liten källa (under 250 rader) lämnar registret HELT orört och kastar ett tydligt fel', async () => {
      const tooSmallClient = buildFakeClient([
        { code: '9500', label: 'Testkommun-tomt' },
      ]);
      const service = new MunicipalityRegistryService(
        prisma,
        tooSmallClient,
        TEST_SOURCE,
      );
      await expect(service.refresh()).rejects.toThrow(/orimligt lågt/);

      const leaked = await prisma.municipality.findUnique({
        where: { code: '9500' },
      });
      expect(leaked).toBeNull();
    });

    it('DEL 14: idempotent refresh - andra körningen ger 0 inserted/updated, allt unchanged', async () => {
      // 250 fiktiva rader (kod 9000-9249) för att passera §DEL 13:s rimlighetsspärr.
      const fakeRows = Array.from({ length: 250 }, (_, i) => ({
        code: `9${String(i).padStart(3, '0')}`,
        label: `Testkommun-idempotent-${i}`,
      }));
      const client = buildFakeClient(fakeRows);
      const service = new MunicipalityRegistryService(
        prisma,
        client,
        TEST_SOURCE,
      );

      const first = await service.refresh();
      expect(first.inserted).toBe(250);
      expect(first.updated).toBe(0);

      const second = await service.refresh();
      expect(second.inserted).toBe(0);
      expect(second.updated).toBe(0);
      expect(second.unchanged).toBe(250);

      const rows = await prisma.municipality.findMany({
        where: { code: { in: fakeRows.map((r) => r.code) } },
      });
      expect(rows).toHaveLength(250); // fortfarande inga dubbletter

      // Dubbelkolla att de RIKTIGA kommunerna är helt opåverkade av denna körning.
      const realCount = await prisma.municipality.count({
        where: { active: true, source: 'SCB' },
      });
      expect(realCount).toBe(290);
    });

    it('DEL 13: en kommun som försvinner ur en (rimligt stor) källa markeras INAKTIV, raderas ALDRIG', async () => {
      // Egen kodrymd (9600-9850), disjunkt från föregående test, för tydliga assertions.
      const fakeRowsFull = Array.from({ length: 251 }, (_, i) => ({
        code: `9${String(600 + i)}`,
        label: `Testkommun-stale-${i}`,
      }));
      const clientFull = buildFakeClient(fakeRowsFull);
      const serviceFull = new MunicipalityRegistryService(
        prisma,
        clientFull,
        TEST_SOURCE,
      );
      await serviceFull.refresh();

      const disappearingCode = fakeRowsFull[fakeRowsFull.length - 1].code;
      const fakeRowsShrunk = fakeRowsFull.slice(0, -1); // en rad "försvinner" - fortfarande 250, över spärren
      const clientShrunk = buildFakeClient(fakeRowsShrunk);
      const serviceShrunk = new MunicipalityRegistryService(
        prisma,
        clientShrunk,
        TEST_SOURCE,
      );
      const result = await serviceShrunk.refresh();
      expect(result.deactivated).toBe(1);

      const row = await prisma.municipality.findUnique({
        where: { code: disappearingCode },
      });
      expect(row).not.toBeNull(); // ALDRIG raderad
      expect(row!.active).toBe(false); // men markerad inaktiv

      // Dubbelkolla att de RIKTIGA kommunerna är helt opåverkade av denna körning.
      const realCount = await prisma.municipality.count({
        where: { active: true, source: 'SCB' },
      });
      expect(realCount).toBe(290);
    });
  });
});
