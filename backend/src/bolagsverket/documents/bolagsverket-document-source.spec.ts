import * as fs from 'node:fs';
import * as path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import {
  deriveFiscalYearFromPeriodEnd,
  isSafeDocumentId,
  parseDokumentlistaSvar,
  partitionByActiveYears,
} from './bolagsverket-document-list.contract';
import { BolagsverketDocumentSourceService } from './bolagsverket-document-source.service';
import {
  hasPdfMagic,
  hasZipMagic,
  listZipEntries,
  readZipEntry,
} from './bolagsverket-zip';
import { AnnualReportSourcePlan } from '../../deep-check/annual-report-source-strategy';

/**
 * BRF-110 - kontrakt, år, anropsräkning och källkedja för Bolagsverkets
 * dokumentoperationer. Bokstäverna följer sprintuppdragets testlista.
 */

// ---------------------------------------------------------------------------
// Fixturer - EXAKT kontraktets fältnamn (DokumentlistaSvar_dokument_inner).
// ---------------------------------------------------------------------------
const DOC_2025 = {
  dokumentId: 'a1b2c3d4-2025',
  filformat: 'ZIP',
  rapporteringsperiodTom: '2025-12-31',
  registreringstidpunkt: '2026-05-12',
};
const DOC_2024 = {
  dokumentId: 'a1b2c3d4-2024',
  filformat: 'ZIP',
  rapporteringsperiodTom: '2024-12-31',
  registreringstidpunkt: '2025-06-02',
};
const DOC_2022 = {
  dokumentId: 'a1b2c3d4-2022',
  filformat: 'ZIP',
  rapporteringsperiodTom: '2022-12-31',
  registreringstidpunkt: '2023-06-30',
};

/** Bygger ett riktigt, minimalt zip-arkiv (stored + deflate) i minnet. */
function buildZip(entries: { name: string; data: Buffer; deflate: boolean }[]) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const payload = e.deflate ? deflateRawSync(e.data) : e.data;
    const method = e.deflate ? 8 : 0;
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    locals.push(local, payload);
    centrals.push(central);
    offset += local.length + payload.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF', 'latin1');

function service(opts: {
  enabled?: boolean;
  list?: () => Promise<unknown>;
  fetch?: () => Promise<{
    bytes: Buffer;
    contentType: string | null;
    status: number;
  }>;
  noClient?: boolean;
}) {
  const client = opts.noClient
    ? null
    : {
        listAnnualReportDocumentsRaw: jest.fn(
          opts.list ?? (() => Promise.resolve({ dokument: [] })),
        ),
        fetchAnnualReportDocument: jest.fn(
          opts.fetch ??
            (() =>
              Promise.resolve({
                bytes: buildZip([
                  { name: 'ar.pdf', data: PDF_BYTES, deflate: true },
                ]),
                contentType: 'application/zip',
                status: 200,
              })),
        ),
      };
  const config = { documentDiscoveryEnabled: opts.enabled ?? true } as never;
  return {
    svc: new BolagsverketDocumentSourceService(client, config),
    client,
  };
}

// ---------------------------------------------------------------------------
// Kontraktet är låst mot råfilen - inte mot vårt minne av den.
// ---------------------------------------------------------------------------
describe('Kontraktsfilen (officiell OpenAPI-export) stämmer med tolkningen', () => {
  const spec = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        '../contracts/vardefulla-datamangder-v1.openapi.json',
      ),
      'utf8',
    ),
  ) as {
    info: { title: string; version: string };
    servers: { url: string }[];
    paths: Record<
      string,
      Record<
        string,
        { responses: Record<string, { content?: Record<string, unknown> }> }
      >
    >;
    components: {
      schemas: Record<
        string,
        {
          properties?: Record<string, { type?: string; format?: string }>;
          required?: string[];
        }
      >;
    };
  };

  it('är VärdefullaDatamängder v1 med vår produktions-bas-URL', () => {
    expect(spec.info.version).toBe('v1');
    expect(spec.servers[0].url).toBe(
      'https://gw.api.bolagsverket.se/vardefulla-datamangder/v1',
    );
  });

  it('har exakt de två dokumentoperationerna vi använder', () => {
    expect(spec.paths['/dokumentlista'].post).toBeDefined();
    expect(spec.paths['/dokument/{dokumentId}'].get).toBeDefined();
    expect(
      Object.keys(
        spec.paths['/dokument/{dokumentId}'].get.responses['200'].content ?? {},
      ),
    ).toEqual(['application/zip']);
  });

  it('dokumentposten har exakt de fyra fält tolkningen bygger på', () => {
    const inner = spec.components.schemas['DokumentlistaSvar_dokument_inner'];
    expect(Object.keys(inner.properties ?? {}).sort()).toEqual([
      'dokumentId',
      'filformat',
      'rapporteringsperiodTom',
      'registreringstidpunkt',
    ]);
    expect(inner.properties?.rapporteringsperiodTom.format).toBe('date');
    // Vad som INTE finns - rapporteras, gissas aldrig fram.
    expect(inner.properties).not.toHaveProperty('dokumenttyp');
    expect(inner.properties).not.toHaveProperty('rapporteringsperiodFrom');
    expect(inner.properties).not.toHaveProperty('titel');
  });

  it('begäran kräver identitetsbeteckning', () => {
    expect(spec.components.schemas['DokumentlistaBegaran'].required).toEqual([
      'identitetsbeteckning',
    ]);
  });
});

