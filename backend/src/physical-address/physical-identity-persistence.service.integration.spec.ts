import 'dotenv/config';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from './physical-identity-persistence.service';
import { PhysicalIdentity } from './physical-identity-types';
import { PhysicalIdentityService } from './physical-identity.service';
import {
  NoopLantmaterietPropertyLookup,
  PropertyChainOutcome,
} from './lantmateriet-property-lookup';

/** Stub som ersätter den riktiga live-resolvern - inget nätverksanrop görs. */
class FakeIdentityResolver {
  private next: PhysicalIdentity | (() => Promise<PhysicalIdentity>) | null =
    null;
  private error: string | null = null;
  /** BRF-123 STEG 9: fångar senaste `documentEvidence`-arg för att bevisa att `verifyAndPersist()` faktiskt trådar igenom den. */
  lastDocumentEvidence: unknown[] | undefined;

  queue(result: PhysicalIdentity) {
    this.next = result;
    this.error = null;
  }
  queueError(message: string) {
    this.error = message;
    this.next = null;
  }
  async resolve(
    brfId: string,
    documentEvidence?: unknown[],
  ): Promise<PhysicalIdentity> {
    this.lastDocumentEvidence = documentEvidence;
    if (this.error) {
      const msg = this.error;
      this.error = null;
      throw new Error(msg);
    }
    if (!this.next)
      throw new Error('FakeIdentityResolver: inget resultat köat');
    const result =
      typeof this.next === 'function' ? await this.next() : this.next;
    return { ...result, brfId };
  }
}

