import 'dotenv/config';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfBolagsverketCompareService } from '../compare/brf-bolagsverket-compare.service';
import { BrfBolagsverketImportService } from '../snapshot/bolagsverket-organisation-import.service';
import { BolagsverketAddressSharingService } from '../snapshot/shared-address';
import { BolagsverketBulkCheckService } from './bolagsverket-bulk-check.service';
import { BolagsverketReviewQueueService } from './bolagsverket-review-queue.service';
import { BolagsverketBulkCheckRun } from '../../../generated/prisma/client';
import { BrfComparisonResult } from '../diff/brf-comparison.types';

/**
 * Integrationstest mot den lokala dev-databasen. TESTISOLERING (BRF-005C,
 * krav #10, hög prioritet): `start()` anropas ALLTID med en explicit
 * `brfIds`-scope begränsad till DENNA sviten egna testfixturer - ALDRIG
 * utan argument. Det gör att testkörningen ALDRIG kan röra de 199 riktiga
 * BRF:erna eller deras BolagsverketCheckResult/BolagsverketOrganisation-
 * rader, oavsett om testet kraschar - genuin isolering, inte cleanup.
 *
 * BRF-005C-ARKITEKTURSKIFTE: `compare()` gör INGA nätverksanrop längre -
 * den jämför bara mot en redan lagrad `BolagsverketOrganisation`-snapshot.
 * Scenarierna nedan skapar därför snapshot-raderna DIREKT (motsvarande vad
 * en tidigare `bulk-import` skulle ha gjort), istället för att fejka en
 * Bolagsverket-klient. IDENTITY_CONFLICT och nätverksfel är inte längre
 * meningsfulla scenarier HÄR (en snapshot kan per konstruktion aldrig finnas
 * i konflikt - se import-tjänsten - och `compare()` gör inga anrop som kan
 * misslyckas) - de täcks istället av
 * bulk-import/bolagsverket-bulk-import.integration.spec.ts. Ett genuint
 * OVÄNTAT fel (för att bevisa att EN BRF:s fel inte stoppar resten)
 * simuleras istället med en riktad `jest.spyOn`, som fortfarande använder
 * den RIKTIGA tjänsten för alla andra BRF:er.
 */
