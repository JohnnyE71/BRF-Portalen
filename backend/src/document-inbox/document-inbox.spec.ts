import { classifyDocumentSource, providerLabel } from './document-source-kind';
import { hashPreviewId, PreviewStore } from './preview-store';
import { decodeMulterOriginalName } from './multer-filename';
import { canServerFetch } from './document-inbox.service';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CommitInboxImportDto } from './dto/document-inbox.dto';
import {
  compareTasks,
  deriveTaskState,
  type InboxObservation,
  type InboxTask,
} from './document-inbox.service';

/**
 * BRF-113 - ren logik: källklassificering, uppgiftstillstånd, sortering
 * enligt central year-policy, och preview-lagrets säkerhetsregler.
 */

function obs(over: Partial<InboxObservation> = {}): InboxObservation {
  return {
    candidateId: over.candidateId ?? 'c1',
    url: 'https://forening.invalid/ar.pdf',
    browsableUrl: 'https://forening.invalid/ar.pdf',
    sourcePageUrl: null,
    browsableSourcePageUrl: null,
    sourceDomain: 'forening.invalid',
    discoveryMethod: 'BRF_WEBSITE',
    sourceKind: 'WEBSITE',
    provider: null,
    providerLabel: null,
    title: null,
    suggestedFiscalYear: 2025,
    fiscalYearBasis: null,
    identityConfidence: 'HIGH',
    fetchStatus: 'UNKNOWN',
    fetchStatusCheckedAt: null,
    serverFetchAllowed: false,
    status: 'PENDING',
    reviewOutcome: null,
    reviewNote: null,
    firstSeenAt: '2026-09-01T00:00:00.000Z',
    lastSeenAt: null,
    importedDocumentId: null,
    pdfInspectedAt: null,
    ...over,
  };
}

function task(over: Partial<InboxTask> = {}): InboxTask {
  const observations = over.observations ?? [obs()];
  return {
    taskKey: 'b:ANNUAL_REPORT:2025',
    brf: {
      id: 'b',
      name: 'Brf X',
      organisationNumber: '7696000001',
      municipality: 'Göteborg',
    },
    documentType: 'ANNUAL_REPORT',
    fiscalYear: 2025,
    isActiveYear: true,
    state: 'PENDING_REVIEW',
    existingDocumentId: null,
    sourceKinds: ['WEBSITE'],
    providers: [],
    observationCount: observations.length,
    observations,
    primaryCandidateId: observations[0].candidateId,
    firstSeenAt: observations[0].firstSeenAt,
    lastSeenAt: null,
    ...over,
  };
}

describe('Källklassificering (WEBSITE vs MANAGER vs BROKER, §45-47)', () => {
  it('förvaltarplattform via Brf.website blir MANAGER_HOSTED - inte WEBSITE', () => {
    expect(
      classifyDocumentSource({
        discoveryMethod: 'BRF_WEBSITE',
        sourceDomain: 'www.hsb.se',
      }),
    ).toEqual({
      sourceKind: 'MANAGER_HOSTED',
      provider: 'HSB',
    });
  });
  it('mäklardomän är BROKER oavsett väg dit; SvenskBRF är SVENSKBRF', () => {
    expect(
      classifyDocumentSource({
        discoveryMethod: 'BROKER',
        sourceDomain: 'www.lundin.se',
      }),
    ).toEqual({ sourceKind: 'BROKER', provider: 'LUNDIN' });
    expect(
      classifyDocumentSource({
        discoveryMethod: 'SEARCH',
        sourceDomain: 'ebad.maklarobjekt.se',
      }).sourceKind,
    ).toBe('BROKER');
    expect(
      classifyDocumentSource({
        discoveryMethod: 'SVENSKBRF',
        sourceDomain: 'svenskbrf.se',
      }),
    ).toEqual({ sourceKind: 'SVENSKBRF', provider: 'SVENSKBRF' });
  });
  it('egen domän är WEBSITE utan provider; lagrad provider vinner', () => {
    expect(
      classifyDocumentSource({
        discoveryMethod: 'BRF_WEBSITE',
        sourceDomain: 'brfexempel.se',
      }),
    ).toEqual({ sourceKind: 'WEBSITE', provider: null });
    expect(
      classifyDocumentSource({
        discoveryMethod: 'BROKER',
        sourceDomain: 'cdn.example',
        storedProvider: 'BJURFORS',
      }).provider,
    ).toBe('BJURFORS');
    expect(providerLabel('BJURFORS')).toBe('Bjurfors');
    expect(providerLabel(null)).toBeNull();
  });
});