function verified(overrides: Partial<PhysicalIdentity> = {}): PhysicalIdentity {
  const primaryAddress = {
    street: 'Växthusgatan 20 B',
    postalCode: '43160',
    city: 'Mölndal',
    latitude: 57.66,
    longitude: 12.02,
    objectId: 'obj-dalen',
    isPrimary: true,
  };
  return {
    brfId: '',
    status: 'VERIFIED',
    primaryAddress,
    properties: [
      {
        centroid: null,
        objectId: 'prop-1',
        designation: 'Mölndal Dalén 26',
        municipality: 'Mölndal',
        geometry: null,
        arealSqm: null,
        addresses: [primaryAddress],
      },
    ],
    buildings: [
      {
        objectId: 'bldg-1',
        propertyObjectId: 'prop-1',
        centroid: { lat: 57.66, lng: 12.02 },
        geometry: null,
        isMainBuilding: null,
        constructionYear: null,
      },
    ],
    addresses: [primaryAddress],
    provenance: {
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: 'Lantmäteriet Fastighetsindelning Direkt',
      buildingSource: 'Lantmäteriet Byggnad Direkt v3',
      resolvedAt: new Date().toISOString(),
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('PhysicalIdentityPersistenceService (BRF-117D, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let fake: FakeIdentityResolver;
  let service: PhysicalIdentityPersistenceService;
  let testBrfId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fake = new FakeIdentityResolver();
    service = new PhysicalIdentityPersistenceService(
      prisma,
      fake as unknown as PhysicalIdentityService,
      new NoopLantmaterietPropertyLookup(),
    );

    const brf = await prisma.brf.create({
      data: {
        name: `BRF-117D Testfixtur ${Date.now()}`,
        organisationNumber: `BRF117D-${Date.now()}`,
      },
    });
    testBrfId = brf.id;
  }, 30000);

  afterAll(async () => {
    // BrfPhysicalAddress → BrfProperty → BrfBuilding kaskaderar bort via Brf.
    await prisma.brf.delete({ where: { id: testBrfId } });
    await prisma.$disconnect();
  });

  it('GET (getStored) innan någon kontroll gjorts ⇒ UNRESOLVED med en tydlig "aldrig kontrollerad"-anteckning, inget skapat i DB', async () => {
    const identity = await service.getStored(testBrfId);
    expect(identity.status).toBe('UNRESOLVED');
    expect(identity.notes).toContain(
      'Fysisk identitet har inte kontrollerats ännu.',
    );
    const row = await prisma.brfPhysicalAddress.findUnique({
      where: { brfId: testBrfId },
    });
    expect(row).toBeNull();
  });

  it('första verify (VERIFIED) ⇒ skapar raden, sätter first/lastVerifiedAt, persisterar fastighet+byggnad', async () => {
    fake.queue(verified());
    const identity = await service.verifyAndPersist(testBrfId);
    expect(identity.status).toBe('VERIFIED');
    expect(identity.properties).toHaveLength(1);
    expect(identity.buildings).toHaveLength(1);

    const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    expect(row.firstVerifiedAt).not.toBeNull();
    expect(row.lastVerifiedAt).not.toBeNull();
    expect(row.status).toBe('VERIFIED');
  });

  it('en andra, IDENTISK verify (samma adress) ⇒ uppdaterar lastVerifiedAt men rör ALDRIG firstVerifiedAt, och skapar INGA dubbletter (idempotent)', async () => {
    const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    await new Promise((r) => setTimeout(r, 5));

    fake.queue(verified());
    await service.verifyAndPersist(testBrfId);

    const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
      include: { properties: { include: { buildings: true } } },
    });
    expect(after.firstVerifiedAt!.toISOString()).toBe(
      before.firstVerifiedAt!.toISOString(),
    );
    expect(after.lastVerifiedAt!.getTime()).toBeGreaterThan(
      before.lastVerifiedAt!.getTime(),
    );
    expect(after.properties).toHaveLength(1);
    expect(after.properties[0].buildings).toHaveLength(1);
  });

  it('BRF-120B STEG 15: en fastighet med TVÅ riktiga belägenhetsadresser (Dalen-mönstret: 20 A + 20 B) ⇒ båda persisteras med korrekt isPrimary, läses tillbaka oförändrat', async () => {
    const primaryAddress = {
      street: 'Växthusgatan 20 B',
      postalCode: '43160',
      city: 'Mölndal',
      latitude: 57.66,
      longitude: 12.02,
      objectId: 'obj-dalen',
      isPrimary: true,
    };
    const secondaryAddress = {
      street: 'Växthusgatan 20 A',
      postalCode: '43160',
      city: 'Mölndal',
      latitude: 57.661,
      longitude: 12.021,
      objectId: 'obj-dalen-b',
      isPrimary: false,
    };
    fake.queue(
      verified({
        addresses: [primaryAddress, secondaryAddress],
        properties: [
          {
            centroid: null,
            objectId: 'prop-1',
            designation: 'Mölndal Dalén 26',
            municipality: 'Mölndal',
            geometry: null,
            arealSqm: null,
            addresses: [primaryAddress, secondaryAddress],
          },
        ],
      }),
    );
    const identity = await service.verifyAndPersist(testBrfId);
    expect(identity.addresses).toHaveLength(2);
    expect(identity.addresses.filter((a) => a.isPrimary)).toHaveLength(1);

    const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
      include: { properties: { include: { addresses: true } } },
    });
    expect(row.properties).toHaveLength(1);
    const rows = row.properties[0].addresses;
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.isPrimary)).toHaveLength(1);
    expect(rows.find((r) => r.isPrimary)?.lantmaterietObjectId).toBe(
      'obj-dalen',
    );
    expect(rows.map((r) => r.street).sort()).toEqual([
      'Växthusgatan 20 A',
      'Växthusgatan 20 B',
    ]);
  });

  it('BRF-120B STEG 15: idempotent omverifiering med SAMMA två adresser ⇒ fortfarande exakt 2 rader (ingen duplicering)', async () => {
    const primaryAddress = {
      street: 'Växthusgatan 20 B',
      postalCode: '43160',
      city: 'Mölndal',
      latitude: 57.66,
      longitude: 12.02,
      objectId: 'obj-dalen',
      isPrimary: true,
    };
    const secondaryAddress = {
      street: 'Växthusgatan 20 A',
      postalCode: '43160',
      city: 'Mölndal',
      latitude: 57.661,
      longitude: 12.021,
      objectId: 'obj-dalen-b',
      isPrimary: false,
    };
    fake.queue(
      verified({
        addresses: [primaryAddress, secondaryAddress],
        properties: [
          {
            centroid: null,
            objectId: 'prop-1',
            designation: 'Mölndal Dalén 26',
            municipality: 'Mölndal',
            geometry: null,
            arealSqm: null,
            addresses: [primaryAddress, secondaryAddress],
          },
        ],
      }),
    );
    await service.verifyAndPersist(testBrfId);
    const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
      include: { properties: { include: { addresses: true } } },
    });
    expect(row.properties).toHaveLength(1);
    expect(row.properties[0].addresses).toHaveLength(2);
  });

  it('degraderingsskydd: en efterföljande CANDIDATE-omkontroll rör ALDRIG den lagrade VERIFIED-identiteten', async () => {
    const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    const beforeIdentity = await service.getStored(testBrfId);

    fake.queue({
      brfId: '',
      status: 'CANDIDATE',
      primaryAddress: {
        street: 'Någon annan adress 1',
        postalCode: null,
        city: null,
        latitude: null,
        longitude: null,
        objectId: null,
        isPrimary: true,
      },
      properties: [],
      buildings: [],
      addresses: [],
      provenance: {
        addressSource: 'Bolagsverket',
        propertySource: null,
        buildingSource: null,
        resolvedAt: new Date().toISOString(),
      },
      notes: [],
      applied: false,
    });
    const returned = await service.verifyAndPersist(testBrfId);

    // Det som visas för konsumenten är fortfarande den skyddade, lagrade VERIFIED-identiteten.
    expect(returned.status).toBe('VERIFIED');

    const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    expect(after.status).toBe('VERIFIED');
    expect(after.lastVerifiedAt!.toISOString()).toBe(
      before.lastVerifiedAt!.toISOString(),
    );
    expect(after.lastCheckOutcome).toBe('CANDIDATE');
    // STEG 14: den lagrade primäradressen (BrfPropertyAddress) är helt
    // opåverkad av den avvisade CANDIDATE-omkontrollen.
    const afterIdentity = await service.getStored(testBrfId);
    expect(afterIdentity.primaryAddress).toEqual(beforeIdentity.primaryAddress);
  });

  it('degraderingsskydd: ett tekniskt fel (timeout) rör ALDRIG status/adress, men bokförs separat i lastCheckError', async () => {
    const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    const beforeIdentity = await service.getStored(testBrfId);
    fake.queueError('Timeout mot Lantmäteriet (15000 ms)');

    const returned = await service.verifyAndPersist(testBrfId);
    expect(returned.status).toBe('VERIFIED');

    const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    expect(after.status).toBe('VERIFIED');
    expect(after.lastCheckError).toBe('Timeout mot Lantmäteriet (15000 ms)');
    // STEG 14: ett misslyckat kontrollförsök rör ALDRIG den redan lagrade
    // primäradressen (BrfPropertyAddress).
    const afterIdentity = await service.getStored(testBrfId);
    expect(afterIdentity.primaryAddress).toEqual(beforeIdentity.primaryAddress);
    // lastCheckOutcome LÄMNAS OFÖRÄNDRAT vid ett tekniskt fel (ett fel har
    // inget giltigt PhysicalIdentityStatus-utfall) - jämför mot `before`,
    // inte mot ett hårdkodat värde, eftersom ett tidigare testfall i denna
    // sekvens redan kan ha satt det till något annat än VERIFIED.
    expect(after.lastCheckOutcome).toBe(before.lastCheckOutcome);
  });

  it('degraderingsskydd: en AVVIKANDE ny VERIFIED-adress skrivs INTE över - flaggas CONFLICT i lastCheckOutcome med en förklarande note', async () => {
    // BRF-120B: primäradressen lever i BrfPropertyAddress, inte längre i de
    // legacy-övergångsfälten på brf_physical_address (alltid null sedan
    // denna sprint) - läs "före" via samma `getStored()` konsumenten själv
    // använder, inte den råa DB-raden.
    const before = await service.getStored(testBrfId);

    fake.queue(
      verified({
        primaryAddress: {
          street: 'Helt annan gata 99',
          postalCode: '41234',
          city: 'Göteborg',
          latitude: 57.7,
          longitude: 11.9,
          objectId: 'obj-other',
          isPrimary: true,
        },
      }),
    );
    const returned = await service.verifyAndPersist(testBrfId);
    expect(returned.status).toBe('VERIFIED');
    expect(returned.primaryAddress?.street).toBe(before.primaryAddress?.street);
    expect(returned.primaryAddress?.street).not.toBe('Helt annan gata 99');

    const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    expect(after.lastCheckOutcome).toBe('CONFLICT');
    expect(after.notes.some((n) => /avvikande/i.test(n))).toBe(true);
  });

  it('samtidiga verify-anrop för SAMMA BRF ⇒ ingen krasch, slutresultatet är konsistent (en transaktion i taget)', async () => {
    fake.queue(verified());
    const [a, b] = await Promise.all([
      service.verifyAndPersist(testBrfId),
      service.verifyAndPersist(testBrfId),
    ]);
    expect(a.status).toBe('VERIFIED');
    expect(b.status).toBe('VERIFIED');
    const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId: testBrfId },
      include: { properties: true },
    });
    expect(row.properties).toHaveLength(1);
  });

  describe('fastighet↔byggnad-koppling mot Lantmäteriets VERKLIGA identifierarmodell (BRF-117D pilot, se DOKUMENTATION.md)', () => {
    // BRF-117D-pilotens verifiering mot RIKTIGA BRF:er (Dalen/Björnskidan/
    // Furan/Masthugget) visade att Byggnad Direkt taggar en byggnad med
    // REGISTERENHETENS objektidentitet, medan en fastighets EGEN
    // `PhysicalIdentityProperty.objectId` kommer från Fastighetsindelnings
    // egen per-yta-feature - två SKILDA identifierare som INTE kan antas
    // vara lika. Dessa test använder därför en EGEN, dedikerad fixtur-BRF
    // (BRF-092-principen: skriv inte in nya rader i den delade,
    // sekventiella fixturen ovan) och medvetet ICKE-matchande id:n.
    let scopedBrfId: string;

    beforeEach(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `BRF-117D Byggnadskoppling-testfixtur ${Date.now()}-${Math.random()}`,
          organisationNumber: `BRF117D-BLD-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        },
      });
      scopedBrfId = brf.id;
    });

    afterEach(async () => {
      await prisma.brf.delete({ where: { id: scopedBrfId } });
    });

    it('EN fastighet, byggnadens propertyObjectId matchar INTE fastighetens objectId (verklig Lantmäteriet-form) ⇒ byggnaden kopplas ändå dit (fallback: enda fastigheten)', async () => {
      fake.queue(
        verified({
          properties: [
            {
              centroid: null,
              objectId: 'registerenhet-1',
              designation: 'X 1',
              municipality: 'Mölndal',
              geometry: null,
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: 'byggnad-1',
              propertyObjectId: 'en-helt-annan-id-an-fastighetens',
              centroid: null,
              geometry: null,
              isMainBuilding: null,
              constructionYear: null,
            },
          ],
        }),
      );
      const identity = await service.verifyAndPersist(scopedBrfId);
      expect(identity.buildings).toHaveLength(1);

      const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
        where: { brfId: scopedBrfId },
        include: { properties: { include: { buildings: true } } },
      });
      expect(row.properties[0].buildings).toHaveLength(1);
    });

    it('FLERA fastigheter utan någon id-matchning ⇒ byggnaderna lämnas OMATCHADE (ingen gissad koppling) och en anteckning dokumenterar det', async () => {
      fake.queue(
        verified({
          properties: [
            {
              centroid: null,
              objectId: 'registerenhet-A',
              designation: 'A',
              municipality: 'Mölndal',
              geometry: null,
              arealSqm: null,
              addresses: [],
            },
            {
              centroid: null,
              objectId: 'registerenhet-B',
              designation: 'B',
              municipality: 'Mölndal',
              geometry: null,
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: 'byggnad-1',
              propertyObjectId: 'matchar-ingen-av-dem',
              centroid: null,
              geometry: null,
              isMainBuilding: null,
              constructionYear: null,
            },
          ],
        }),
      );
      const identity = await service.verifyAndPersist(scopedBrfId);
      expect(identity.buildings).toHaveLength(0);
      expect(identity.notes.some((n) => /kunde inte kopplas/i.test(n))).toBe(
        true,
      );
    });

    it('EN fastighet, byggnadens propertyObjectId matchar EXAKT ⇒ kopplas som vanligt (framtidssäkert om id:na någon gång stämmer)', async () => {
      fake.queue(
        verified({
          properties: [
            {
              centroid: null,
              objectId: 'obj-match',
              designation: 'X',
              municipality: 'Mölndal',
              geometry: null,
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: 'byggnad-1',
              propertyObjectId: 'obj-match',
              centroid: null,
              geometry: null,
              isMainBuilding: null,
              constructionYear: null,
            },
          ],
        }),
      );
      const identity = await service.verifyAndPersist(scopedBrfId);
      expect(identity.buildings).toHaveLength(1);
      expect(identity.buildings[0].objectId).toBe('byggnad-1');
    });
  });

  describe('BRF-119 STEG 4 — persisterad geometri är REDAN WGS84 och transformeras ALDRIG igen', () => {
    // BRF-117B fastslog att Fastighetsindelning ger CRS84/WGS84 direkt och
    // Byggnad Direkt ger EPSG:3006 (transformerat EN gång i den rena
    // resolvern, `physical-identity-resolver.ts`, INNAN persistensen någonsin
    // ser datan). En felaktig andra transformation av redan-WGS84-koordinater
    // gav konkret lat≈0,0005 i stället för lat≈57,66 (CLAUDE.md/BRF-117B) -
    // ett tyst, allvarligt fel som bara syns om man faktiskt läser talen.
    let scopedBrfId: string;
    const REALISTIC_WGS84_COORD: [number, number] = [12.0105, 57.6587]; // [lng, lat], Dalen nr 26-området

    beforeEach(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `BRF-119 CRS-testfixtur ${Date.now()}-${Math.random()}`,
          organisationNumber: `BRF119-CRS-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        },
      });
      scopedBrfId = brf.id;
    });
    afterEach(async () => {
      await prisma.brf.delete({ where: { id: scopedBrfId } });
    });

    it('property/building-geometri och byggnadscentroid skrivs och läses tillbaka BYTE-IDENTISKT - ingen re-transformation vid persist eller läsning', async () => {
      const geometry = {
        type: 'Polygon' as const,
        coordinates: [
          [REALISTIC_WGS84_COORD, [12.011, 57.659], [12.0105, 57.6587]],
        ],
      };
      const primaryAddress = {
        street: 'Växthusgatan 20 B',
        postalCode: '43160',
        city: 'Mölndal',
        latitude: REALISTIC_WGS84_COORD[1],
        longitude: REALISTIC_WGS84_COORD[0],
        objectId: 'addr-crs',
        isPrimary: true,
      };
      fake.queue(
        verified({
          primaryAddress,
          addresses: [primaryAddress],
          properties: [
            {
              centroid: null,
              objectId: 'prop-crs',
              designation: 'MÖLNDAL DALÉN 26',
              municipality: 'Mölndal',
              geometry,
              arealSqm: null,
              addresses: [primaryAddress],
            },
          ],
          buildings: [
            {
              objectId: 'bldg-crs',
              propertyObjectId: 'prop-crs',
              centroid: {
                lat: REALISTIC_WGS84_COORD[1],
                lng: REALISTIC_WGS84_COORD[0],
              },
              geometry,
              isMainBuilding: null,
              constructionYear: null,
            },
          ],
        }),
      );
      const written = await service.verifyAndPersist(scopedBrfId);
      expect(written.primaryAddress?.latitude).toBe(REALISTIC_WGS84_COORD[1]);
      expect(written.primaryAddress?.longitude).toBe(REALISTIC_WGS84_COORD[0]);
      expect(written.properties[0].geometry).toEqual(geometry);
      expect(written.buildings[0].geometry).toEqual(geometry);
      expect(written.buildings[0].centroid).toEqual({
        lat: REALISTIC_WGS84_COORD[1],
        lng: REALISTIC_WGS84_COORD[0],
      });

      // En separat, fristående läsning (ny getStored-anrop, precis som en
      // vanlig sidladdning) ska ge EXAKT samma tal - inte "nästan lika", inte
      // en andra gång transformerad, orimlig koordinat (t.ex. lat≈0,0005).
      const reread = await service.getStored(scopedBrfId);
      expect(reread.primaryAddress?.latitude).toBe(REALISTIC_WGS84_COORD[1]);
      expect(reread.properties[0].geometry).toEqual(geometry);
      expect(reread.buildings[0].geometry).toEqual(geometry);
      expect(reread.buildings[0].centroid?.lat).toBeGreaterThan(50); // sanity: en riktig svensk WGS84-latitud, aldrig ≈0
    });

    it('strukturellt: persistenstjänsten importerar/anropar ALDRIG CRS-transformfunktionerna - geometri lagras verbatim, transformation sker uteslutande i den rena resolvern', () => {
      const text = readFileSync(
        join(__dirname, 'physical-identity-persistence.service.ts'),
        'utf8',
      );
      expect(text).not.toMatch(
        /sweref99TmToWgs84|transformGeometryToWgs84|asWgsGeometry/,
      );
    });
  });

  describe('BRF-122A STEG 9 — post-resolution property-collision guard (egen, dedikerad fixtur - BRF-092-mönstret)', () => {
    let prismaLocal: PrismaService;
    let fakeLocal: FakeIdentityResolver;
    let serviceLocal: PhysicalIdentityPersistenceService;
    let brfAId: string;
    let brfBId: string;
    const sharedObjectId = `test-collision-${Date.now()}`;

    beforeAll(async () => {
      prismaLocal = new PrismaService();
      await prismaLocal.$connect();
      fakeLocal = new FakeIdentityResolver();
      serviceLocal = new PhysicalIdentityPersistenceService(
        prismaLocal,
        fakeLocal as unknown as PhysicalIdentityService,
        new NoopLantmaterietPropertyLookup(),
      );
      const [a, b] = await Promise.all([
        prismaLocal.brf.create({
          data: {
            name: `BRF-122A Kollision A ${Date.now()}`,
            organisationNumber: `BRF122A-A-${Date.now()}`,
          },
        }),
        prismaLocal.brf.create({
          data: {
            name: `BRF-122A Kollision B ${Date.now()}`,
            organisationNumber: `BRF122A-B-${Date.now()}`,
          },
        }),
      ]);
      brfAId = a.id;
      brfBId = b.id;
    }, 30000);

    afterAll(async () => {
      await prismaLocal.brf.deleteMany({
        where: { id: { in: [brfAId, brfBId] } },
      });
      await prismaLocal.$disconnect();
    });

    function verifiedWithObjectId(
      objectId: string,
      overrides: Partial<PhysicalIdentity> = {},
    ): PhysicalIdentity {
      return verified({
        primaryAddress: {
          street: 'Skogvaktaregatan 4 E',
          postalCode: '43166',
          city: 'Mölndal',
          latitude: 57.6,
          longitude: 12.0,
          objectId,
          isPrimary: true,
        },
        properties: [
          {
            centroid: null,
            objectId,
            designation: 'Mölndal Postmästaren 1',
            municipality: 'Mölndal',
            geometry: null,
            arealSqm: null,
            addresses: [],
          },
        ],
        buildings: [],
        addresses: [],
        ...overrides,
      });
    }

    it('BRF A verifieras FÖRST mot en fastighet ⇒ ingen tidigare claim finns, skrivs som VERIFIED som vanligt', async () => {
      fakeLocal.queue(verifiedWithObjectId(sharedObjectId));
      const result = await serviceLocal.verifyAndPersist(brfAId);
      expect(result.status).toBe('VERIFIED');
      expect(result.properties[0]?.objectId).toBe(sharedObjectId);
    });

    it('BRF B verifieras mot SAMMA fastighet (redan VERIFIED för BRF A) ⇒ blockeras till CONFLICT, ALDRIG tyst VERIFIED', async () => {
      fakeLocal.queue(verifiedWithObjectId(sharedObjectId));
      const result = await serviceLocal.verifyAndPersist(brfBId);
      expect(result.status).toBe('CONFLICT');
      expect(result.properties).toEqual([]);
      expect(result.notes.some((n) => n.includes('redan VERIFIED för'))).toBe(
        true,
      );
      // BRF A:s rad ska förbli helt opåverkad av BRF B:s kolliderande försök.
      const stillA = await serviceLocal.getStored(brfAId);
      expect(stillA.status).toBe('VERIFIED');
      expect(stillA.properties[0]?.objectId).toBe(sharedObjectId);
    });

    it('en tredje verify av BRF B mot en HELT ANNAN, ledig fastighet ⇒ fungerar normalt (kollisionsskyddet är specifikt för den delade fastigheten, inte en generell spärr)', async () => {
      const ownObjectId = `test-no-collision-${Date.now()}`;
      fakeLocal.queue(verifiedWithObjectId(ownObjectId));
      const result = await serviceLocal.verifyAndPersist(brfBId);
      expect(result.status).toBe('VERIFIED');
      expect(result.properties[0]?.objectId).toBe(ownObjectId);
    });
  });

  describe('BRF-123 STEG 9 — dokumentevidens trådas igenom verifyAndPersist() (egen, dedikerad fixtur - BRF-092-mönstret)', () => {
    let prismaLocal: PrismaService;
    let fakeLocal: FakeIdentityResolver;
    let serviceLocal: PhysicalIdentityPersistenceService;
    let brfId: string;

    beforeAll(async () => {
      prismaLocal = new PrismaService();
      await prismaLocal.$connect();
      fakeLocal = new FakeIdentityResolver();
      serviceLocal = new PhysicalIdentityPersistenceService(
        prismaLocal,
        fakeLocal as unknown as PhysicalIdentityService,
        new NoopLantmaterietPropertyLookup(),
      );
      const brf = await prismaLocal.brf.create({
        data: {
          name: `BRF-123 Dokumentevidens ${Date.now()}`,
          organisationNumber: `BRF123-DOC-${Date.now()}`,
        },
      });
      brfId = brf.id;
    }, 30000);

    afterAll(async () => {
      await prismaLocal.brf.delete({ where: { id: brfId } });
      await prismaLocal.$disconnect();
    });

    it('utan dokumentevidens ⇒ resolver.resolve() får en tom lista (samma som tidigare implicit beteende, aldrig obemärkt bytt ut mot något)', async () => {
      fakeLocal.queue(verified());
      await serviceLocal.verifyAndPersist(brfId);
      expect(fakeLocal.lastDocumentEvidence).toEqual([]);
    });

    it('med dokumentevidens ⇒ resolver.resolve() får evidensen vidarebefordrad exakt, och ett VERIFIED-resultat persisteras normalt genom OFÖRÄNDRADE guards', async () => {
      const evidence = [
        {
          source: 'DOCUMENT_EVIDENCE' as const,
          sourceReference: 'Årsredovisning 2025, dokument doc-42, sida 4',
          address: {
            careOf: null,
            street: 'Flöjtgatan 5',
            postalCode: '41234',
            postalCity: 'Göteborg',
          },
        },
      ];
      // Eget, unikt objectId - `verified()`s default ('obj-dalen') används
      // redan av filens delade `testBrfId`-fixtur och skulle annars (korrekt)
      // trigga property-collision-guarden mot en ANNAN förening.
      const ownObjectId = `test-doc-evidence-${Date.now()}`;
      fakeLocal.queue(
        verified({
          primaryAddress: {
            street: 'Flöjtgatan 5',
            postalCode: '41234',
            city: 'Göteborg',
            latitude: 57.7,
            longitude: 11.95,
            objectId: ownObjectId,
            isPrimary: true,
          },
          properties: [
            {
              centroid: null,
              objectId: ownObjectId,
              designation: 'Göteborg Flöjten 5',
              municipality: 'Göteborg',
              geometry: null,
              arealSqm: null,
              addresses: [],
            },
          ],
        }),
      );
      const result = await serviceLocal.verifyAndPersist(brfId, evidence);
      expect(fakeLocal.lastDocumentEvidence).toEqual(evidence);
      expect(result.status).toBe('VERIFIED');
      // Persisterat i DB via exakt samma väg som ett vanligt verify - ingen särbehandling.
      const stored = await serviceLocal.getStored(brfId);
      expect(stored.status).toBe('VERIFIED');
    });
  });

  it('strukturellt: den nya persistenstjänsten skriver ENDAST till brfPhysicalAddress/brfProperty/brfBuilding - aldrig till brf eller någon annan modell (STEG 9: inget annat auto-appliceras)', () => {
    const text = readFileSync(
      join(__dirname, 'physical-identity-persistence.service.ts'),
      'utf8',
    );
    const writeCalls = [
      ...text.matchAll(
        /tx\.(\w+)\.(update|updateMany|create|createMany|upsert|delete|deleteMany)\(/g,
      ),
    ].map((m) => m[1]);
    const allowed = new Set([
      'brfPhysicalAddress',
      'brfProperty',
      'brfBuilding',
    ]);
    for (const model of writeCalls) {
      expect({ model, allowed: allowed.has(model) }).toEqual({
        model,
        allowed: true,
      });
    }
    expect(writeCalls.length).toBeGreaterThan(0);
  });

  it('strukturellt: `physical-identity-persistence.ts` (den rena degraderingslogiken) innehåller ingen Prisma-/skrivkod alls', () => {
    const dir = __dirname;
    const text = readFileSync(
      join(dir, 'physical-identity-persistence.ts'),
      'utf8',
    );
    // Filens EGEN dokumentationskommentar nämner ordet "Prisma" (för att
    // förklara att den INTE har några Prisma-beroenden) - kontrollen letar
    // därför efter faktisk Prisma-ANVÄNDNING (import/klient/skrivverb),
    // inte bara förekomsten av ordet någonstans i en kommentar.
    expect(
      /from ['"].*prisma|PrismaService|tx\.|\$transaction\(|\.(update|updateMany|create|createMany|upsert|delete|deleteMany)\(/i.test(
        text,
      ),
    ).toBe(false);
    // Katalogens övriga read-only-filer listas fortfarande i physical-address.service.spec.ts.
    expect(readdirSync(dir)).toContain('physical-identity-persistence.ts');
  });
});