// ---------------------------------------------------------------------------
// §32 A-J - kontraktstolkning
// ---------------------------------------------------------------------------
describe('§32 Kontraktstolkning', () => {
  it('A. tolkar en dokumentlista', () => {
    const r = parseDokumentlistaSvar({ dokument: [DOC_2025] });
    expect(r.ok && r.documents).toEqual([
      expect.objectContaining({
        dokumentId: 'a1b2c3d4-2025',
        fiscalYear: 2025,
        registrationYear: 2026,
        fiscalYearBasis: 'BOLAGSVERKET_REPORTING_PERIOD_END',
      }),
    ]);
  });

  it('B. tom lista är ok:true med noll dokument - inte ett fel', () => {
    const r = parseDokumentlistaSvar({ dokument: [] });
    expect(r).toEqual({ ok: true, documents: [], skipped: 0 });
  });

  it('C/D. flera dokument över flera år, nyast först', () => {
    const r = parseDokumentlistaSvar({
      dokument: [DOC_2022, DOC_2025, DOC_2024],
    });
    expect(r.ok && r.documents.map((d) => d.fiscalYear)).toEqual([
      2025, 2024, 2022,
    ]);
  });

  it('E. okänt filformat behålls som text - klassificeras inte om', () => {
    const r = parseDokumentlistaSvar({
      dokument: [{ ...DOC_2025, filformat: 'XHTML' }],
    });
    expect(r.ok && r.documents[0].fileFormat).toBe('XHTML');
  });

  it('F. saknad valfri metadata (registreringstidpunkt) fäller inte posten', () => {
    const { registreringstidpunkt: _omit, ...noReg } = DOC_2025;
    void _omit;
    const r = parseDokumentlistaSvar({ dokument: [noReg] });
    expect(r.ok && r.documents[0].registeredAt).toBe('');
    expect(r.ok && r.documents[0].registrationYear).toBe(2025);
  });

  it('F2. en post utan dokumentId eller utan period hoppas över och RÄKNAS', () => {
    const r = parseDokumentlistaSvar({
      dokument: [
        DOC_2025,
        { filformat: 'ZIP' },
        { dokumentId: 'x', rapporteringsperiodTom: 'inte-ett-datum' },
      ],
    });
    expect(r.ok && r.documents).toHaveLength(1);
    expect(r.ok && r.skipped).toBe(2);
  });

  it('G. ett svar som inte följer kontraktet är ERROR, aldrig "inga dokument"', () => {
    const a = parseDokumentlistaSvar('sträng');
    expect(a.ok).toBe(false);
    expect(!a.ok && typeof a.reason === 'string').toBe(true);
    const b = parseDokumentlistaSvar({ dokument: 'inte-en-array' });
    expect(!b.ok && b.reason).toContain('array');
    expect(parseDokumentlistaSvar(null).ok).toBe(false);
  });

  it('H. UNAUTHORIZED (403 efter skickat anrop) räknas som 1 anrop', async () => {
    const { svc } = service({
      list: () =>
        Promise.reject(new BolagsverketApiError('AUTH_FAILED', 'nekad', 403)),
    });
    const r = await svc.listAnnualReports('7164085370');
    expect(r.status).toBe('UNAUTHORIZED');
    expect(r.actualRequests).toBe(1);
    expect(r.httpStatus).toBe(403);
  });

  it('H2. AUTH_FAILED utan httpStatus (token-steget) räknas som 0 dataanrop', async () => {
    const { svc } = service({
      list: () =>
        Promise.reject(new BolagsverketApiError('AUTH_FAILED', 'token')),
    });
    const r = await svc.listAnnualReports('7164085370');
    expect(r.status).toBe('UNAUTHORIZED');
    expect(r.actualRequests).toBe(0);
  });

  it('I. timeout är ERROR och räknas som 1 anrop (det skickades)', async () => {
    const { svc } = service({
      list: () =>
        Promise.reject(new BolagsverketApiError('TIMEOUT', 'tidsgräns')),
    });
    const r = await svc.listAnnualReports('7164085370');
    expect(r.status).toBe('ERROR');
    expect(r.actualRequests).toBe(1);
  });

  it('J. serverfel är ERROR, 1 anrop', async () => {
    const { svc } = service({
      list: () =>
        Promise.reject(new BolagsverketApiError('SERVER_ERROR', '500', 500)),
    });
    const r = await svc.listAnnualReports('7164085370');
    expect(r.status).toBe('ERROR');
    expect(r.actualRequests).toBe(1);
    expect(r.httpStatus).toBe(500);
  });

  it('J2. ett 200-svar som bryter mot schemat är ERROR, inte NOT_FOUND', async () => {
    const { svc } = service({
      list: () => Promise.resolve({ dokument: 'trasigt' }),
    });
    const r = await svc.listAnnualReports('7164085370');
    expect(r.status).toBe('ERROR');
    expect(r.note).toContain('kontraktet');
  });
});