describe('Uppgiftstillstånd (§2/§20)', () => {
  it('robots-blockerad + stark identitet = NEEDS_MANUAL_UPLOAD; svag = FETCH_BLOCKED', () => {
    expect(
      deriveTaskState(
        task({ observations: [obs({ fetchStatus: 'BLOCKED_BY_ROBOTS' })] }),
      ),
    ).toBe('NEEDS_MANUAL_UPLOAD');
    expect(
      deriveTaskState(
        task({
          observations: [
            obs({
              fetchStatus: 'BLOCKED_BY_ROBOTS',
              identityConfidence: 'LOW',
            }),
          ],
        }),
      ),
    ).toBe('FETCH_BLOCKED');
  });
  it('VERIFIED_REFERENCE utan PDF-inspektion skiljs från READY_TO_IMPORT med inspektion', () => {
    expect(deriveTaskState(task())).toBe('VERIFIED_REFERENCE');
    expect(
      deriveTaskState(
        task({
          observations: [obs({ pdfInspectedAt: '2026-09-01T00:00:00.000Z' })],
        }),
      ),
    ).toBe('READY_TO_IMPORT');
  });
  it('befintligt Document vinner (ALREADY_EXISTS), import vinner över allt', () => {
    expect(deriveTaskState(task({ existingDocumentId: 'd1' }))).toBe(
      'ALREADY_EXISTS',
    );
    expect(
      deriveTaskState(
        task({
          existingDocumentId: 'd1',
          observations: [obs({ status: 'IMPORTED' })],
        }),
      ),
    ).toBe('IMPORTED');
  });
  it('CONFLICT, LINK_UNAVAILABLE och REJECTED', () => {
    expect(
      deriveTaskState(
        task({ observations: [obs({ identityConfidence: 'CONFLICT' })] }),
      ),
    ).toBe('CONFLICT');
    expect(
      deriveTaskState(
        task({ observations: [obs({ fetchStatus: 'LINK_UNAVAILABLE' })] }),
      ),
    ).toBe('LINK_UNAVAILABLE');
    expect(
      deriveTaskState(task({ observations: [obs({ status: 'REJECTED' })] })),
    ).toBe('REJECTED');
  });
  it('en avvisad observation räknas inte - den andra styr', () => {
    expect(
      deriveTaskState(
        task({
          observations: [
            obs({ status: 'REJECTED', identityConfidence: 'CONFLICT' }),
            obs({ candidateId: 'c2', fetchStatus: 'BLOCKED_BY_ROBOTS' }),
          ],
        }),
      ),
    ).toBe('NEEDS_MANUAL_UPLOAD');
  });
});

describe('Sortering enligt central year-policy (§8)', () => {
  const ACTIVE = [2025, 2024, 2023];
  it('aktiva år i ordning, äldre efter, okänt sist', () => {
    const rows = [
      task({ taskKey: 'a', fiscalYear: 2022 }),
      task({ taskKey: 'b', fiscalYear: 2024 }),
      task({ taskKey: 'c', fiscalYear: null }),
      task({ taskKey: 'd', fiscalYear: 2025 }),
      task({ taskKey: 'e', fiscalYear: 2019 }),
    ].sort((x, y) => compareTasks(x, y, ACTIVE));
    expect(rows.map((r) => r.fiscalYear)).toEqual([
      2025,
      2024,
      2022,
      2019,
      null,
    ]);
  });
  it('inom samma år: READY/VERIFIED före PENDING, sedan äldst först', () => {
    const rows = [
      task({
        taskKey: 'p',
        state: 'PENDING_REVIEW',
        firstSeenAt: '2026-01-01T00:00:00.000Z',
      }),
      task({
        taskKey: 'v',
        state: 'VERIFIED_REFERENCE',
        firstSeenAt: '2026-05-01T00:00:00.000Z',
      }),
      task({
        taskKey: 'v2',
        state: 'VERIFIED_REFERENCE',
        firstSeenAt: '2026-02-01T00:00:00.000Z',
      }),
    ].sort((x, y) => compareTasks(x, y, ACTIVE));
    expect(rows.map((r) => r.taskKey)).toEqual(['v2', 'v', 'p']);
  });
  it('fönstret rullar med policyn utan kodändring', () => {
    const rows = [
      task({ taskKey: 'a', fiscalYear: 2025 }),
      task({ taskKey: 'b', fiscalYear: 2026 }),
    ].sort((x, y) => compareTasks(x, y, [2026, 2025, 2024]));
    expect(rows.map((r) => r.fiscalYear)).toEqual([2026, 2025]);
  });
});