/** Stub som ersätter den riktiga Lantmäteriet-fastighets-/byggnadskedjan - inget nätverksanrop görs. */
class FakePropertyLookup {
  readonly enabled = true;
  private next: PropertyChainOutcome | null = null;

  queue(outcome: PropertyChainOutcome) {
    this.next = outcome;
  }
  resolveChain(): Promise<PropertyChainOutcome> {
    throw new Error(
      'FakePropertyLookup: resolveChain() ska inte anropas av BRF-125-vägen',
    );
  }
  resolveChainFromRegisterenhet(
    registerenhetId: string,
    designation: string | null,
  ): Promise<PropertyChainOutcome> {
    void registerenhetId;
    void designation;
    if (!this.next) throw new Error('FakePropertyLookup: inget resultat köat');
    return Promise.resolve(this.next);
  }
}

function resolvedChain(
  overrides: Partial<PropertyChainOutcome & { kind: 'RESOLVED' }> = {},
): PropertyChainOutcome {
  return {
    kind: 'RESOLVED',
    chain: {
      addressPoint: null,
      registerenhet: { objektidentitet: 'reg-125-1', designation: 'Dalén 26' },
      municipality: 'Mölndal',
      properties: [
        {
          objektidentitet: 'reg-125-1',
          designation: 'Dalén 26',
          municipality: 'Mölndal',
          geometry: null,
          arealSqm: null,
        },
      ],
      buildings: [],
      addresses: [],
      warnings: [],
      requests: 2,
    },
    ...overrides,
  };
}

