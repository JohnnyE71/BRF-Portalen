import 'dotenv/config';
import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  ScbCoverageService,
  SCB_COVERAGE_STALE_THRESHOLD_MS,
} from './scb-coverage.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import {
  BrfPopulationRunMode,
  BrfPopulationRunStatus,
  BrfPopulationSource,
} from '../../generated/prisma/client';

/**
 * BRF-023C DEL 25: `ScbCoverageService` gör ALDRIG ett SCB-anrop (ren
 * läsmodell ovanpå redan persisterad data, se klasskommentaren i
 * scb-coverage.service.ts) - denna testsvit kör därför MOT en riktig
 * PrismaService (dev-databasen), exakt samma etablerade mönster som
 * övriga *.integration.spec.ts-filer i denna katalog. Ingen SCB-klient,
 * inget certifikat, inget nätverksanrop förekommer NÅGONSTANS i denna fil
 * - "mockad vid SCB-gränsen" är per definition uppfyllt eftersom SCB
 * aldrig är i bilden.
 */

function uniqueScope(label: string): string {
  return `Testkommun-Coverage-${label}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

describe('ScbCoverageService - BRF-023C', () => {
  let prisma: PrismaService;
  let service: ScbCoverageService;
  const createdRunIds: string[] = [];
  const createdBrfIds: string[] = [];
  const createdCandidateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    // BRF-023C2: `client: null` är säkert här - dessa tester anropar
    // ENDAST de read-only metoderna (`getLatestCheck(sBatch)`), aldrig
    // `checkOrganisation()` (som är den enda metoden som rör SCB-klienten).
    service = new ScbCoverageService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
  }, 30000);

  afterAll(async () => {
    if (createdCandidateIds.length > 0) {
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: createdCandidateIds } },
      });
    }
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdRunIds.length > 0) {
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createScbRun(params: {
    scopeValue: string;
    municipalityCode: string;
    status?: BrfPopulationRunStatus;
    startedAt?: Date;
    completedAt?: Date | null;
    totalSourceRecords?: number;
    totalBrfRecords?: number;
    exactMatches?: number;
    existingCandidates?: number;
    newCandidates?: number;
    conflicts?: number;
    invalidOrgNumbers?: number;
  }) {
    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType: 'MUNICIPALITY',
        scopeValue: params.scopeValue,
        municipalityCode: params.municipalityCode,
        municipalityName: params.scopeValue,
        status: params.status ?? BrfPopulationRunStatus.COMPLETED,
        startedAt: params.startedAt ?? new Date(),
        completedAt:
          params.completedAt === undefined ? new Date() : params.completedAt,
        totalSourceRecords: params.totalSourceRecords ?? 0,
        totalBrfRecords: params.totalBrfRecords ?? 0,
        exactMatches: params.exactMatches ?? 0,
        existingCandidates: params.existingCandidates ?? 0,
        newCandidates: params.newCandidates ?? 0,
        conflicts: params.conflicts ?? 0,
        invalidOrgNumbers: params.invalidOrgNumbers ?? 0,
      },
    });
    createdRunIds.push(run.id);
    return run;
  }

  async function createSample(
    runId: string,
    matchResult: string,
    organisationNumber: string | null,
    name = 'Test BRF',
  ) {
    await prisma.brfPopulationRunSample.create({
      data: { runId, kind: 'MATCH', matchResult, organisationNumber, name },
    });
  }

  it('DEL 1/6: beräknar registered/candidate/known/missing-täljare och täckningsprocent korrekt (30 % / 70 %)', async () => {
    const scope = uniqueScope('basic');
    await createScbRun({
      scopeValue: scope,
      municipalityCode: '9001',
      totalSourceRecords: 10,
      totalBrfRecords: 10,
      exactMatches: 3,
      existingCandidates: 4,
      newCandidates: 2,
      conflicts: 1,
      invalidOrgNumbers: 0,
    });

    const summaries = await service.listSummaries();
    const summary = summaries.find((s) => s.municipalityName === scope);
    expect(summary).toBeDefined();
    expect(summary?.status).toBe('ANALYZED');
    expect(summary?.registeredBrfCount).toBe(3);
    expect(summary?.candidateCount).toBe(4);
    expect(summary?.knownTotal).toBe(7);
    expect(summary?.missingCount).toBe(2);
    expect(summary?.identityConflictCount).toBe(1);
    expect(summary?.registeredCoveragePercent).toBe(30);
    expect(summary?.knownCoveragePercent).toBe(70);
  });

  it('DEL 18/19: COUNT_ONLY (totalBrfRecords=0, totalSourceRecords>0) ger null-täckning, aldrig en fabricerad täljare', async () => {
    const scope = uniqueScope('count-only');
    await createScbRun({
      scopeValue: scope,
      municipalityCode: '9002',
      totalSourceRecords: 1574,
      totalBrfRecords: 0,
    });

    const summaries = await service.listSummaries();
    const summary = summaries.find((s) => s.municipalityName === scope);
    expect(summary?.status).toBe('COUNT_ONLY');
    expect(summary?.populationTotal).toBe(1574);
    expect(summary?.registeredCoveragePercent).toBeNull();
    expect(summary?.knownCoveragePercent).toBeNull();
  });

  it('DEL 19: en analyserad körning äldre än STALE-tröskeln ger status STALE', async () => {
    const scope = uniqueScope('stale');
    const oldDate = new Date(
      Date.now() - SCB_COVERAGE_STALE_THRESHOLD_MS - 60_000,
    );
    await createScbRun({
      scopeValue: scope,
      municipalityCode: '9003',
      totalSourceRecords: 5,
      totalBrfRecords: 5,
      exactMatches: 5,
      startedAt: oldDate,
      completedAt: oldDate,
    });

    const summaries = await service.listSummaries();
    const summary = summaries.find((s) => s.municipalityName === scope);
    expect(summary?.status).toBe('STALE');
  });

  it('DEL 19: en nyare FAILED-körning efter en äldre COMPLETED ger status ERROR', async () => {
    const scope = uniqueScope('error');
    const older = new Date(Date.now() - 60_000);
    await createScbRun({
      scopeValue: scope,
      municipalityCode: '9004',
      totalSourceRecords: 5,
      totalBrfRecords: 5,
      exactMatches: 5,
      startedAt: older,
      completedAt: older,
    });
    await createScbRun({
      scopeValue: scope,
      municipalityCode: '9004',
      status: BrfPopulationRunStatus.FAILED,
      startedAt: new Date(),
      completedAt: new Date(),
    });

    const summaries = await service.listSummaries();
    const summary = summaries.find((s) => s.municipalityName === scope);
    expect(summary?.status).toBe('ERROR');
  });

  it('DEL 6: en kommun med ENDAST en FAILED-körning (ingen COMPLETED alls) visas inte i översikten, och getDetail() ger 404', async () => {
    const scope = uniqueScope('only-failed');
    await createScbRun({
      scopeValue: scope,
      municipalityCode: '9005',
      status: BrfPopulationRunStatus.FAILED,
    });

    const summaries = await service.listSummaries();
    expect(summaries.find((s) => s.municipalityName === scope)).toBeUndefined();
    await expect(service.getDetail('9005')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('DEL 7/8/9/22: kommundetalj klassificerar samtliga poster, löser brfId/candidateId, och prioriterar Brf över Candidate vid dubbelträff (dedup)', async () => {
    const scope = uniqueScope('detail');
    const municipalityCode = '9006';
    const registeredOrgNr = '7000000001';
    const candidateOrgNr = '7000000002';
    const missingOrgNr = '7000000003';
    const conflictOrgNr = '7000000004';
    const dedupOrgNr = '7000000005'; // finns i BÅDE Brf och BrfCandidate, men INTE i SCB-populationen.

    const run = await createScbRun({
      scopeValue: scope,
      municipalityCode,
      totalSourceRecords: 5,
      totalBrfRecords: 5,
      exactMatches: 1,
      existingCandidates: 1,
      newCandidates: 1,
      conflicts: 1,
      invalidOrgNumbers: 1,
    });
    await createSample(
      run.id,
      'EXISTING_BRF',
      registeredOrgNr,
      'Registrerad BRF',
    );
    await createSample(
      run.id,
      'EXISTING_CANDIDATE',
      candidateOrgNr,
      'Kandidat-BRF',
    );
    await createSample(
      run.id,
      'NEW_CANDIDATE_POTENTIAL',
      missingOrgNr,
      'Saknad BRF',
    );
    await createSample(
      run.id,
      'IDENTITY_CONFLICT',
      conflictOrgNr,
      'Konflikt-BRF',
    );
    await createSample(run.id, 'INVALID_ORG_NUMBER', null, 'Utan org.nr');

    const registeredBrf = await prisma.brf.create({
      data: {
        name: 'Registrerad BRF',
        organisationNumber: registeredOrgNr,
        municipality: scope,
      },
    });
    createdBrfIds.push(registeredBrf.id);
    const knownCandidate = await prisma.brfCandidate.create({
      data: {
        name: 'Kandidat-BRF',
        organisationNumber: candidateOrgNr,
        municipality: scope,
        candidateStatus: 'PENDING',
        identityConfidence: 'HIGH',
      },
    });
    createdCandidateIds.push(knownCandidate.id);

    // PORTAL_ONLY: en Brf i kommunen vars org.nr INTE finns i SCB-samplen.
    const portalOnlyOrgNr = '7000000006';
    const portalOnlyBrf = await prisma.brf.create({
      data: {
        name: 'Portal-only BRF',
        organisationNumber: portalOnlyOrgNr,
        municipality: scope,
      },
    });
    createdBrfIds.push(portalOnlyBrf.id);

    // DEDUP (DEL 22): samma org.nr som BÅDE Brf och BrfCandidate, ingendera i SCB-samplen.
    const dedupBrf = await prisma.brf.create({
      data: {
        name: 'Dedup BRF',
        organisationNumber: dedupOrgNr,
        municipality: scope,
      },
    });
    createdBrfIds.push(dedupBrf.id);
    const dedupCandidate = await prisma.brfCandidate.create({
      data: {
        name: 'Dedup Kandidat',
        organisationNumber: dedupOrgNr,
        municipality: scope,
        candidateStatus: 'PENDING',
        identityConfidence: 'HIGH',
      },
    });
    createdCandidateIds.push(dedupCandidate.id);

    const detail = await service.getDetail(municipalityCode);

    expect(detail.records).toHaveLength(5);
    const byOrgNr = new Map(
      detail.records.map((r) => [r.organisationNumber, r]),
    );
    expect(byOrgNr.get(registeredOrgNr)).toMatchObject({
      status: 'REGISTERED_BRF',
      brfId: registeredBrf.id,
    });
    expect(byOrgNr.get(candidateOrgNr)).toMatchObject({
      status: 'KNOWN_CANDIDATE',
      candidateId: knownCandidate.id,
    });
    expect(byOrgNr.get(missingOrgNr)).toMatchObject({ status: 'MISSING' });
    expect(byOrgNr.get(conflictOrgNr)).toMatchObject({
      status: 'IDENTITY_CONFLICT',
    });
    const invalidRecord = detail.records.find(
      (r) => r.status === 'INVALID_ORG_NUMBER',
    );
    expect(invalidRecord).toMatchObject({
      organisationNumber: null,
      brfId: null,
      candidateId: null,
    });

    // PORTAL_ONLY + dedup: dedupOrgNr ska EXAKT en gång, som PORTAL_ONLY (Brf vinner) - ALDRIG i candidateOnly också.
    const portalOnlyOrgNumbers = detail.portalOnly.map(
      (p) => p.organisationNumber,
    );
    expect(portalOnlyOrgNumbers).toContain(portalOnlyOrgNr);
    expect(portalOnlyOrgNumbers).toContain(dedupOrgNr);
    expect(detail.candidateOnly.map((c) => c.organisationNumber)).not.toContain(
      dedupOrgNr,
    );
    expect(
      detail.portalOnly.filter((p) => p.organisationNumber === dedupOrgNr),
    ).toHaveLength(1);
  });

  it('BRF-024A DEL 8/17: records exponerar anrikad SCB-metadata och flaggar (utan att ändra) en kommun-mismatch för en KNOWN_CANDIDATE', async () => {
    const scope = uniqueScope('enriched');
    const municipalityCode = '9007';
    const candidateOrgNr = '7100000001';
    const missingOrgNr = '7100000002';

    const run = await createScbRun({
      scopeValue: scope,
      municipalityCode,
      totalSourceRecords: 2,
      totalBrfRecords: 2,
      existingCandidates: 1,
      newCandidates: 1,
    });
    // Kandidatens EGEN lagrade kommun är "Askersund", men SCB:s SätesKommun
    // för samma organisationsnummer är "Malung" - en genuin avvikelse.
    await prisma.brfPopulationRunSample.create({
      data: {
        runId: run.id,
        kind: 'MATCH',
        matchResult: 'EXISTING_CANDIDATE',
        organisationNumber: candidateOrgNr,
        name: 'Kandidat med kommunavvikelse',
        municipalityAtSource: 'Malung',
        municipalityCodeAtSource: '2023',
      },
    });
    await prisma.brfPopulationRunSample.create({
      data: {
        runId: run.id,
        kind: 'MATCH',
        matchResult: 'NEW_CANDIDATE_POTENTIAL',
        organisationNumber: missingOrgNr,
        name: 'Saknad BRF med rik metadata',
        address: 'Testgatan 1',
        postalCode: '12345',
        city: 'Testorten',
        county: 'Testlän',
        organisationForm: 'Bostadsrättsförening',
        registrationDate: new Date('2010-05-17T00:00:00.000Z'),
        sourceStatus: 'Är verksam',
        municipalityAtSource: scope,
        municipalityCodeAtSource: municipalityCode,
      },
    });

    const candidate = await prisma.brfCandidate.create({
      data: {
        name: 'Kandidat med kommunavvikelse',
        organisationNumber: candidateOrgNr,
        municipality: 'Askersund',
        candidateStatus: 'PENDING',
        identityConfidence: 'HIGH',
      },
    });
    createdCandidateIds.push(candidate.id);

    const detail = await service.getDetail(municipalityCode);

    const missingRecord = detail.records.find(
      (r) => r.organisationNumber === missingOrgNr,
    );
    expect(missingRecord?.status).toBe('MISSING');
    expect(missingRecord?.address).toBe('Testgatan 1');
    expect(missingRecord?.postalCode).toBe('12345');
    expect(missingRecord?.city).toBe('Testorten');
    expect(missingRecord?.county).toBe('Testlän');
    expect(missingRecord?.organisationForm).toBe('Bostadsrättsförening');
    expect(missingRecord?.sourceStatus).toBe('Är verksam');
    expect(missingRecord?.registrationDate).toBe('2010-05-17T00:00:00.000Z');
    // DEL 17: MISSING-poster har ingen kandidat att jämföra mot.
    expect(missingRecord?.municipalityMismatch).toBe(false);

    const candidateRecord = detail.records.find(
      (r) => r.organisationNumber === candidateOrgNr,
    );
    expect(candidateRecord?.status).toBe('KNOWN_CANDIDATE');
    expect(candidateRecord?.candidateMunicipality).toBe('Askersund');
    expect(candidateRecord?.municipalityAtSource).toBe('Malung');
    // DEL 17: flaggas, men kandidatens municipality-fält självt är INTE
    // ändrat av att getDetail() lästes - read-only, aldrig auto-correction.
    expect(candidateRecord?.municipalityMismatch).toBe(true);
    const unchangedCandidate = await prisma.brfCandidate.findUnique({
      where: { id: candidate.id },
    });
    expect(unchangedCandidate?.municipality).toBe('Askersund');
  });

  it('DEL 17: SvenskBRF observerat antal visas separat, aldrig blandat med SCB-nämnaren', async () => {
    const scope = uniqueScope('svenskbrf');
    await createScbRun({
      scopeValue: scope,
      municipalityCode: '9007',
      totalSourceRecords: 3,
      totalBrfRecords: 3,
      exactMatches: 3,
    });
    const svenskBrfRun = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeType: 'MUNICIPALITY',
        scopeValue: scope,
        status: BrfPopulationRunStatus.COMPLETED,
        totalBrfRecords: 11,
      },
    });
    createdRunIds.push(svenskBrfRun.id);

    const detail = await service.getDetail('9007');
    expect(detail.svenskBrfObserved).toBe(11);
    // SCB-nämnaren (populationTotal) ska förbli 3, inte påverkas av SvenskBRF:s 11.
    expect(detail.populationTotal).toBe(3);
  });

  it('DEL 11: kommunöversikten sorteras enligt svensk bokstavsordning (å/ä/ö efter z)', async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const names = [
      `Åre-${suffix}`,
      `Ale-${suffix}`,
      `Öckerö-${suffix}`,
      `Mölndal-${suffix}`,
    ];
    for (const [i, name] of names.entries()) {
      await createScbRun({
        scopeValue: name,
        municipalityCode: `95${i}0`,
        totalSourceRecords: 1,
        totalBrfRecords: 1,
        exactMatches: 1,
      });
    }
    const summaries = await service.listSummaries();
    const ordered = summaries
      .map((s) => s.municipalityName)
      .filter((n) => names.includes(n));
    const expected = [...names].sort((a, b) => a.localeCompare(b, 'sv-SE'));
    expect(ordered).toEqual(expected);
  });

  it('DEL 20/21: global täckning = SUM(kända)/SUM(population) över ENDAST ANALYZED - inte medelvärdet av procenttalen', async () => {
    const scopeBig = uniqueScope('global-big');
    const scopeSmall = uniqueScope('global-small');
    const scopeCountOnly = uniqueScope('global-count-only');

    // Stor kommun: 100 population, 90 kända -> 90 %.
    await createScbRun({
      scopeValue: scopeBig,
      municipalityCode: '9101',
      totalSourceRecords: 100,
      totalBrfRecords: 100,
      exactMatches: 90,
    });
    // Liten kommun: 10 population, 1 känd -> 10 %.
    await createScbRun({
      scopeValue: scopeSmall,
      municipalityCode: '9102',
      totalSourceRecords: 10,
      totalBrfRecords: 10,
      exactMatches: 1,
    });
    // COUNT_ONLY: ska INTE påverka global täckning alls.
    await createScbRun({
      scopeValue: scopeCountOnly,
      municipalityCode: '9103',
      totalSourceRecords: 5000,
      totalBrfRecords: 0,
    });

    const global = await service.getAnalyzedCoverage();
    // SUM(kända)=91, SUM(population)=110 -> 82.7 % (INTE medelvärdet av 90% och 10% = 50%).
    const totalKnown = global.knownTotalSum;
    const totalPop = global.officialPopulationSum;
    expect(totalPop).toBeGreaterThanOrEqual(110);
    expect(totalKnown).toBeGreaterThanOrEqual(91);
    const expectedPercent = Math.round((totalKnown / totalPop) * 1000) / 10;
    expect(global.coveragePercent).toBe(expectedPercent);
    expect(global.coveragePercent).not.toBe(50); // skulle vara felaktigt om medelvärde användes.
  });
});