// ---------------------------------------------------------------------------
// §33 K-O - räkenskapsår
// ---------------------------------------------------------------------------
describe('§33 Räkenskapsår', () => {
  const ACTIVE = [2025, 2024, 2023];

  it('K. AR 2025 fyller 2025', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    plan.acceptDocument({
      fiscalYear: 2025,
      source: 'BOLAGSVERKET',
      verified: true,
    });
    expect(plan.isSatisfied(2025)).toBe(true);
  });

  it('L. AR 2024 fyller 2024 - aldrig 2025', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    plan.acceptDocument({
      fiscalYear: 2024,
      source: 'BOLAGSVERKET',
      verified: true,
    });
    expect(plan.isSatisfied(2024)).toBe(true);
    expect(plan.isSatisfied(2025)).toBe(false);
  });

  it('M. en listning UTAN sökår fyller flera år ur samma svar', () => {
    const r = parseDokumentlistaSvar({ dokument: [DOC_2025, DOC_2024] });
    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    for (const d of r.ok ? r.documents : []) {
      plan.acceptDocument({
        fiscalYear: d.fiscalYear,
        source: 'BOLAGSVERKET',
        verified: true,
      });
    }
    expect(plan.pendingYears()).toEqual([2023]);
  });

  it('N. registrerad 2026 + period t.o.m. 2025-12-31 -> räkenskapsår 2025', () => {
    const r = parseDokumentlistaSvar({ dokument: [DOC_2025] });
    expect(r.ok && r.documents[0].fiscalYear).toBe(2025);
    expect(r.ok && r.documents[0].registrationYear).toBe(2026);
  });

  it('N2. brutet räkenskapsår benämns efter periodens slut', () => {
    expect(deriveFiscalYearFromPeriodEnd('2025-06-30')).toBe(2025);
    expect(deriveFiscalYearFromPeriodEnd('2024-08-31')).toBe(2024);
    expect(deriveFiscalYearFromPeriodEnd('20251231')).toBeNull();
    expect(deriveFiscalYearFromPeriodEnd('2025-13-01')).toBeNull();
  });

  it('O. äldre 2022 tas emot (BRF-097) men blir inte aktivt sökmål', () => {
    const r = parseDokumentlistaSvar({ dokument: [DOC_2022, DOC_2025] });
    const parts = partitionByActiveYears(r.ok ? r.documents : [], ACTIVE);
    expect(parts.active.map((d) => d.fiscalYear)).toEqual([2025]);
    expect(parts.historical.map((d) => d.fiscalYear)).toEqual([2022]);

    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    expect(
      plan.acceptDocument({
        fiscalYear: 2022,
        source: 'BOLAGSVERKET',
        verified: true,
      }),
    ).toBe('HISTORICAL');
    expect(plan.allYears().map((y) => y.fiscalYear)).toEqual(ACTIVE);
  });
});