describe('BRF-125: PhysicalIdentityPersistenceService.verifyAndPersistFromRegisterenhet()', () => {
  let prisma: PrismaService;
  let fakeResolver: FakeIdentityResolver;
  let fakePropertyLookup: FakePropertyLookup;
  let service: PhysicalIdentityPersistenceService;
  let brfId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fakeResolver = new FakeIdentityResolver();
    fakePropertyLookup = new FakePropertyLookup();
    service = new PhysicalIdentityPersistenceService(
      prisma,
      fakeResolver as unknown as PhysicalIdentityService,
      fakePropertyLookup,
    );
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-125 Testfixtur ${Date.now()}`,
        organisationNumber: `BRF125-${Date.now()}`,
      },
    });
    brfId = brf.id;
  }, 30000);

  afterAll(async () => {
    await prisma.brf.delete({ where: { id: brfId } });
    await prisma.$disconnect();
  });

  it('RESOLVED med en fastighetsyta ⇒ VERIFIED, korrekt provenance (fastighetsbeteckning), persisteras', async () => {
    fakePropertyLookup.queue(resolvedChain());
    const identity = await service.verifyAndPersistFromRegisterenhet(
      brfId,
      'reg-125-1',
      'Dalén 26',
    );
    expect(identity.status).toBe('VERIFIED');
    expect(identity.properties).toHaveLength(1);
    const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId },
    });
    expect(row.addressSource).toBe(
      'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)',
    );
    expect(row.firstVerifiedAt).not.toBeNull();
  });

  it('idempotent: en andra, identisk körning uppdaterar lastVerifiedAt men rör aldrig firstVerifiedAt, skapar inga dubbletter', async () => {
    const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId },
    });
    await new Promise((r) => setTimeout(r, 5));

    fakePropertyLookup.queue(resolvedChain());
    await service.verifyAndPersistFromRegisterenhet(
      brfId,
      'reg-125-1',
      'Dalén 26',
    );

    const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
      where: { brfId },
      include: { properties: true },
    });
    expect(after.firstVerifiedAt!.toISOString()).toBe(
      before.firstVerifiedAt!.toISOString(),
    );
    expect(after.lastVerifiedAt!.getTime()).toBeGreaterThan(
      before.lastVerifiedAt!.getTime(),
    );
    expect(after.properties).toHaveLength(1);
  });

  it('0 fastighetsytor ⇒ UNRESOLVED, ingen rad skapas som VERIFIED (tvingar aldrig fram identitet)', async () => {
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-125 Testfixtur (0 ytor) ${Date.now()}`,
        organisationNumber: `BRF125-EMPTY-${Date.now()}`,
      },
    });
    try {
      fakePropertyLookup.queue(
        resolvedChain({
          chain: {
            addressPoint: null,
            registerenhet: { objektidentitet: 'reg-125-2', designation: null },
            municipality: null,
            properties: [],
            buildings: [],
            addresses: [],
            warnings: [
              'Fastighetsindelning Direkt gav inga fastighetsytor för registerenheten.',
            ],
            requests: 1,
          },
        }),
      );
      const identity = await service.verifyAndPersistFromRegisterenhet(
        brf.id,
        'reg-125-2',
        null,
      );
      expect(identity.status).toBe('UNRESOLVED');
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('CONFLICT: samma registerenhet redan VERIFIED för en annan förening ⇒ property-collision-guarden nedgraderar även denna väg', async () => {
    const [brfA, brfB] = await Promise.all([
      prisma.brf.create({
        data: {
          name: `BRF-125 Kollision A ${Date.now()}`,
          organisationNumber: `BRF125-COL-A-${Date.now()}`,
        },
      }),
      prisma.brf.create({
        data: {
          name: `BRF-125 Kollision B ${Date.now()}`,
          organisationNumber: `BRF125-COL-B-${Date.now()}`,
        },
      }),
    ]);
    const sharedObjectId = `test-125-collision-${Date.now()}`;
    try {
      fakePropertyLookup.queue(
        resolvedChain({
          chain: {
            addressPoint: null,
            registerenhet: {
              objektidentitet: sharedObjectId,
              designation: 'Delad 1',
            },
            municipality: 'Mölndal',
            properties: [
              {
                objektidentitet: sharedObjectId,
                designation: 'Delad 1',
                municipality: 'Mölndal',
                geometry: null,
                arealSqm: null,
              },
            ],
            buildings: [],
            addresses: [],
            warnings: [],
            requests: 2,
          },
        }),
      );
      const first = await service.verifyAndPersistFromRegisterenhet(
        brfA.id,
        sharedObjectId,
        'Delad 1',
      );
      expect(first.status).toBe('VERIFIED');

      fakePropertyLookup.queue(
        resolvedChain({
          chain: {
            addressPoint: null,
            registerenhet: {
              objektidentitet: sharedObjectId,
              designation: 'Delad 1',
            },
            municipality: 'Mölndal',
            properties: [
              {
                objektidentitet: sharedObjectId,
                designation: 'Delad 1',
                municipality: 'Mölndal',
                geometry: null,
                arealSqm: null,
              },
            ],
            buildings: [],
            addresses: [],
            warnings: [],
            requests: 2,
          },
        }),
      );
      const second = await service.verifyAndPersistFromRegisterenhet(
        brfB.id,
        sharedObjectId,
        'Delad 1',
      );
      expect(second.status).toBe('CONFLICT');
    } finally {
      await prisma.brf.delete({ where: { id: brfA.id } });
      await prisma.brf.delete({ where: { id: brfB.id } });
    }
  });
});

