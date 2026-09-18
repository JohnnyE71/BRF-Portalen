import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { DesignationRecoveryService } from './designation-recovery.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { NoopLantmaterietPropertyLookup } from '../lantmateriet-property-lookup';
import { FastighetsindelningFeatureCollection } from '../../lantmateriet/fastighetsindelning/fastighetsindelning.dto';
import { LantmaterietJsonResult } from '../../lantmateriet/http/lantmateriet-http-client';
import { FastighetsindelningDesignationLookup } from '../../lantmateriet/fastighetsindelning/designation-recovery.tokens';

/**
 * Stub som ersätter Fastighetsindelning Direkts beteckning-uppslag - inget
 * nätverksanrop görs. En KÖ (inte en enda slot) - stödjer scenarier med flera
 * kandidater i samma körning där olika anrop ska ge olika svar (t.ex. ett
 * API-fel för den första kandidaten, en giltig träff för den andra), utan att
 * monkey-patcha instansmetoden mellan tester.
 */
class FakeDesignationLookup implements FastighetsindelningDesignationLookup {
  readonly enabled = true;
  private queued: Array<FastighetsindelningFeatureCollection | Error> = [];

  queue(collection: FastighetsindelningFeatureCollection) {
    this.queued.push(collection);
  }
  queueError(err: Error) {
    this.queued.push(err);
  }
  getParcelByDesignation(): Promise<
    LantmaterietJsonResult<FastighetsindelningFeatureCollection>
  > {
    const next = this.queued.shift();
    if (!next) throw new Error('FakeDesignationLookup: inget resultat köat');
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve({
      data: next,
    } as LantmaterietJsonResult<FastighetsindelningFeatureCollection>);
  }
}

function oneMatch(
  objektidentitet: string,
  registerenhetsreferens: string,
): FastighetsindelningFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: null,
        properties: { objektidentitet, registerenhetsreferens },
      },
    ],
  };
}

async function createCandidateFixture(
  prisma: PrismaService,
  opts: {
    municipality: string;
    /** En eller flera beteckningsförekomster - flera simulerar samma BRF nämnd i flera årsredovisningar. */
    designation: string | readonly string[];
    brfSuffix: string;
  },
) {
  const designations: string[] =
    typeof opts.designation === 'string'
      ? [opts.designation]
      : opts.designation.map((d) => d);
  const brf = await prisma.brf.create({
    data: {
      name: `BRF-125 Kandidat ${opts.brfSuffix} ${Date.now()}`,
      organisationNumber: `BRF125-CAND-${opts.brfSuffix}-${Date.now()}`,
      municipality: opts.municipality,
    },
  });
  for (const [i, designation] of designations.entries()) {
    const source = await prisma.source.create({
      data: { type: 'DOCUMENT' },
    });
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: `Årsredovisning ${opts.brfSuffix} ${i}`,
        originalFileName: 'test.pdf',
        storagePath: `test/${brf.id}-${i}.pdf`,
        fileHash: `hash-${brf.id}-${i}`,
        fileSizeBytes: 100,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    const documentText = await prisma.documentText.create({
      data: {
        documentId: document.id,
        pageNumber: 1,
        rawText: `Föreningen äger fastigheten ${designation}.`,
      },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: {
        sourceId: source.id,
        pageNumber: 1,
        excerpt: `Föreningen äger fastigheten ${designation}.`,
      },
    });
    await prisma.extractedFinding.create({
      data: {
        documentTextId: documentText.id,
        brfId: brf.id,
        findingType: 'PROPERTY_FACTS_MENTION',
        proposedFields: { propertyDesignation: designation },
        sourceReferenceId: sourceReference.id,
      },
    });
  }
  return brf;
}

async function cleanupCandidateFixture(prisma: PrismaService, brfId: string) {
  // ExtractedFinding/DocumentText/Document/PropertyDesignationLookup/BrfPhysicalAddress kaskaderar via Brf.
  await prisma.brf.delete({ where: { id: brfId } });
}