describe('BolagsverketBulkCheckService (integrationstest mot dev-databasen, isolerad scope)', () => {
  let prisma: PrismaService;
  let compareService: BrfBolagsverketCompareService;
  let bulkCheckService: BolagsverketBulkCheckService;
  let reviewQueueService: BolagsverketReviewQueueService;

  const suffix = Date.now();
  const orgNumbers = {
    noDiff: `9200000${suffix}`.slice(0, 10),
    different: `9200001${suffix}`.slice(0, 10),
    remoteOnly: `9200002${suffix}`.slice(0, 10),
    localOnly: `9200003${suffix}`.slice(0, 10),
    simulatedFailure: `9200004${suffix}`.slice(0, 10),
    addressDiff: `9200005${suffix}`.slice(0, 10),
  };
  const brfIds: Record<keyof typeof orgNumbers, string> = {} as never;
  const testRunIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    // compare() gör inga nätverksanrop, så importService behövs bara
    // strukturellt för konstruktorn (aldrig anropad via compare()/bulk-check).
    const importService = new BrfBolagsverketImportService(prisma, null, null);
    const addressSharingService = new BolagsverketAddressSharingService(prisma);
    compareService = new BrfBolagsverketCompareService(
      prisma,
      importService,
      addressSharingService,
    );
    bulkCheckService = new BolagsverketBulkCheckService(prisma, compareService);
    reviewQueueService = new BolagsverketReviewQueueService(
      prisma,
      addressSharingService,
    );

    const scenarios: {
      key: keyof typeof orgNumbers;
      localName: string;
      localMunicipality: string | null;
      localStreet?: string | null;
      remoteName: string | null;
      remoteOrganisationForm: string | null;
      remoteStreet?: string | null;
    }[] = [
      {
        key: 'noDiff',
        localName: 'BRF Ingen Diff',
        localMunicipality: null,
        remoteName: 'BRF Ingen Diff',
        remoteOrganisationForm: null,
      },
      {
        // Namn-ONLY-skillnad (BRF-005D): ska INTE räknas som "behöver
        // granskas" - se grundprincipen om att name DIFFERENT för i princip
        // alla BRF:er inte i sig är ett datakvalitetsproblem.
        key: 'different',
        localName: `Bulk-check Testfixtur different ${suffix}`,
        localMunicipality: null,
        remoteName: 'Ett HELT annat namn',
        remoteOrganisationForm: null,
      },
      {
        key: 'remoteOnly',
        localName: 'BRF Remote Only',
        localMunicipality: null,
        remoteName: 'BRF Remote Only',
        remoteOrganisationForm: 'Bostadsrättsförening',
      },
      {
        key: 'localOnly',
        localName: 'BRF Local Only',
        localMunicipality: 'Göteborg',
        remoteName: 'BRF Local Only',
        remoteOrganisationForm: null,
      },
      {
        key: 'simulatedFailure',
        localName: `Bulk-check Testfixtur simulatedFailure ${suffix}`,
        localMunicipality: null,
        remoteName: `Bulk-check Testfixtur simulatedFailure ${suffix}`,
        remoteOrganisationForm: null,
      },
      {
        // Genuin ADRESSAVVIKELSE (BRF-005D) - namnet matchar (isolerar
        // effekten), men gatuadressen skiljer sig. SKA räknas som "behöver
        // granskas" och prioriteras högst efter identitetskonflikt/kontrollfel.
        key: 'addressDiff',
        localName: 'BRF Adressavvikelse',
        localMunicipality: null,
        localStreet: 'Gamla Vägen 1',
        remoteName: 'BRF Adressavvikelse',
        remoteOrganisationForm: null,
        remoteStreet: 'Nya Vägen 2',
      },
    ];

    for (const s of scenarios) {
      const orgNumberDigits = orgNumbers[s.key];
      const brf = await prisma.brf.create({
        data: {
          name: s.localName,
          organisationNumber: `${orgNumberDigits.slice(0, 6)}-${orgNumberDigits.slice(6)}`,
          municipality: s.localMunicipality,
          correspondenceStreet: s.localStreet ?? null,
        },
      });
      brfIds[s.key] = brf.id;
      await prisma.bolagsverketOrganisation.create({
        data: {
          brfId: brf.id,
          organisationNumber: orgNumberDigits,
          name: s.remoteName,
          organisationForm: s.remoteOrganisationForm,
          correspondenceStreet: s.remoteStreet ?? null,
          fetchedAt: new Date(),
        },
      });
    }
  }, 30000);

  afterAll(async () => {
    for (const id of Object.values(brfIds)) {
      await prisma.brf.delete({ where: { id } }).catch(() => undefined);
    }
    for (const id of testRunIds) {
      await prisma.bolagsverketBulkCheckRun
        .delete({ where: { id } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
  }, 30000);

  it('förhindrar överlappande körningar (masskontroll pågår redan)', async () => {
    const runningRun = await prisma.bolagsverketBulkCheckRun.create({
      data: { status: 'RUNNING', totalCount: 1 },
    });
    testRunIds.push(runningRun.id);
    await expect(
      bulkCheckService.start(Object.values(brfIds)),
    ).rejects.toBeInstanceOf(ConflictException);
    await prisma.bolagsverketBulkCheckRun.update({
      where: { id: runningRun.id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
  });

  it('kör hela (scopade) batchen sekventiellt, ett oväntat fel per BRF stoppar inte resten, och aggregeringen stämmer', async () => {
    // VIKTIGT: den ORIGINALA implementationen måste fångas INNAN jest.spyOn
    // ersätter metoden - annars refererar den till spy:n själv (oändlig
    // rekursion/felaktigt beteende för ALLA anrop, inte bara den avsedda BRF:en).
    const originalCompare = compareService.compare.bind(compareService) as (
      brfId: string,
    ) => Promise<BrfComparisonResult>;
    const compareSpy = jest
      .spyOn(compareService, 'compare')
      .mockImplementation((brfId: string) => {
        if (brfId === brfIds.simulatedFailure) {
          throw new Error(
            'Simulerat oväntat fel (inte Bolagsverket-relaterat)',
          );
        }
        return originalCompare(brfId);
      });

    let run: BolagsverketBulkCheckRun;
    try {
      run = await bulkCheckService.start(Object.values(brfIds));
      testRunIds.push(run.id);

      let latest = run;
      for (let i = 0; i < 100 && latest.status === 'RUNNING'; i++) {
        await new Promise((r) => setTimeout(r, 50));
        latest = (await bulkCheckService.getLatest())!;
      }
      expect(latest.id).toBe(run.id);
      expect(latest.status).toBe('COMPLETED');
      expect(latest.totalCount).toBe(6);
      expect(latest.checkedCount).toBe(6);
      expect(latest.noDifferencesCount).toBe(2); // noDiff + localOnly (LOCAL_ONLY räknas inte som avvikelse)
      expect(latest.remoteOnlyOnlyCount).toBe(1); // remoteOnly
      expect(latest.hasDifferentCount).toBe(2); // different (namn) + addressDiff (adress)
      expect(latest.identityConflictCount).toBe(0);
      expect(latest.checkErrorCount).toBe(1); // simulatedFailure
    } finally {
      compareSpy.mockRestore();
    }

    const results = await prisma.bolagsverketCheckResult.findMany({
      where: { brfId: { in: Object.values(brfIds) } },
    });
    const byBrf = new Map(results.map((r) => [r.brfId, r]));

    expect(byBrf.get(brfIds.noDiff)?.outcome).toBe('NO_DIFFERENCES');
    expect(byBrf.get(brfIds.different)?.outcome).toBe('HAS_DIFFERENT');
    expect(byBrf.get(brfIds.different)?.differentCount).toBeGreaterThan(0);
    expect(byBrf.get(brfIds.different)?.nameDifferent).toBe(true);
    expect(byBrf.get(brfIds.different)?.addressDifferentCount).toBe(0);
    expect(byBrf.get(brfIds.remoteOnly)?.outcome).toBe('REMOTE_ONLY_ONLY');
    expect(byBrf.get(brfIds.remoteOnly)?.remoteOnlyCount).toBeGreaterThan(0);
    expect(byBrf.get(brfIds.remoteOnly)?.differentCount).toBe(0);
    expect(byBrf.get(brfIds.localOnly)?.outcome).toBe('NO_DIFFERENCES');
    expect(byBrf.get(brfIds.localOnly)?.localOnlyCount).toBeGreaterThan(0);
    expect(byBrf.get(brfIds.localOnly)?.differingFieldCount).toBe(0);
    expect(byBrf.get(brfIds.addressDiff)?.outcome).toBe('HAS_DIFFERENT');
    expect(byBrf.get(brfIds.addressDiff)?.addressDifferentCount).toBe(1);
    expect(byBrf.get(brfIds.addressDiff)?.nameDifferent).toBe(false);
    // simulatedFailure: spy-felet kastades INNAN recordCheckResult någonsin
    // hann köras - ingen BolagsverketCheckResult-rad ska alltså finnas alls.
    expect(byBrf.get(brfIds.simulatedFailure)).toBeUndefined();

    for (const key of [
      'noDiff',
      'different',
      'remoteOnly',
      'localOnly',
      'addressDiff',
    ] as const) {
      expect(byBrf.get(brfIds[key])?.lastSucceededAt).not.toBeNull();
    }
  }, 30000);

  it('masskontroll kan INTE ändra Brf-fält - samtliga testfixturer oförändrade i övrigt', async () => {
    const brfs = await prisma.brf.findMany({
      where: { id: { in: Object.values(brfIds) } },
    });
    for (const brf of brfs) {
      // "different"-scenariot hade avsiktligt ett HELT ANNAT namn i sin
      // BolagsverketOrganisation-snapshot - om apply av misstag kördes
      // skulle name ha blivit "Ett HELT annat namn". Får ALDRIG hända.
      expect(brf.name).not.toBe('Ett HELT annat namn');
      expect(brf.organisationForm).toBeNull(); // remoteOnly-scenariot fick ALDRIG apply:as
      expect(brf.status).toBeNull();
      expect(brf.businessDescription).toBeNull();
    }
  });

  it('granskningskön (BRF-005D) innehåller ENDAST adressavvikelsen - namn-only/REMOTE_ONLY är inte längre "behöver granskas"', async () => {
    const queue = await reviewQueueService.listNeedsReview();
    const queueIds = new Set(queue.map((q) => q.brfId));

    expect(queueIds.has(brfIds.addressDiff)).toBe(true);
    // Granskningskön visar korrekt förklaring (BRF-005E, krav #8).
    const addressDiffItem = queue.find((q) => q.brfId === brfIds.addressDiff);
    expect(addressDiffItem?.addressDifferenceExplanation).toBe(
      'OTHER_ADDRESS_DIFFERENCE',
    );
    // Namn-ONLY-skillnad ska INTE längre räknas som "behöver granskas" -
    // grundprincipen i BRF-005D.
    expect(queueIds.has(brfIds.different)).toBe(false);
    // REMOTE_ONLY (organisationForm) är "officiell kompletteringsdata", inte
    // ett granskningsbehov - grundprincipen i BRF-005D.
    expect(queueIds.has(brfIds.remoteOnly)).toBe(false);
    expect(queueIds.has(brfIds.noDiff)).toBe(false);
    expect(queueIds.has(brfIds.localOnly)).toBe(false);
    expect(queueIds.has(brfIds.simulatedFailure)).toBe(false);
  });

  it('den fullständiga registeröversikten inkluderar alla sex testfixturer, inkl. deras riktiga outcome och fältspecifika klassificering', async () => {
    const all = await reviewQueueService.listAllWithCheckStatus();
    const byId = new Map(all.map((a) => [a.brfId, a]));
    expect(byId.get(brfIds.noDiff)?.outcome).toBe('NO_DIFFERENCES');
    expect(byId.get(brfIds.noDiff)?.needsReview).toBe(false);
    // Namn-ONLY-skillnad: needsReview=false trots outcome=HAS_DIFFERENT.
    expect(byId.get(brfIds.different)?.needsReview).toBe(false);
    expect(byId.get(brfIds.different)?.nameDifferent).toBe(true);
    expect(byId.get(brfIds.addressDiff)?.needsReview).toBe(true);
    expect(byId.get(brfIds.addressDiff)?.addressDifferentCount).toBe(1);
    // BRF-005E: "Gamla Vägen 1" vs "Nya Vägen 2" - helt olika gatunamn, ingen
    // delning med andra BRF:er, inget c/o -> osäker/generisk förklaring.
    expect(byId.get(brfIds.addressDiff)?.addressDifferenceExplanation).toBe(
      'OTHER_ADDRESS_DIFFERENCE',
    );
    // BRF:er UTAN adressavvikelse får ingen förklaring alls.
    expect(byId.get(brfIds.different)?.addressDifferenceExplanation).toBeNull();
    // simulatedFailure fick aldrig en BolagsverketCheckResult-rad -> "aldrig kontrollerad".
    expect(byId.get(brfIds.simulatedFailure)?.outcome).toBeNull();
  });

  it('dashboard-summeringen (körningsräknarna) matchar den faktiska fördelningen i BolagsverketCheckResult FÖR VÅRA testfixturer', async () => {
    const results = await prisma.bolagsverketCheckResult.findMany({
      where: { brfId: { in: Object.values(brfIds) } },
    });
    const countFor = (outcome: string) =>
      results.filter((r) => r.outcome === outcome).length;

    const latest = await bulkCheckService.getLatest();
    expect(latest!.noDifferencesCount).toBe(countFor('NO_DIFFERENCES'));
    expect(latest!.remoteOnlyOnlyCount).toBe(countFor('REMOTE_ONLY_ONLY'));
    expect(latest!.hasDifferentCount).toBe(countFor('HAS_DIFFERENT'));
    expect(latest!.identityConflictCount).toBe(countFor('IDENTITY_CONFLICT'));
    // checkErrorCount (run) inkluderar simulatedFailure, som INTE fick någon
    // BolagsverketCheckResult-rad (felet uppstod innan recordCheckResult) -
    // detta ÄR den kända, dokumenterade skillnaden mellan "kontrollförsök i
    // denna körning" och "faktiskt sparad kontrollhistorik".
    expect(latest!.checkErrorCount).toBe(countFor('CHECK_ERROR') + 1);
  });
});
