import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NotFoundException } from '@nestjs/common';
import { NoopLantmaterietAddressLookup } from './lantmateriet-address-lookup';
import {
  buildAddressInputs,
  PhysicalAddressReadModel,
  PhysicalAddressService,
  PrismaPhysicalAddressReader,
  resolveWithReader,
} from './physical-address.service';

const DALEN: PhysicalAddressReadModel = {
  brf: {
    id: 'brf-dalen',
    correspondenceCareOf: null,
    correspondenceStreet: null,
    correspondencePostalCode: null,
    correspondencePostalCity: null,
    updatedAt: new Date('2026-09-06T11:13:22.000Z'),
    managingAgentId: null,
    municipality: null,
  },
  snapshot: {
    id: 'snap-dalen',
    correspondenceCareOf: null,
    correspondenceStreet: 'Växthusgatan 20 B',
    correspondencePostalCode: '43160',
    correspondencePostalCity: 'MÖLNDAL',
    fetchedAt: new Date('2026-09-06T11:13:38.000Z'),
  },
};

describe('BRF-117A PhysicalAddressService (read-only)', () => {
  it('bygger två kandidatinputs med provenance ur Brf + senaste Bolagsverket-snapshot', () => {
    const inputs = buildAddressInputs(DALEN);
    expect(inputs.map((i) => i.source)).toEqual(['BRF_RECORD', 'BOLAGSVERKET']);
    expect(inputs[1].sourceReference).toBe(
      'BolagsverketOrganisation snap-dalen (hämtad 2026-09-06)',
    );
    expect(inputs[0].sourceReference).toMatch(/uppdaterad 2026-09-06/);
  });
  it('Dalen: lokal/snapshot-skillnaden syns i resultatet och ändrar aldrig Brf-posten', async () => {
    const reads: string[] = [];
    const reader = {
      read(id: string) {
        reads.push(id);
        return Promise.resolve(DALEN);
      },
    };
    const r = await resolveWithReader(
      'brf-dalen',
      reader,
      new NoopLantmaterietAddressLookup(),
    );
    expect(r.status).toBe('CANDIDATE');
    expect(r.primary?.source).toBe('BOLAGSVERKET');
    expect(r.candidates[0]).toMatchObject({
      source: 'BRF_RECORD',
      shape: 'UNKNOWN',
      eligible: false,
    });
    expect(r.applied).toBe(false);
    expect(reads).toEqual(['brf-dalen']);
    // Underlaget är oförändrat efter upplösningen (ingen mutation av inläst modell).
    expect(DALEN.brf?.correspondenceStreet).toBeNull();
  });
  it('BRF-123 STEG 9: dokumentevidens läggs till EFTER BRF_RECORD/BOLAGSVERKET, deltar i samma distinct-logik', () => {
    const inputs = buildAddressInputs(DALEN, [
      {
        source: 'DOCUMENT_EVIDENCE',
        sourceReference: 'Årsredovisning 2025, dokument doc-1, sida 3',
        address: {
          careOf: null,
          street: 'Flöjtgatan 5',
          postalCode: '41234',
          postalCity: 'Göteborg',
        },
      },
    ]);
    expect(inputs.map((i) => i.source)).toEqual([
      'BRF_RECORD',
      'BOLAGSVERKET',
      'DOCUMENT_EVIDENCE',
    ]);
  });
  it('BRF-123 STEG 9: utan dokumentevidens (standard) är beteendet EXAKT som innan - bakåtkompatibelt', () => {
    const inputs = buildAddressInputs(DALEN);
    expect(inputs).toHaveLength(2);
  });
  it('BRF-123 STEG 9: dokumentevidens som är den ENDA fysiska kandidaten går igenom Lantmäteriet-uppslaget precis som en vanlig kandidat - Noop-uppslag ⇒ CANDIDATE, ALDRIG auto-VERIFIED', async () => {
    const noBrfAddress: PhysicalAddressReadModel = {
      brf: { ...DALEN.brf!, id: 'brf-evidens' },
      snapshot: null,
    };
    const reader = { read: () => Promise.resolve(noBrfAddress) };
    const r = await resolveWithReader(
      'brf-evidens',
      reader,
      new NoopLantmaterietAddressLookup(),
      undefined,
      [
        {
          source: 'DOCUMENT_EVIDENCE',
          sourceReference: 'Årsredovisning 2025, dokument doc-1, sida 3',
          address: {
            careOf: null,
            street: 'Flöjtgatan 5',
            postalCode: '41234',
            postalCity: 'Göteborg',
          },
        },
      ],
    );
    // Noop-uppslaget gör INGET Lantmäteriet-anrop (LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=false i test) -
    // resultatet blir CANDIDATE, aldrig VERIFIED, trots att kandidaten är fysiskt formad.
    expect(r.status).toBe('CANDIDATE');
    expect(r.primary?.source).toBe('DOCUMENT_EVIDENCE');
    expect(r.primary?.sourceReference).toBe(
      'Årsredovisning 2025, dokument doc-1, sida 3',
    );
  });
  it('BRF-123 STEG 9: dokumentevidens som MOTSÄGER en redan eligible BRF/Bolagsverket-adress ger CONFLICT, aldrig ett tyst val', async () => {
    const reader = { read: () => Promise.resolve(DALEN) };
    // DALEN har redan en eligible BOLAGSVERKET-kandidat (Växthusgatan 20 B).
    // En avvikande dokumentevidens ska INTE tyst ersätta den.
    const r = await resolveWithReader(
      'brf-dalen',
      reader,
      new NoopLantmaterietAddressLookup(),
      undefined,
      [
        {
          source: 'DOCUMENT_EVIDENCE',
          sourceReference: 'Årsredovisning 2025, dokument doc-2, sida 5',
          address: {
            careOf: null,
            street: 'En Helt Annan Gata 99',
            postalCode: '41234',
            postalCity: 'Göteborg',
          },
        },
      ],
    );
    expect(r.status).toBe('CONFLICT');
    expect(r.primary).toBeNull();
  });
  it('okänd BRF ⇒ 404', async () => {
    await expect(
      resolveWithReader(
        'saknas',
        {
          read() {
            return Promise.resolve({ brf: null, snapshot: null });
          },
        },
        new NoopLantmaterietAddressLookup(),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
  it('strukturellt: RESOLVER-filerna innehåller ingen skrivväg (inga Prisma-writes, ingen auto-apply)', () => {
    // BRF-117D införde en UTTRYCKLIG, avsedd skrivväg
    // (`physical-identity-persistence.service.ts`, den permanenta
    // identitetslagringen) - denna kontroll gäller därför inte längre HELA
    // katalogen, bara resolver-/uppslags-kärnan, som fortfarande ska förbli
    // ren och read-only. Se `physical-identity-persistence.service.spec.ts`
    // för motsvarande, avsiktliga skrivkontroll på den nya filen.
    const dir = __dirname;
    const sources = readdirSync(dir).filter(
      (f) =>
        f.endsWith('.ts') &&
        !f.endsWith('.spec.ts') &&
        f !== 'physical-identity-persistence.service.ts',
    );
    for (const f of sources) {
      const text = readFileSync(join(dir, f), 'utf8');
      expect({
        file: f,
        // BRF-117D STEG 3: `PhysicalAddressService` håller en in-memory
        // `Map` (`inFlight`) för single-flight-deduplicering - dess
        // `.delete(...)` (ta bort en nyckel ur Map:en) är INTE en
        // databasskrivning och ska inte räknas som en. Negativ lookbehind
        // utesluter specifikt DEN identifieraren, ingen annan.
        writes:
          /(?<!inFlight)\.(update|updateMany|create|createMany|upsert|delete|deleteMany|\$executeRaw|\$transaction)\(/.test(
            text,
          ),
      }).toEqual({ file: f, writes: false });
    }
  });

  it('BRF-117D STEG 3: två SAMTIDIGA resolve()-anrop för SAMMA BRF ger endast EN riktig upplösning (single-flight)', async () => {
    let readCalls = 0;
    let resolvedFirstRead: () => void = () => {};
    const firstReadStarted = new Promise<void>((resolve) => {
      resolvedFirstRead = resolve;
    });
    const reader = {
      async read() {
        readCalls += 1;
        resolvedFirstRead();
        // Simulerar en långsam, verklig upplösning (t.ex. ett Lantmäteriet-
        // anrop) - om dedupliceringen INTE fungerade skulle det andra,
        // samtidiga anropet hinna starta en egen, andra `read()` här.
        await new Promise((r) => setTimeout(r, 20));
        return Promise.resolve(DALEN);
      },
    };
    const service = new PhysicalAddressService(
      reader as unknown as PrismaPhysicalAddressReader,
      // BRF-122A: `undefined` är avsiktligt - `resolveWithReader()` faller
      // tillbaka till Noop-risksignalen (alltid NONE) när prisma saknas,
      // exakt det denna tests single-flight-scenario behöver.
      undefined as never,
      new NoopLantmaterietAddressLookup(),
    );

    const [a, b] = await Promise.all([
      service.resolve('brf-dalen'),
      firstReadStarted.then(() => service.resolve('brf-dalen')),
    ]);

    expect(readCalls).toBe(1);
    expect(a).toEqual(b);

    // En HELT NY förfrågan EFTER att den föregående är klar ska starta en
    // riktig, ny upplösning igen - detta är deduplicering av SAMTIDIGT
    // arbete, aldrig en resultat-cache.
    await service.resolve('brf-dalen');
    expect(readCalls).toBe(2);
  });
});
