import 'dotenv/config';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PrismaService } from '../prisma/prisma.service';
import { ExternalSourcesService } from './external-sources.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { IdentityConfidence } from '../../generated/prisma/client';
import { ListExternalSourceCandidatesDto } from './dto/list-external-source-candidates.dto';

/** Genererar ett giltigt (Luhn-godkänt) 10-siffrigt organisationsnummer, unikt per seed. */
function generateValidOrgNumber(seed: number): string {
  const base = String(Math.abs(seed) % 1000000000).padStart(9, '0');
  let total = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  const checkDigit = (10 - (total % 10)) % 10;
  const digits = `${base}${checkDigit}`;
  return `${digits.slice(0, 6)}-${digits.slice(6)}`;
}

/** Testdubblett - returnerar redan i minnet lagrade HTML-svar, inget nätverksanrop. */
class FakeSafeHttpClient {
  constructor(private readonly responsesByUrl: Map<string, string>) {}

  fetch(url: string) {
    const html = this.responsesByUrl.get(url);
    if (html === undefined) {
      throw new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`);
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(html, 'utf-8'),
    });
  }
}

describe('ExternalSourcesService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      // cascade: external_source_candidate/_evidence/_finding, external_source_discovery_run
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(overrides: {
    name: string;
    organisationNumber: string;
    website?: string | null;
    municipality?: string | null;
    correspondenceStreet?: string | null;
  }) {
    const brf = await prisma.brf.create({
      data: {
        name: overrides.name,
        organisationNumber: overrides.organisationNumber,
        website: overrides.website ?? null,
        municipality: overrides.municipality ?? null,
        correspondenceStreet: overrides.correspondenceStreet ?? null,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  function buildService(responsesByUrl: Map<string, string> = new Map()) {
    const safeHttp = new FakeSafeHttpClient(
      responsesByUrl,
    ) as unknown as SafeHttpClient;
    return new ExternalSourcesService(prisma, safeHttp);
  }

  it('exakt organisationsnummer på sidan -> hög confidence (VERY_HIGH)', async () => {
    const orgNumber = generateValidOrgNumber(Date.now());
    const brf = await createTestBrf({
      name: 'Brf Testorgnummer',
      organisationNumber: orgNumber,
    });
    const url = 'http://kandidat-test.invalid/orgnummer';
    const service = buildService(
      new Map([
        [
          url,
          `<html><body>Brf Testorgnummer, org.nr ${orgNumber}</body></html>`,
        ],
      ]),
    );

    const result = await service.addManualCandidate(brf.id, {
      url,
      kind: 'BROKER_SITE',
    });

    expect(result.identityConfidence).toBe(IdentityConfidence.VERY_HIGH);
    expect(result.evidence.map((e) => e.type)).toContain(
      'ORGANISATION_NUMBER_ON_PAGE',
    );
    expect(result.status).toBe('PENDING'); // fortfarande mänsklig granskning kvar
  });

  it('namn + adress matchar -> stark match (HIGH)', async () => {
    const brf = await createTestBrf({
      name: 'Brf Testadress',
      organisationNumber: generateValidOrgNumber(Date.now() + 1),
      correspondenceStreet: 'Provgatan 42',
    });
    const url = 'http://kandidat-test.invalid/namnadress';
    const service = buildService(
      new Map([
        [
          url,
          '<html><body>Brf Testadress finns på Provgatan 42.</body></html>',
        ],
      ]),
    );

    const result = await service.addManualCandidate(brf.id, {
      url,
      kind: 'MANAGER_PAGE',
    });

    expect(result.identityConfidence).toBe(IdentityConfidence.HIGH);
    expect(result.evidence.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'EXACT_BRF_NAME_ON_PAGE',
        'ADDRESS_MATCH_ON_PAGE',
      ]),
    );
  });

  it('bara ett liknande (inte exakt) namn -> ingen automatisk match', async () => {
    const brf = await createTestBrf({
      name: 'Brf Solberget Test',
      organisationNumber: generateValidOrgNumber(Date.now() + 2),
    });
    const url = 'http://kandidat-test.invalid/liknandenamn';
    const service = buildService(
      new Map([
        [
          url,
          '<html><body>Välkommen till Brf Solbacken Test, en annan förening.</body></html>',
        ],
      ]),
    );

    const result = await service.addManualCandidate(brf.id, {
      url,
      kind: 'BROKER_SITE',
    });

    expect(result.identityConfidence).toBe(IdentityConfidence.LOW);
    expect(result.evidence).toEqual([]);
  });

  it('fel BRF med liknande (exakt) namn men annat org.nr -> nekas (CONFLICT)', async () => {
    const ownOrg = generateValidOrgNumber(Date.now() + 3);
    const otherOrg = generateValidOrgNumber(Date.now() + 4);
    const brf = await createTestBrf({
      name: 'Brf Konflikttest',
      organisationNumber: ownOrg,
    });
    const url = 'http://kandidat-test.invalid/felbrf';
    const service = buildService(
      new Map([
        [
          url,
          `<html><body>Brf Konflikttest, org.nr ${otherOrg}, en annan förening med samma namn.</body></html>`,
        ],
      ]),
    );

    const result = await service.addManualCandidate(brf.id, {
      url,
      kind: 'BROKER_SITE',
    });

    expect(result.identityConfidence).toBe(IdentityConfidence.CONFLICT);
    expect(result.evidence.map((e) => e.type)).toContain(
      'ORGANISATION_NUMBER_CONFLICT',
    );
  });

  it('ett crawlerfel för en kandidat påverkar inte en annan kandidats crawl', async () => {
    const brf = await createTestBrf({
      name: 'Brf Crawlfel',
      organisationNumber: generateValidOrgNumber(Date.now() + 5),
    });
    const goodUrl = 'http://kandidat-test.invalid/fungerar';
    const badUrl = 'http://kandidat-test.invalid/finns-inte';
    // badUrl saknas medvetet i responseKartan -> FakeSafeHttpClient kastar fel vid crawl.
    const service = buildService(
      new Map([
        [
          goodUrl,
          '<html><body>Brf Crawlfel, kontakt: info@brf-crawlfel.se</body></html>',
        ],
      ]),
    );

    const good = await service.addManualCandidate(brf.id, {
      url: goodUrl,
      kind: 'BROKER_SITE',
    });
    const bad = await service.addManualCandidate(brf.id, {
      url: badUrl,
      kind: 'BROKER_SITE',
    });

    const goodResult = await service.approveAndCrawl(good.id);
    const badResult = await service.approveAndCrawl(bad.id);

    expect(goodResult.status).toBe('CRAWLED');
    expect(badResult.status).toBe('CRAWL_FAILED');
    expect(badResult.crawlError).toBeTruthy();
    // Den goda kandidatens fynd påverkades inte av att den andra misslyckades.
    expect(goodResult.findings.length).toBeGreaterThan(0);
  });

  it('godkänn+crawl extraherar fält och skapar evidence (Source/SourceReference + ExternalSourceFinding)', async () => {
    const brf = await createTestBrf({
      name: 'Brf Extraktionstest',
      organisationNumber: generateValidOrgNumber(Date.now() + 6),
    });
    const url = 'http://kandidat-test.invalid/extraktion';
    const service = buildService(
      new Map([
        [
          url,
          '<html><body>Brf Extraktionstest har 42 lägenheter, byggår 1998. Kontakt: <a href="mailto:styrelsen@brf-extraktionstest.se">mejla</a>.</body></html>',
        ],
      ]),
    );

    const candidate = await service.addManualCandidate(brf.id, {
      url,
      kind: 'BRF_WEBSITE',
    });
    const result = await service.approveAndCrawl(candidate.id);

    expect(result.status).toBe('CRAWLED');
    const apartmentFinding = result.findings.find(
      (f) => f.fieldName === 'APARTMENT_COUNT',
    );
    const emailFinding = result.findings.find((f) => f.fieldName === 'EMAIL');
    expect(apartmentFinding?.rawValue).toBe('42');
    expect(emailFinding?.rawValue).toBe('styrelsen@brf-extraktionstest.se');
    expect(apartmentFinding?.dataQuality).toBe('INFERRED');
    expect(apartmentFinding?.verificationStatus).toBe('UNVERIFIED');
    expect(apartmentFinding?.sourceUrl).toBe(url);

    // Verifiera att en riktig Source (type=WEBSITE) + SourceReference faktiskt skapades.
    const sources = await prisma.source.findMany({
      where: { url, type: 'WEBSITE' },
    });
    expect(sources.length).toBeGreaterThan(0);
  });

  it('extern crawl-data ändrar ALDRIG Brf-raden', async () => {
    const brf = await createTestBrf({
      name: 'Brf Oforandrad',
      organisationNumber: generateValidOrgNumber(Date.now() + 7),
    });
    const url = 'http://kandidat-test.invalid/oforandrad';
    const service = buildService(
      new Map([
        [
          url,
          '<html><body>Brf Oforandrad har 999 lägenheter, byggår 1800. Kontakt: <a href="mailto:helt-annan@example.se">mejla</a>. Tel: <a href="tel:0700000000">ring</a></body></html>',
        ],
      ]),
    );

    const before = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });

    const candidate = await service.addManualCandidate(brf.id, {
      url,
      kind: 'BRF_WEBSITE',
    });
    await service.approveAndCrawl(candidate.id);

    const after = await prisma.brf.findUniqueOrThrow({ where: { id: brf.id } });
    expect(after).toEqual(before); // helt oförändrad trots att sidan hade avvikande uppgifter
  });

  it('en omcrawl av samma källa ersätter dess fynd (ingen dubblering) men bevarar full Source-historik', async () => {
    const brf = await createTestBrf({
      name: 'Brf Omcrawl',
      organisationNumber: generateValidOrgNumber(Date.now() + 8),
    });
    const url = 'http://kandidat-test.invalid/omcrawl';
    const responses = new Map([
      [url, '<html><body>Brf Omcrawl har 10 lägenheter.</body></html>'],
    ]);
    const service = buildService(responses);

    const candidate = await service.addManualCandidate(brf.id, {
      url,
      kind: 'BRF_WEBSITE',
    });
    const firstCrawl = await service.approveAndCrawl(candidate.id);
    expect(firstCrawl.findings).toHaveLength(1);
    expect(firstCrawl.findings[0].rawValue).toBe('10');

    // Sidan har uppdaterats sedan förra hämtningen.
    responses.set(
      url,
      '<html><body>Brf Omcrawl har 15 lägenheter.</body></html>',
    );
    const secondCrawl = await service.recrawl(candidate.id);

    expect(secondCrawl.findings).toHaveLength(1); // fortfarande bara EN rad, inte två
    expect(secondCrawl.findings[0].rawValue).toBe('15'); // uppdaterat värde

    const allFindingsForCandidate = await prisma.externalSourceFinding.findMany(
      {
        where: { candidateId: candidate.id },
      },
    );
    expect(allFindingsForCandidate).toHaveLength(1);

    // Men varje hämtning har lämnat ett eget spår (Source är append-only).
    const sourcesForUrl = await prisma.source.findMany({ where: { url } });
    expect(sourcesForUrl.length).toBeGreaterThanOrEqual(2);
  });

  it('BRF-015 DEL B: en allabrf.se-URL routas genom den dedikerade connectorn, inte den generiska extraktorn', async () => {
    const orgNumber = generateValidOrgNumber(Date.now() + 9);
    const brf = await createTestBrf({
      name: 'Brf Connectortest',
      organisationNumber: orgNumber,
    });
    const url = 'http://www.allabrf.se/brf-connectortest';
    const html = `<html><body>
      <table>
        <tr><td>Förening</td><td>Brf Connectortest</td></tr>
        <tr><td>Organisationsnr</td><td>${orgNumber}</td></tr>
        <tr><td>Antal lägenheter</td><td>77</td></tr>
      </table>
    </body></html>`;
    const service = buildService(new Map([[url, html]]));

    const candidate = await service.addManualCandidate(brf.id, {
      url,
      kind: 'BROKER_SITE',
    });
    expect(candidate.identityConfidence).toBe(IdentityConfidence.VERY_HIGH);

    const crawled = await service.approveAndCrawl(candidate.id);
    expect(crawled.status).toBe('CRAWLED');
    expect(crawled.findings).toEqual([
      expect.objectContaining({ fieldName: 'APARTMENT_COUNT', rawValue: '77' }),
    ]);
  });

  describe('BRF-018: central granskningskö (listCandidatesGlobal/getCandidatesSummary)', () => {
    const seed = Date.now();
    let brfA: { id: string; name: string };
    let brfB: { id: string; name: string };
    let pendingOld: { id: string };
    let pendingNew: { id: string };
    let approvedOne: { id: string };

    beforeAll(async () => {
      brfA = await createTestBrf({
        name: `Brf Källgranskning A ${seed}`,
        organisationNumber: generateValidOrgNumber(seed + 100),
      });
      brfB = await createTestBrf({
        name: `Brf Källgranskning B ${seed}`,
        organisationNumber: generateValidOrgNumber(seed + 101),
      });

      // Skapade direkt via Prisma (inte addManualCandidate) - dessa tester
      // handlar om listning/filter/sortering/paginering, inte om
      // identitetskontrollen, så inget nätverksanrop behövs.
      pendingOld = await prisma.externalSourceCandidate.create({
        data: {
          brfId: brfA.id,
          url: `http://kallgranskning-test.invalid/a-${seed}`,
          domain: `kallgranskning-a-${seed}.invalid`,
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'BRF_WEBSITE',
          status: 'PENDING',
          identityConfidence: 'HIGH',
          discoveredAt: new Date(Date.now() - 60_000),
        },
      });
      pendingNew = await prisma.externalSourceCandidate.create({
        data: {
          brfId: brfB.id,
          url: `http://kallgranskning-test.invalid/b-${seed}`,
          domain: `kallgranskning-b-${seed}.invalid`,
          kind: 'BROKER_SITE',
          discoveryMethod: 'MANUAL',
          status: 'PENDING',
          identityConfidence: 'LOW',
          discoveredAt: new Date(),
        },
      });
      approvedOne = await prisma.externalSourceCandidate.create({
        data: {
          brfId: brfA.id,
          url: `http://kallgranskning-test.invalid/c-${seed}`,
          domain: `kallgranskning-a-${seed}.invalid`,
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'BRF_WEBSITE',
          status: 'APPROVED',
          identityConfidence: 'VERY_HIGH',
        },
      });
    }, 30000);

    function listService() {
      return buildService();
    }

    it('listar globalt över flera BRF:er (utan filter)', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        brfSearch: `${seed}`,
      });
      const ids = res.items.map((i) => i.id);
      expect(ids).toEqual(
        expect.arrayContaining([pendingOld.id, pendingNew.id, approvedOne.id]),
      );
      expect(res.items[0].brf).toBeDefined();
      expect(res.items[0].brf.name).toEqual(expect.any(String));
    });

    it('förvalt sorteringsläge (utan sortBy): väntande först, därefter äldst upptäckt först', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        brfSearch: `${seed}`,
      });
      const pendingIds = res.items
        .filter((i) => i.status === 'PENDING')
        .map((i) => i.id);
      // pendingOld upptäcktes tidigare än pendingNew -> ska komma FÖRE.
      expect(pendingIds.indexOf(pendingOld.id)).toBeLessThan(
        pendingIds.indexOf(pendingNew.id),
      );
      // Samtliga PENDING-poster ska ligga före den APPROVED-posten.
      const approvedIdx = res.items.findIndex((i) => i.id === approvedOne.id);
      for (const id of pendingIds) {
        expect(res.items.findIndex((i) => i.id === id)).toBeLessThan(
          approvedIdx,
        );
      }
    });

    it('paginerar databas-sidigt (pageSize=1 ger exakt en post per sida)', async () => {
      const service = listService();
      const page1 = await service.listCandidatesGlobal({
        brfSearch: `${seed}`,
        page: 1,
        pageSize: 1,
      });
      expect(page1.items).toHaveLength(1);
      expect(page1.total).toBeGreaterThanOrEqual(3);
      expect(page1.totalPages).toBeGreaterThanOrEqual(3);

      const page2 = await service.listCandidatesGlobal({
        brfSearch: `${seed}`,
        page: 2,
        pageSize: 1,
      });
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0].id).not.toBe(page1.items[0].id);
    });

    it('filtrerar på status', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        brfSearch: `${seed}`,
        status: 'APPROVED',
      });
      expect(res.items.map((i) => i.id)).toEqual([approvedOne.id]);
    });

    it('filtrerar på identityConfidence', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        brfSearch: `${seed}`,
        identityConfidence: 'LOW',
      });
      expect(res.items.map((i) => i.id)).toEqual([pendingNew.id]);
    });

    it('filtrerar på domän', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        domain: `kallgranskning-b-${seed}.invalid`,
      });
      expect(res.items.map((i) => i.id)).toEqual([pendingNew.id]);
    });

    it('fritextsöker på BRF-namn', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        brfSearch: `Källgranskning B ${seed}`,
      });
      expect(res.items.map((i) => i.id)).toEqual([pendingNew.id]);
    });

    it('fritextsöker på organisationsnummer', async () => {
      const service = listService();
      const brfARecord = await prisma.brf.findUniqueOrThrow({
        where: { id: brfA.id },
      });
      const res = await service.listCandidatesGlobal({
        brfSearch: brfARecord.organisationNumber ?? undefined,
      });
      expect(res.items.map((i) => i.id)).toEqual(
        expect.arrayContaining([pendingOld.id, approvedOne.id]),
      );
    });

    it('sorterar explicit på fältet BRF (A-Ö) när sortBy uttryckligen anges', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        brfSearch: `${seed}`,
        sortBy: 'brf',
        sortOrder: 'asc',
      });
      const names = res.items.map((i) => i.brf.name);
      const sorted = [...names].sort((a, b) => a.localeCompare(b, 'sv'));
      expect(names).toEqual(sorted);
    });

    it('kombinerade filter (status + domän tillsammans)', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        status: 'PENDING',
        domain: `kallgranskning-a-${seed}.invalid`,
      });
      expect(res.items.map((i) => i.id)).toEqual([pendingOld.id]);
    });

    it('getCandidatesSummary räknar status korrekt och listar endast verkligt förekommande domäner/upptäcktssätt', async () => {
      const service = listService();
      const summary = await service.getCandidatesSummary();
      expect(summary.byStatus.PENDING).toBeGreaterThanOrEqual(2);
      expect(summary.byStatus.APPROVED).toBeGreaterThanOrEqual(1);
      expect(summary.domains).toEqual(
        expect.arrayContaining([
          `kallgranskning-a-${seed}.invalid`,
          `kallgranskning-b-${seed}.invalid`,
        ]),
      );
      expect(summary.discoveryMethods).toEqual(
        expect.arrayContaining(['BRF_WEBSITE', 'MANUAL']),
      );
    });

    it('okänd BRF-sökning ger en tom (inte kraschande) lista', async () => {
      const service = listService();
      const res = await service.listCandidatesGlobal({
        brfSearch: `Finns definitivt inte ${seed}-xyz`,
      });
      expect(res.items).toEqual([]);
      expect(res.total).toBe(0);
    });

    it('ogiltigt statusvärde avvisas av DTO-valideringen (400-beteende)', async () => {
      const dto = plainToInstance(ListExternalSourceCandidatesDto, {
        status: 'NOT_A_REAL_STATUS',
      });
      const errors = await validate(dto);
      expect(errors.some((e) => e.property === 'status')).toBe(true);
    });

    it('godkänn/avvisa via de befintliga endpointerna syns direkt i den centrala listan (ingen parallell beslutsmodell)', async () => {
      const brf = await createTestBrf({
        name: `Brf Källgranskning Beslut ${seed}`,
        organisationNumber: generateValidOrgNumber(seed + 102),
      });
      const url = `http://kallgranskning-test.invalid/beslut-${seed}`;
      const service = buildService(
        new Map([[url, `<html><body>${brf.name}</body></html>`]]),
      );
      const candidate = await service.addManualCandidate(brf.id, {
        url,
        kind: 'BROKER_SITE',
      });

      const rejected = await service.reject(
        candidate.id,
        undefined,
        'Fel BRF (test)',
      );
      expect(rejected.status).toBe('REJECTED');

      const globalView = await service.listCandidatesGlobal({
        brfId: brf.id,
      });
      expect(globalView.items).toHaveLength(1);
      expect(globalView.items[0].status).toBe('REJECTED');
      expect(globalView.items[0].crawlError).toBe('Fel BRF (test)');
    });

    it('en CONFLICT-kandidat kan fortfarande godkännas (mänskligt beslut, ingen hård backend-spärr) och syns korrekt i listan innan dess', async () => {
      const ownOrg = generateValidOrgNumber(seed + 200);
      const otherOrg = generateValidOrgNumber(seed + 201);
      const brf = await createTestBrf({
        name: `Brf Källgranskning Konflikt ${seed}`,
        organisationNumber: ownOrg,
      });
      const url = `http://kallgranskning-test.invalid/konflikt-${seed}`;
      const service = buildService(
        new Map([
          [
            url,
            `<html><body>${brf.name}, org.nr ${otherOrg}, en annan förening med samma namn.</body></html>`,
          ],
        ]),
      );
      const candidate = await service.addManualCandidate(brf.id, {
        url,
        kind: 'BROKER_SITE',
      });
      expect(candidate.identityConfidence).toBe(IdentityConfidence.CONFLICT);

      const listedBefore = await service.listCandidatesGlobal({
        brfId: brf.id,
        identityConfidence: 'CONFLICT',
      });
      expect(listedBefore.items.map((i) => i.id)).toEqual([candidate.id]);

      const approved = await service.approveAndCrawl(candidate.id);
      expect(approved.status).not.toBe('PENDING');
    });
  });

  describe('BRF-072A DEL 15/25: en NY BRF_WEBSITE-kandidat klassificeras redan vid skapandet - landar aldrig onödigt som PENDING', () => {
    it('en känd katalog-/aggregatordomän skapas direkt som REJECTED med DIRECTORY_REJECT_REASON', async () => {
      const brf = await createTestBrf({
        name: 'Brf Del15 Katalogtest',
        organisationNumber: generateValidOrgNumber(Date.now() + 900),
      });
      const service = buildService();

      const candidate = await service.addManualCandidate(brf.id, {
        url: 'https://www.northdata.com/brf-del15-katalogtest',
        kind: 'BRF_WEBSITE',
      });

      expect(candidate.status).toBe('REJECTED');
      expect(candidate.notes).toContain('känd katalog/aggregator');
    });

    it('en URL som redan exakt motsvarar Brf.website skapas direkt som SAME_AS_CURRENT', async () => {
      const brf = await createTestBrf({
        name: 'Brf Del15 SameAsCurrent',
        organisationNumber: generateValidOrgNumber(Date.now() + 901),
        website: 'https://del15-sac-test.invalid/',
      });
      const service = buildService();

      const candidate = await service.addManualCandidate(brf.id, {
        url: 'https://www.del15-sac-test.invalid', // www + utan trailing slash - fortfarande samma webbplats
        kind: 'BRF_WEBSITE',
      });

      expect(candidate.status).toBe('SAME_AS_CURRENT');
      expect(candidate.notes).toContain('motsvarar redan Brf.website');
    });

    it('en normal, ny BRF_WEBSITE-kandidat (varken katalog eller redan känd) skapas fortfarande som PENDING - oförändrat beteende', async () => {
      const brf = await createTestBrf({
        name: 'Brf Del15 NormalKandidat',
        organisationNumber: generateValidOrgNumber(Date.now() + 902),
      });
      const service = buildService();

      const candidate = await service.addManualCandidate(brf.id, {
        url: 'https://en-helt-ny-brf-webbplats-del15.invalid/',
        kind: 'BRF_WEBSITE',
      });

      expect(candidate.status).toBe('PENDING');
    });

    it('en icke-BRF_WEBSITE-kandidat (t.ex. BROKER_SITE) på en katalogdomän påverkas INTE av DEL 15-logiken - endast BRF_WEBSITE särbehandlas', async () => {
      const brf = await createTestBrf({
        name: 'Brf Del15 BrokerSite',
        organisationNumber: generateValidOrgNumber(Date.now() + 903),
      });
      const service = buildService();

      const candidate = await service.addManualCandidate(brf.id, {
        url: 'https://www.northdata.com/brf-del15-broker-test',
        kind: 'BROKER_SITE',
      });

      expect(candidate.status).toBe('PENDING'); // ingen särbehandling för andra kind-värden
    });

    it('ett andra addManualCandidate-anrop mot SAMMA URL (update-grenen) rör ALDRIG en redan mänskligt satt status', async () => {
      const brf = await createTestBrf({
        name: 'Brf Del15 UpdateSkyddad',
        organisationNumber: generateValidOrgNumber(Date.now() + 904),
      });
      const service = buildService();
      const url = 'https://en-helt-ny-brf-webbplats-del15-update.invalid/';

      const first = await service.addManualCandidate(brf.id, {
        url,
        kind: 'BRF_WEBSITE',
      });
      expect(first.status).toBe('PENDING');
      await service.reject(first.id, undefined, 'mänskligt avvisad (test)');

      // Samma URL upptäcks igen (t.ex. en förnyad discovery-körning) - ska
      // ALDRIG flippa tillbaka den redan mänskligt avvisade raden till PENDING.
      const second = await service.addManualCandidate(brf.id, {
        url,
        kind: 'BRF_WEBSITE',
      });
      expect(second.status).toBe('REJECTED');
    });
  });
});