describe('PreviewStore (§15: commit avser exakt verifierad upload)', () => {
  const base = {
    attemptId: 'attempt-1',
    candidateId: 'c1',
    brfId: 'b1',
    documentType: 'ANNUAL_REPORT' as const,
    fiscalYear: 2025,
    fileHash: 'abc',
    buffer: Buffer.from('%PDF-'),
    originalFileName: 'x.pdf',
    mimeType: 'application/pdf',
  };
  it('en preview kan förbrukas exakt en gång', () => {
    const store = new PreviewStore();
    const p = store.put(base);
    expect(store.getValid(p.id)?.id).toBe(p.id);
    expect(store.consume(p.id)?.fiscalYear).toBe(2025);
    expect(store.consume(p.id)).toBeNull();
    expect(store.getValid(p.id)).toBeNull();
  });
  it('utgången preview är ogiltig', () => {
    let now = new Date('2026-09-06T10:00:00Z');
    const store = new PreviewStore(() => now);
    const p = store.put(base);
    now = new Date('2026-09-06T10:16:00Z');
    expect(store.getValid(p.id)).toBeNull();
  });
  it('id:n är oförutsägbara och unika', () => {
    const store = new PreviewStore();
    const ids = new Set(Array.from({ length: 20 }, () => store.put(base).id));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id.length).toBeGreaterThanOrEqual(30);
  });
});

describe('BRF-113A - PreviewStore-utgång rapporteras, hash för korrelation', () => {
  const base = {
    attemptId: 'attempt-x',
    candidateId: 'c1',
    brfId: 'b1',
    documentType: 'ANNUAL_REPORT' as const,
    fiscalYear: 2025,
    fileHash: 'abc',
    buffer: Buffer.from('%PDF-'),
    originalFileName: 'x.pdf',
    mimeType: 'application/pdf',
  };
  it('onExpired anropas exakt när TTL passerat - inte vid förbrukning eller release', () => {
    let now = new Date('2026-09-06T10:00:00Z');
    const expired: string[] = [];
    const store = new PreviewStore(
      () => now,
      (p) => expired.push(p.attemptId),
    );
    const a = store.put(base);
    store.consume(a.id);
    store.release(a.id);
    expect(expired).toEqual([]);
    const b = store.put({ ...base, attemptId: 'attempt-b' });
    now = new Date('2026-09-06T10:16:00Z');
    expect(store.getValid(b.id)).toBeNull();
    expect(expired).toEqual(['attempt-b']);
  });
  it('hashPreviewId är deterministisk och avslöjar inte biljetten', () => {
    const h = hashPreviewId('hemlig-biljett');
    expect(h).toBe(hashPreviewId('hemlig-biljett'));
    expect(h).not.toContain('hemlig');
    expect(h).toHaveLength(32);
  });
});

describe('BRF-113A - filnamn från multer avkodas (latin1 -> UTF-8)', () => {
  it('rättar det observerade felet "Ã…rsredovisning 2025.pdf"', () => {
    const mojibake = Buffer.from('Årsredovisning 2025.pdf', 'utf8').toString(
      'latin1',
    );
    expect(mojibake).toContain('Ã');
    expect(decodeMulterOriginalName(mojibake)).toBe('Årsredovisning 2025.pdf');
  });
  it('lämnar ASCII och redan korrekt UTF-8 orörda', () => {
    expect(decodeMulterOriginalName('arsredovisning_2025.pdf')).toBe(
      'arsredovisning_2025.pdf',
    );
    expect(decodeMulterOriginalName('Årsredovisning 2025.pdf')).toBe(
      'Årsredovisning 2025.pdf',
    );
    expect(decodeMulterOriginalName(undefined)).toBe('dokument.pdf');
  });
});

describe('BRF-113A §4/§9 - lås och hämtningsgräns', () => {
  it('commit-DTO:n har inga fält för brfId/år/typ - okända fält stryks av whitelist', () => {
    const dto = plainToInstance(CommitInboxImportDto, {
      previewId: 'p1',
      brfId: 'annan-brf',
      fiscalYear: 2019,
      documentType: 'BYLAWS',
    });
    expect(validateSync(dto, { whitelist: true })).toEqual([]);
    const keys = Object.keys(dto);
    expect(keys).toContain('previewId');
    expect(keys).not.toContain('brfId');
    expect(keys).not.toContain('fiscalYear');
    expect(keys).not.toContain('documentType');
  });
  it('server-hämtning kräver persisterad ALLOWED och http(s)', () => {
    expect(canServerFetch('ALLOWED', 'https://forening.se/ar.pdf')).toBe(true);
    expect(
      canServerFetch('BLOCKED_BY_ROBOTS', 'https://forening.se/ar.pdf'),
    ).toBe(false);
    expect(canServerFetch('UNKNOWN', 'https://forening.se/ar.pdf')).toBe(false);
    expect(canServerFetch('FETCH_FAILED', 'https://forening.se/ar.pdf')).toBe(
      false,
    );
    expect(canServerFetch('ALLOWED', 'scb://je/hamtaforetag?OrgNr=1')).toBe(
      false,
    );
    expect(canServerFetch('ALLOWED', 'file:///etc/passwd')).toBe(false);
  });
});