describe('BRF-127: PhysicalIdentityPersistenceService.addPropertyFromRegisterenhet() (additiv multi-property-skrivning)', () => {
  let prisma: PrismaService;
  let fakeResolver: FakeIdentityResolver;
  let fakePropertyLookup: FakePropertyLookup;
  let service: PhysicalIdentityPersistenceService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fakeResolver = new FakeIdentityResolver();
    fakePropertyLookup = new FakePropertyLookup();
    service = new PhysicalIdentityPersistenceService(
      prisma,
      fakeResolver as unknown as PhysicalIdentityService,
      fakePropertyLookup,
    );
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('kräver en redan VERIFIED BRF - kastar för en BRF utan någon fysisk identitet alls', async () => {
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-127 Additiv utan identitet ${Date.now()}`,
        organisationNumber: `BRF127-NOID-${Date.now()}`,
      },
    });
    try {
      await expect(
        service.addPropertyFromRegisterenhet(brf.id, 'reg-x', 'X 1'),
      ).rejects.toThrow(/kräver en redan VERIFIED BRF/);
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('kastar för en BRF med status CONFLICT (aldrig ett sätt att kringgå CONFLICT-spärren via den additiva vägen)', async () => {
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-127 Additiv mot CONFLICT ${Date.now()}`,
        organisationNumber: `BRF127-CONF-${Date.now()}`,
      },
    });
    try {
      await prisma.brfPhysicalAddress.create({
        data: {
          brfId: brf.id,
          status: 'CONFLICT',
          addressSource: 'Test',
          lastCheckOutcome: 'CONFLICT',
        },
      });
      await expect(
        service.addPropertyFromRegisterenhet(brf.id, 'reg-x', 'X 1'),
      ).rejects.toThrow(/kräver en redan VERIFIED BRF/);
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  describe('multi-property: en BRF med TVÅ genuint distinkta fastigheter', () => {
    let mpBrfId: string;
    const firstObjectId = `test-127-mp-first-${Date.now()}`;
    const secondObjectId = `test-127-mp-second-${Date.now()}`;

    beforeAll(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `BRF-127 Multi-property ${Date.now()}`,
          organisationNumber: `BRF127-MP-${Date.now()}`,
        },
      });
      mpBrfId = brf.id;
      // Steg 1: förstagångsverifiering (oförändrad väg) - skapar identiteten
      // med EN fastighet.
      fakePropertyLookup.queue(
        resolvedChain({
          chain: {
            addressPoint: null,
            registerenhet: {
              objektidentitet: firstObjectId,
              designation: 'Dalén 40',
            },
            municipality: 'Mölndal',
            properties: [
              {
                objektidentitet: firstObjectId,
                designation: 'Dalén 40',
                municipality: 'Mölndal',
                geometry: null,
                arealSqm: null,
              },
            ],
            buildings: [],
            addresses: [],
            warnings: [],
            requests: 2,
          },
        }),
      );
      const first = await service.verifyAndPersistFromRegisterenhet(
        mpBrfId,
        firstObjectId,
        'Dalén 40',
      );
      expect(first.status).toBe('VERIFIED');
      expect(first.properties).toHaveLength(1);
    }, 30000);

    afterAll(async () => {
      await prisma.brf.delete({ where: { id: mpBrfId } });
    });

    it('addPropertyFromRegisterenhet() med en NY, distinkt fastighet ⇒ tillagd ADDITIVT, den FÖRSTA fastigheten rörs inte', async () => {
      fakePropertyLookup.queue(
        resolvedChain({
          chain: {
            addressPoint: null,
            registerenhet: {
              objektidentitet: secondObjectId,
              designation: 'Dalén 41',
            },
            municipality: 'Mölndal',
            properties: [
              {
                objektidentitet: secondObjectId,
                designation: 'Dalén 41',
                municipality: 'Mölndal',
                geometry: null,
                arealSqm: null,
              },
            ],
            buildings: [],
            addresses: [],
            warnings: [],
            requests: 2,
          },
        }),
      );
      const result = await service.addPropertyFromRegisterenhet(
        mpBrfId,
        secondObjectId,
        'Dalén 41',
      );
      expect(result.added).toBe(true);
      expect(result.rejectionReason).toBeNull();
      expect(result.identity.status).toBe('VERIFIED');
      expect(result.identity.properties).toHaveLength(2);
      const objectIds = result.identity.properties
        .map((p) => p.objectId)
        .sort();
      expect(objectIds).toEqual([firstObjectId, secondObjectId].sort());

      const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
        where: { brfId: mpBrfId },
        include: { properties: true },
      });
      expect(row.properties).toHaveLength(2);
      expect(row.status).toBe('VERIFIED');
    });

    it('idempotent omkörning av SAMMA additiva fastighet ⇒ ALREADY_PRESENT, ingen dubblettrad', async () => {
      fakePropertyLookup.queue(
        resolvedChain({
          chain: {
            addressPoint: null,
            registerenhet: {
              objektidentitet: secondObjectId,
              designation: 'Dalén 41',
            },
            municipality: 'Mölndal',
            properties: [
              {
                objektidentitet: secondObjectId,
                designation: 'Dalén 41',
                municipality: 'Mölndal',
                geometry: null,
                arealSqm: null,
              },
            ],
            buildings: [],
            addresses: [],
            warnings: [],
            requests: 2,
          },
        }),
      );
      const result = await service.addPropertyFromRegisterenhet(
        mpBrfId,
        secondObjectId,
        'Dalén 41',
      );
      expect(result.added).toBe(false);
      expect(result.rejectionReason).toBe('ALREADY_PRESENT');

      const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
        where: { brfId: mpBrfId },
        include: { properties: true },
      });
      expect(row.properties).toHaveLength(2); // fortfarande bara 2, ingen dubblett
    });

    it('en TREDJE fastighet som redan är VERIFIED för en ANNAN BRF ⇒ COLLISION, avvisas UTAN att degradera denna BRF:s befintliga 2 fastigheter (permanent regel: VERIFIED skyddas mot degradering)', async () => {
      const otherBrf = await prisma.brf.create({
        data: {
          name: `BRF-127 Kollisionsmotpart ${Date.now()}`,
          organisationNumber: `BRF127-MP-OTHER-${Date.now()}`,
        },
      });
      const otherObjectId = `test-127-mp-other-${Date.now()}`;
      try {
        fakePropertyLookup.queue(
          resolvedChain({
            chain: {
              addressPoint: null,
              registerenhet: {
                objektidentitet: otherObjectId,
                designation: 'Annan 1',
              },
              municipality: 'Mölndal',
              properties: [
                {
                  objektidentitet: otherObjectId,
                  designation: 'Annan 1',
                  municipality: 'Mölndal',
                  geometry: null,
                  arealSqm: null,
                },
              ],
              buildings: [],
              addresses: [],
              warnings: [],
              requests: 2,
            },
          }),
        );
        const otherVerified = await service.verifyAndPersistFromRegisterenhet(
          otherBrf.id,
          otherObjectId,
          'Annan 1',
        );
        expect(otherVerified.status).toBe('VERIFIED');

        fakePropertyLookup.queue(
          resolvedChain({
            chain: {
              addressPoint: null,
              registerenhet: {
                objektidentitet: otherObjectId,
                designation: 'Annan 1',
              },
              municipality: 'Mölndal',
              properties: [
                {
                  objektidentitet: otherObjectId,
                  designation: 'Annan 1',
                  municipality: 'Mölndal',
                  geometry: null,
                  arealSqm: null,
                },
              ],
              buildings: [],
              addresses: [],
              warnings: [],
              requests: 2,
            },
          }),
        );
        const result = await service.addPropertyFromRegisterenhet(
          mpBrfId,
          otherObjectId,
          'Annan 1',
        );
        expect(result.added).toBe(false);
        expect(result.rejectionReason).toBe('COLLISION');
        // Den befintliga identiteten (2 fastigheter, status VERIFIED) är
        // HELT OPÅVERKAD av det avvisade tredje tillägget.
        expect(result.identity.status).toBe('VERIFIED');
        expect(result.identity.properties).toHaveLength(2);

        const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId: mpBrfId },
          include: { properties: true },
        });
        expect(row.status).toBe('VERIFIED');
        expect(row.properties).toHaveLength(2);
      } finally {
        await prisma.brf.delete({ where: { id: otherBrf.id } });
      }
    });

    it('0 fastighetsytor för den nya registerenheten ⇒ NO_FRESH_MATCH, befintliga fastigheter opåverkade', async () => {
      fakePropertyLookup.queue(
        resolvedChain({
          chain: {
            addressPoint: null,
            registerenhet: {
              objektidentitet: 'reg-127-empty',
              designation: null,
            },
            municipality: null,
            properties: [],
            buildings: [],
            addresses: [],
            warnings: ['Fastighetsindelning Direkt gav inga fastighetsytor.'],
            requests: 1,
          },
        }),
      );
      const result = await service.addPropertyFromRegisterenhet(
        mpBrfId,
        'reg-127-empty',
        null,
      );
      expect(result.added).toBe(false);
      expect(result.rejectionReason).toBe('NO_FRESH_MATCH');

      const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
        where: { brfId: mpBrfId },
        include: { properties: true },
      });
      expect(row.properties).toHaveLength(2);
      expect(row.status).toBe('VERIFIED');
    });
  });
});