// ---------------------------------------------------------------------------
// §34 P-T - anropsräkning
// ---------------------------------------------------------------------------
describe('§34 Anropsräkning', () => {
  it('P. en listning som täcker tre år = 1 anrop', async () => {
    const { svc, client } = service({
      list: () => Promise.resolve({ dokument: [DOC_2025, DOC_2024, DOC_2022] }),
    });
    const r = await svc.listAnnualReports('7164085370');
    expect(r.status).toBe('FOUND');
    expect(r.documents).toHaveLength(3);
    expect(r.actualRequests).toBe(1);
    expect(client?.listAnnualReportDocumentsRaw).toHaveBeenCalledTimes(1);
  });

  it('Q. en listning + en hämtning = 2 anrop', async () => {
    const { svc } = service({
      list: () => Promise.resolve({ dokument: [DOC_2025] }),
    });
    const l = await svc.listAnnualReports('7164085370');
    const f = await svc.fetchAnnualReport(l.documents[0].dokumentId);
    expect(f.status).toBe('FOUND');
    expect(l.actualRequests + f.actualRequests).toBe(2);
  });

  it('S. NOT_CONFIGURED = 0 anrop och klienten rörs aldrig', async () => {
    const { svc, client } = service({ enabled: false });
    const r = await svc.listAnnualReports('7164085370');
    expect(r.status).toBe('NOT_CONFIGURED');
    expect(r.actualRequests).toBe(0);
    expect(client?.listAnnualReportDocumentsRaw).not.toHaveBeenCalled();

    const { svc: noClient } = service({ noClient: true });
    expect(
      (await noClient.listAnnualReports('7164085370')).actualRequests,
    ).toBe(0);
  });

  it('S2. en scoped override slår på lokalt utan att flaggan är på', async () => {
    const { svc, client } = service({
      enabled: false,
      list: () => Promise.resolve({ dokument: [] }),
    });
    const r = await svc.listAnnualReports('7164085370', { enabled: true });
    expect(r.status).toBe('NOT_FOUND');
    expect(client?.listAnnualReportDocumentsRaw).toHaveBeenCalledTimes(1);
  });

  it('T. ett skickat anrop som misslyckas = 1', async () => {
    const { svc } = service({
      list: () =>
        Promise.reject(new BolagsverketApiError('NETWORK_ERROR', 'nät')),
    });
    expect((await svc.listAnnualReports('7164085370')).actualRequests).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// §35-36 - källkedjan
// ---------------------------------------------------------------------------
describe('§35 Källkedjan', () => {
  const ACTIVE = [2025, 2024, 2023];

  it('U. Bolagsverket hittar 2025/2024 -> de hoppas över av alla senare källor, 2023 fortsätter', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    for (const y of [2025, 2024]) {
      plan.acceptDocument({
        fiscalYear: y,
        source: 'BOLAGSVERKET',
        verified: true,
      });
    }
    for (const src of [
      'WEBSITE',
      'BROKER',
      'MANAGER',
      'SVENSKBRF',
      'BRAVE',
    ] as const) {
      plan.recordSkippedSatisfied(src);
    }
    expect(plan.pendingYears()).toEqual([2023]);
    for (const y of [2025, 2024]) {
      const yp = plan.allYears().find((p) => p.fiscalYear === y);
      expect(yp?.satisfiedBy).toBe('BOLAGSVERKET');
      expect(
        yp?.attempts
          .filter((a) => a.status === 'SKIPPED_SATISFIED')
          .map((a) => a.source),
      ).toEqual(['WEBSITE', 'BROKER', 'MANAGER', 'SVENSKBRF', 'BRAVE']);
    }
  });

  it('V. Bolagsverket ger inga målårsdokument -> alla år fortsätter till WEBSITE', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    plan.pendingYears().forEach((fiscalYear, i) =>
      plan.recordAttempt({
        source: 'BOLAGSVERKET',
        fiscalYear,
        status: 'NOT_FOUND',
        requests: i === 0 ? 1 : 0,
      }),
    );
    expect(plan.pendingYears()).toEqual(ACTIVE);
    expect(plan.totalRequests()).toBe(1);
  });

  it('W. UNAUTHORIZED: korrekt status, ingen SUCCESS, kedjan FÅR fortsätta (explicit policy)', () => {
    // Policy: behörighetsnekande hos EN källa stoppar inte de andra - en
    // BRF-webbplats eller SvenskBRF påverkas inte av vår Bolagsverket-
    // prenumeration. Källan syns som ERROR med UNAUTHORIZED-not, 1 anrop.
    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    plan.pendingYears().forEach((fiscalYear, i) =>
      plan.recordAttempt({
        source: 'BOLAGSVERKET',
        fiscalYear,
        status: 'ERROR',
        requests: i === 0 ? 1 : 0,
        note: 'UNAUTHORIZED: HTTP 403',
      }),
    );
    expect(plan.pendingYears()).toEqual(ACTIVE);
    expect(
      plan
        .allYears()
        .every((y) => !y.attempts.some((a) => a.status === 'FOUND')),
    ).toBe(true);
    expect(plan.totalRequests()).toBe(1);
  });
});

describe('§36 Dalen-semantiken', () => {
  it('en verklig årsredovisning utanför Bolagsverket ger NOT_FOUND - aldrig "finns inte"', async () => {
    // Fixtur: föreningen HAR AR 2025 (på en mäklarsida), men Dokumentlista
    // saknar den.
    const { svc } = service({ list: () => Promise.resolve({ dokument: [] }) });
    const r = await svc.listAnnualReports('7696211437');

    expect(r.status).toBe('NOT_FOUND');
    expect(r.notFoundSemantics).toBe('NOT_FOUND_AT_SOURCE');
    expect(r.note).not.toMatch(/finns inte|does not exist|saknas helt/i);
    expect(r.note).toContain('säger inget om');

    // Kedjan fortsätter - 2025 är fortfarande ett öppet mål.
    const plan = new AnnualReportSourcePlan([2025, 2024, 2023], []);
    plan.recordAttempt({
      source: 'BOLAGSVERKET',
      fiscalYear: 2025,
      status: 'NOT_FOUND',
      requests: 1,
    });
    expect(plan.pendingYears()).toContain(2025);
  });
});

// ---------------------------------------------------------------------------
// §37-38 - dokumentintegritet och dokument-id
// ---------------------------------------------------------------------------
describe('§37 Dokumentintegritet', () => {
  it('verifierar zip-signatur, packar upp PDF och kontrollerar PDF-signatur', async () => {
    const { svc } = service({});
    const f = await svc.fetchAnnualReport('a1b2c3d4-2025');
    expect(f.status).toBe('FOUND');
    expect(f.zipMagicOk).toBe(true);
    expect(f.entries.map((e) => e.name)).toEqual(['ar.pdf']);
    expect(f.pdf?.pdfMagicOk).toBe(true);
    expect(f.pdf?.bytes.equals(PDF_BYTES)).toBe(true);
  });

  it('litar inte på content-type: en fil utan zip-signatur avvisas', async () => {
    const { svc } = service({
      fetch: () =>
        Promise.resolve({
          bytes: Buffer.from('<html>fel</html>'),
          contentType: 'application/zip',
          status: 200,
        }),
    });
    const f = await svc.fetchAnnualReport('a1b2c3d4-2025');
    expect(f.status).toBe('ERROR');
    expect(f.note).toContain('zip-signatur');
    expect(f.actualRequests).toBe(1);
  });

  it('tom kropp avvisas', async () => {
    const { svc } = service({
      fetch: () =>
        Promise.resolve({
          bytes: Buffer.alloc(0),
          contentType: 'application/zip',
          status: 200,
        }),
    });
    expect((await svc.fetchAnnualReport('x')).status).toBe('ERROR');
  });

  it('zip-läsaren hanterar stored och deflate, avvisar zip-bomb-storlek', () => {
    const zip = buildZip([
      { name: 'a.txt', data: Buffer.from('hej'), deflate: false },
      { name: 'b.pdf', data: PDF_BYTES, deflate: true },
    ]);
    expect(hasZipMagic(zip)).toBe(true);
    expect(listZipEntries(zip).map((e) => e.name)).toEqual(['a.txt', 'b.pdf']);
    expect(readZipEntry(zip, 'a.txt', 1024).toString()).toBe('hej');
    expect(hasPdfMagic(readZipEntry(zip, 'b.pdf', 1024))).toBe(true);
    expect(() => readZipEntry(zip, 'b.pdf', 4)).toThrow(/över gränsen/);
    expect(() => readZipEntry(zip, 'saknas', 1024)).toThrow(/finns inte/);
  });
});

describe('§38 Dokument-id används bara som path-segment', () => {
  it('tillåter kontraktets id-form och avvisar allt som kan ändra sökvägen', () => {
    expect(isSafeDocumentId('a1b2c3d4-2025')).toBe(true);
    expect(isSafeDocumentId('f628a504-4631-4c04-8358-f17fc370ac79')).toBe(true);
    expect(isSafeDocumentId('../organisationer')).toBe(false);
    expect(isSafeDocumentId('x/y')).toBe(false);
    expect(isSafeDocumentId('x?y=1')).toBe(false);
    expect(isSafeDocumentId('')).toBe(false);
    expect(isSafeDocumentId('https://evil.example/doc')).toBe(false);
  });
});