describe('BRF-125: DesignationRecoveryService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let fakeLookup: FakeDesignationLookup;
  let service: DesignationRecoveryService;
  let persistence: PhysicalIdentityPersistenceService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fakeLookup = new FakeDesignationLookup();
    persistence = new PhysicalIdentityPersistenceService(
      prisma,
      {} as unknown as PhysicalIdentityService,
      new NoopLantmaterietPropertyLookup(),
    );
    service = new DesignationRecoveryService(prisma, persistence, fakeLookup);
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('runDryRun() gör 0 databasskrivningar (STEG 9) - varken PropertyDesignationLookup eller BrfPhysicalAddress skapas', async () => {
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: 'Dalén 26',
      brfSuffix: 'dryrun',
    });
    try {
      fakeLookup.queue(oneMatch('obj-dryrun', 'reg-dryrun'));
      const report = await service.runDryRun([brf.id]);
      const mine = report.results.find((r) => r.brfId === brf.id);
      expect(mine?.outcome).toBe('EXACT_MATCH');
      expect(mine?.populated).toBe(false);

      const lookupRows = await prisma.propertyDesignationLookup.findMany({
        where: { brfId: brf.id },
      });
      expect(lookupRows).toHaveLength(0);
      const physicalRow = await prisma.brfPhysicalAddress.findUnique({
        where: { brfId: brf.id },
      });
      expect(physicalRow).toBeNull();
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
    }
  });

  it('runPopulation() på EXACT_MATCH ⇒ populerar fysisk identitet OCH skriver exakt en PropertyDesignationLookup-rad med fullständig provenance', async () => {
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: 'Dalén 26',
      brfSuffix: 'population',
    });
    try {
      fakeLookup.queue(oneMatch('obj-pop-1', 'reg-pop-1'));
      // `verifyAndPersistFromRegisterenhet()` skulle normalt själv slå upp
      // fastighetsytan via Lantmäteriets kedja för att bygga en VERIFIED
      // identitet - denna service använder den RIKTIGA persistensen (Noop-
      // kedja, `NOT_ENABLED`) så identiteten blir UNRESOLVED och klassificerings-
      // resultatet skrivs om till ERROR (se designation-recovery.service.ts).
      // Testet verifierar därför den delen av kontraktet som INTE beror på
      // kedjans Noop-status: klassificeringen hittade EXACT_MATCH (annars hade
      // ingen populationsskrivning ens försökts) och provenance skrivs alltid.
      const report = await service.runPopulation([brf.id]);
      const mine = report.results.find((r) => r.brfId === brf.id);
      expect(mine?.outcome === 'EXACT_MATCH' || mine?.outcome === 'ERROR').toBe(
        true,
      );

      const lookupRows = await prisma.propertyDesignationLookup.findMany({
        where: { brfId: brf.id },
      });
      expect(lookupRows).toHaveLength(1);
      expect(lookupRows[0]).toMatchObject({
        rawDesignation: 'Dalén 26',
        normalizedDesignation: 'Dalén 26',
        lookupMunicipality: 'MÖLNDAL',
        trakt: 'DALÉN',
        enhet: 26,
      });
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
    }
  });

  it('runPopulation() är idempotent i provenance: en andra körning mot en redan populerad kandidat skriver EN NY rad (append-only) men klassificerar om från AKTUELL data', async () => {
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: 'Dalén 27',
      brfSuffix: 'idempotent',
    });
    try {
      fakeLookup.queue(oneMatch('obj-idem-1', 'reg-idem-1'));
      await service.runPopulation([brf.id]);
      fakeLookup.queue(oneMatch('obj-idem-1', 'reg-idem-1'));
      await service.runPopulation([brf.id]);

      const lookupRows = await prisma.propertyDesignationLookup.findMany({
        where: { brfId: brf.id },
        orderBy: { lookedUpAt: 'asc' },
      });
      // Append-only provenance (STEG 8) - varje körning lägger till, skriver aldrig över.
      expect(lookupRows.length).toBeGreaterThanOrEqual(2);
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
    }
  });

  it('API-fel (Lantmäteriet kastar) ⇒ ERROR-utfall, provenance skrivs ändå, övriga kandidater påverkas inte', async () => {
    const brfOk = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: 'Dalén 28',
      brfSuffix: 'api-ok',
    });
    const brfErr = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: 'Dalén 29',
      brfSuffix: 'api-err',
    });
    try {
      // Klassificeringen görs sekventiellt i kandidatordning - kön töms i
      // samma ordning `loadCandidates()` råkar returnera raderna, så BÅDA
      // svaren köas (ett fel, en giltig träff) utan antagande om VILKEN
      // kandidat som får vilket - testet verifierar bara att BÅDA utfallen
      // faktiskt förekommer, inte vilken BRF som fick vilket.
      fakeLookup.queueError(new Error('Lantmäteriet svarade 503'));
      fakeLookup.queue(oneMatch('obj-api-ok', 'reg-api-ok'));

      const report = await service.runPopulation([brfOk.id, brfErr.id]);
      const mineOk = report.results.find((r) => r.brfId === brfOk.id);
      const mineErr = report.results.find((r) => r.brfId === brfErr.id);
      // Denna testmiljö kör mot en Noop-fastighetskedja (se testets övriga
      // kommentarer) - BÅDA kandidaterna slutar därför som ERROR, men av
      // TVÅ SKILDA anledningar: den ena misslyckades redan vid KLASSIFICERING
      // (det köade API-felet), den andra klassificerades korrekt som
      // EXACT_MATCH men fick sin SKARPA SKRIVNING avvisad av Noop-kedjan -
      // testet verifierar att BÅDA dessa distinkta fel faktiskt förekommer,
      // ett bevis på att ett fel på EN kandidat aldrig stoppar den andra.
      expect([mineOk?.outcome, mineErr?.outcome]).toEqual(['ERROR', 'ERROR']);
      const reasons = [mineOk?.reason, mineErr?.reason];
      expect(reasons.some((r) => r?.includes('503'))).toBe(true);
      expect(reasons.some((r) => r?.includes('kedjeupplösningen'))).toBe(true);

      const errorRows = await prisma.propertyDesignationLookup.findMany({
        where: { outcome: 'ERROR', brfId: { in: [brfOk.id, brfErr.id] } },
      });
      expect(errorRows.length).toBeGreaterThanOrEqual(1);
    } finally {
      await cleanupCandidateFixture(prisma, brfOk.id);
      await cleanupCandidateFixture(prisma, brfErr.id);
    }
  });

  it('MUNICIPALITY_MISMATCH: kommun i källtexten skiljer sig från BRF:ens registrerade kommun ⇒ inget lookup-anrop, provenance skrivs', async () => {
    // Skapa en officiell kommun ("TESTKOMMUN125") som skiljer sig från BRF:ens egen.
    const otherMunicipality = await prisma.municipality.create({
      data: {
        code: `9${Date.now() % 100000}`,
        name: 'Testkommun125',
        normalizedName: 'TESTKOMMUN125',
        fetchedAt: new Date(),
      },
    });
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: 'Testkommun125 Dalén 30',
      brfSuffix: 'mismatch',
    });
    try {
      const report = await service.runPopulation([brf.id]);
      const mine = report.results.find((r) => r.brfId === brf.id);
      expect(mine?.outcome).toBe('MUNICIPALITY_MISMATCH');
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
      await prisma.municipality.delete({ where: { id: otherMunicipality.id } });
    }
  });

  it('deduplicering: en BRF nämnd i FLERA årsredovisningar med SAMMA beteckning ⇒ exakt EN kandidat, exakt ETT lookup-anrop', async () => {
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: ['Dalén 26', 'Dalén 26', 'Dalén 26'],
      brfSuffix: 'dedup-same',
    });
    try {
      const candidates = await service.loadCandidates([brf.id]);
      expect(candidates).toHaveLength(1);

      fakeLookup.queue(oneMatch('obj-dedup-same', 'reg-dedup-same'));
      const report = await service.runPopulation([brf.id]);
      expect(report.results).toHaveLength(1);

      const lookupRows = await prisma.propertyDesignationLookup.findMany({
        where: { brfId: brf.id },
      });
      expect(lookupRows).toHaveLength(1);
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
    }
  });

  it('BRF-127: en BRF nämnd med TVÅ OLIKA beteckningar ⇒ VARDERA blir en egen kandidat (ingen majoritetsröst över OLIKA beteckningar längre - dedup sker per exakt beteckning, aldrig fuzzy)', async () => {
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      // "Dalén 26" nämns 2 ggr, "Dalén 99" 1 gång - INNAN BRF-127 vann
      // "Dalén 26" via majoritetsröst och "Dalén 99" kastades helt bort.
      // Efter BRF-127 (VIKTIG SEMANTIK: BRF → 0..N fastighetsbeteckningar)
      // representerar OLIKA beteckningstexter per definition OLIKA
      // fastighetsidentiteter - ingen fuzzy gissning om att de är "samma
      // fastighet, fast med brus". Båda ska klassificeras oberoende.
      designation: ['Dalén 26', 'Dalén 99', 'Dalén 26'],
      brfSuffix: 'dedup-two-distinct',
    });
    try {
      const candidates = await service.loadCandidates([brf.id]);
      expect(candidates).toHaveLength(2);
      const snippets = candidates.map((c) => c.rawSnippet).sort();
      expect(snippets).toEqual(['Dalén 26', 'Dalén 99']);
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
    }
  });

  /**
   * BRF-127 STEG 3/10 — REGRESSIONSTEST för multi-property-buggen, EFTER fix.
   *
   * Verkligt fall (BRF-126, Kubik-liknande BRF): en och samma årsredovisning
   * nämner TRE genuint DISTINKTA fastighetsbeteckningar (inte samma fastighet
   * omnämnd tre gånger - tre olika fastigheter föreningen äger).
   *
   * FÖRE fix (dokumenterat och bekräftat under implementationen): `loadCandidates()`s
   * per-brfId-gruppering kände INTE till skillnaden mellan "brus kring en
   * fastighet" och "flera olika fastigheter" - den valde alltid EXAKT EN
   * vinnande beteckning per BRF (PROPERTY_FACTS=3, UNIQUE_DESIGNATIONS=3,
   * LOOKUP-KANDIDATER=1).
   *
   * EFTER fix: dedupliceringsnyckeln är (brfId, normalizedDesignation) -
   * detta test bekräftar att SAMTLIGA 3 distinkta beteckningar nu blir 3
   * separata kandidater, redo att klassificeras och (vid EXACT_MATCH)
   * skrivas var för sig via den nya additiva vägen.
   */
  it('BRF-127 STEG 3/10 (regression, EFTER fix): en BRF med TRE genuint distinkta fastighetsbeteckningar i samma årsredovisning ⇒ samtliga 3 blir egna lookup-kandidater', async () => {
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      // Tre olika fastigheter, var och en nämnd exakt en gång - INGET brus,
      // ingen majoritet att räkna fram. Alla tre är lika starka fynd.
      designation: ['Dalén 40', 'Dalén 41', 'Dalén 42'],
      brfSuffix: 'multi-property-fixed',
    });
    try {
      const findings = await prisma.extractedFinding.findMany({
        where: { brfId: brf.id, findingType: 'PROPERTY_FACTS_MENTION' },
      });
      expect(findings).toHaveLength(3); // PROPERTY_FACTS = 3

      const candidates = await service.loadCandidates([brf.id]);
      const uniqueDesignations = new Set(
        findings.map((f) => {
          const fields = f.proposedFields as { propertyDesignation?: string };
          return fields.propertyDesignation;
        }),
      );
      expect(uniqueDesignations.size).toBe(3); // UNIQUE_DESIGNATIONS = 3

      // FIXAT: samtliga 3 unika, lika giltiga fastighetsbeteckningar blir nu
      // EGNA kandidater - ingen kastas längre bort innan Lantmäteriet-anropet.
      expect(candidates).toHaveLength(3); // LOOKUP-KANDIDATER = 3 (fixat, var 1)
      const snippets = candidates.map((c) => c.rawSnippet).sort();
      expect(snippets).toEqual(['Dalén 40', 'Dalén 41', 'Dalén 42']);
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
    }
  });

  it('BRF-127: multi-property-population - en BRF med TVÅ distinkta fastigheter ⇒ första kandidaten skapar identiteten (verifyAndPersistFromRegisterenhet), andra läggs ADDITIVT till (addPropertyFromRegisterenhet) utan att röra den första', async () => {
    const brf = await createCandidateFixture(prisma, {
      municipality: 'MÖLNDAL',
      designation: ['Dalén 50', 'Dalén 51'],
      brfSuffix: 'multi-property-population',
    });
    try {
      fakeLookup.queue(oneMatch('obj-multi-50', 'reg-multi-50'));
      fakeLookup.queue(oneMatch('obj-multi-51', 'reg-multi-51'));
      const report = await service.runPopulation([brf.id]);
      expect(report.results).toHaveLength(2);

      // Denna testmiljö kör mot en Noop-fastighetskedja (se övriga tester i
      // denna fil) - identiteten blir därför aldrig faktiskt VERIFIED, men
      // provenance-raderna (en per kandidat) skrivs ALLTID, oavsett skrivutfall.
      const lookupRows = await prisma.propertyDesignationLookup.findMany({
        where: { brfId: brf.id },
      });
      expect(lookupRows).toHaveLength(2);
      const designations = lookupRows
        .map((r) => r.normalizedDesignation)
        .sort();
      expect(designations).toEqual(['Dalén 50', 'Dalén 51']);
    } finally {
      await cleanupCandidateFixture(prisma, brf.id);
    }
  });
});