describe('BRF-130: fastighets-/byggnadsattribut (centroid, huvudbyggnad, byggår) persisteras och läses tillbaka oförändrat', () => {
  let prisma: PrismaService;
  let fake: FakeIdentityResolver;
  let service: PhysicalIdentityPersistenceService;
  let brfId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fake = new FakeIdentityResolver();
    service = new PhysicalIdentityPersistenceService(
      prisma,
      fake as unknown as PhysicalIdentityService,
      new NoopLantmaterietPropertyLookup(),
    );
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-130 Testfixtur ${Date.now()}`,
        organisationNumber: `BRF130-${Date.now()}`,
      },
    });
    brfId = brf.id;
  }, 30000);

  afterAll(async () => {
    await prisma.brf.delete({ where: { id: brfId } });
    await prisma.$disconnect();
  });

  it('en fastighetscentroid och en byggnads huvudbyggnad/byggår skrivs till DB och kommer tillbaka identiskt via getStored()', async () => {
    const primaryAddress = {
      street: 'Testgatan 1',
      postalCode: '12345',
      city: 'Mölndal',
      latitude: 57.66,
      longitude: 12.02,
      objectId: 'obj-130',
      isPrimary: true,
    };
    fake.queue(
      verified({
        primaryAddress,
        addresses: [primaryAddress],
        properties: [
          {
            centroid: { lat: 57.6605, lng: 12.0205 },
            objectId: 'prop-130',
            designation: 'Mölndal Test 1:1',
            municipality: 'Mölndal',
            geometry: null,
            arealSqm: null,
            addresses: [primaryAddress],
          },
        ],
        buildings: [
          {
            objectId: 'bldg-130',
            propertyObjectId: 'prop-130',
            centroid: { lat: 57.6606, lng: 12.0206 },
            geometry: null,
            isMainBuilding: true,
            constructionYear: 1955,
          },
        ],
      }),
    );

    await service.verifyAndPersist(brfId);
    const identity = await service.getStored(brfId);

    expect(identity.properties[0].centroid).toEqual({
      lat: 57.6605,
      lng: 12.0205,
    });
    expect(identity.buildings[0]).toMatchObject({
      isMainBuilding: true,
      constructionYear: 1955,
    });

    // Round-trip mot den faktiska DB-raden, inte bara den härledda identiteten.
    const row = await prisma.brfProperty.findFirstOrThrow({
      where: { physicalAddress: { brfId } },
      include: { buildings: true },
    });
    expect(row.centroidLat).toBeCloseTo(57.6605, 6);
    expect(row.centroidLng).toBeCloseTo(12.0205, 6);
    expect(row.buildings[0].isMainBuilding).toBe(true);
    expect(row.buildings[0].constructionYear).toBe(1955);
  });

  it('okänt huvudbyggnad/byggår (null) persisteras som null, aldrig som false/0', async () => {
    fake.queue(
      verified({
        properties: [
          {
            centroid: null,
            objectId: 'prop-130-b',
            designation: 'Mölndal Test 1:2',
            municipality: 'Mölndal',
            geometry: null,
            arealSqm: null,
            addresses: [],
          },
        ],
        buildings: [
          {
            objectId: 'bldg-130-b',
            propertyObjectId: 'prop-130-b',
            centroid: null,
            geometry: null,
            isMainBuilding: null,
            constructionYear: null,
          },
        ],
      }),
    );

    const brf2 = await prisma.brf.create({
      data: {
        name: `BRF-130 Testfixtur okänt ${Date.now()}`,
        organisationNumber: `BRF130-UNK-${Date.now()}`,
      },
    });
    try {
      await service.verifyAndPersist(brf2.id);
      const identity = await service.getStored(brf2.id);
      expect(identity.properties[0].centroid).toBeNull();
      expect(identity.buildings[0].isMainBuilding).toBeNull();
      expect(identity.buildings[0].constructionYear).toBeNull();
    } finally {
      await prisma.brf.delete({ where: { id: brf2.id } });
    }
  });
});
